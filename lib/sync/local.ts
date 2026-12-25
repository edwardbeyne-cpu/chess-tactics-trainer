/**
 * This device's side of syncing: what it has saved, as a document, and back.
 *
 * Training data always goes through loadStore and saveStore, like everywhere
 * else in the app, so a pull can never bypass their checks.
 */

import type { StoredGameAnalysis } from "@/lib/game-analysis";
import { buildFullBackup } from "@/lib/backup";
import { DRILLS_KEY, loadDrills } from "@/lib/drill-log";
import { loadAttempts, MOMENT_LOG_KEY } from "@/lib/moment-log";
import { adoptPlayer } from "@/lib/profile";
import type { TacticsRatingData } from "@/lib/storage";
import { loadStore, saveStore, type WoodpeckerStore } from "@/lib/woodpecker";
import { mergeLogs, NO_EPOCH, wasTried } from "./merge";
import { tidySet } from "./parts";
import {
  isValidLevel, isValidPart, LOG_NAMES, MAX_AHEAD_MS, SETTING_KEYS, settingIsValid, validEntries,
  type LogName, type Logs, type SyncDoc,
} from "./schema";

const LINK_KEY = "ctt_sync_link";
const STATE_KEY = "ctt_sync_state";
const COPIES_KEY = "ctt_sync_backup";
const LEVEL_KEY = "ctt_tactics_rating";
const ANALYSIS_KEY = "ctt_game_analysis";
const COPIES_KEPT = 3;
const DAY_MS = 86_400_000;

/** Which shared data this device belongs to. The secret must never be logged or shown in an error. */
export interface Link {
  profile: string;
  secret: string;
  /** This device's own name in the shared data. A new link always gets a new one. */
  device: string;
  /** A replacement secret that was sent but not yet confirmed. */
  nextSecret?: string;
}

interface SyncState {
  rev: number;
  syncedAt: number | null;
  /** The settings as last seen, with the time each was changed. */
  settings: SyncDoc["settings"];
}

/**
 * Progress that was replaced when devices were linked, kept so it can be
 * downloaded. Only the training data: a second copy of everything else could
 * fill the browser's storage and stop the training itself from being saved.
 */
export interface SafetyCopy {
  savedAt: number;
  what: string;
  keys: Record<string, string>;
}

function readJson<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") as T | null;
  } catch {
    return null;
  }
}

export function readLink(): Link | null {
  if (typeof window === "undefined") return null;
  const link = readJson<Link>(LINK_KEY);
  return link?.profile && link.secret && link.device ? link : null;
}

export function writeLink(link: Link): void {
  localStorage.setItem(LINK_KEY, JSON.stringify(link));
}

export function readState(): SyncState {
  const state = readJson<SyncState>(STATE_KEY);
  return { rev: state?.rev ?? 0, syncedAt: state?.syncedAt ?? null, settings: state?.settings ?? {} };
}

export function writeState(change: Partial<SyncState>): void {
  try { localStorage.setItem(STATE_KEY, JSON.stringify({ ...readState(), ...change })); } catch { /* full: worked out again next time */ }
}

/** Training data stays; only the connection goes. */
export function forgetLink(): void {
  localStorage.removeItem(LINK_KEY);
  localStorage.removeItem(STATE_KEY);
}

/** Raw text of everything that syncs, to notice changes without parsing. */
export function savedText(): Array<string | null> {
  return ["ctt_woodpecker", LEVEL_KEY, ANALYSIS_KEY, DRILLS_KEY, MOMENT_LOG_KEY, ...SETTING_KEYS].map((k) => localStorage.getItem(k));
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** The part of the daily totals that was solved on this device. */
function ownCounts(store: WoodpeckerStore): Record<string, number> {
  const own = { ...store.solvedByDay };
  for (const days of Object.values(store.shared?.solvedElsewhere ?? {})) {
    for (const [day, n] of Object.entries(days)) own[day] = (own[day] ?? 0) - n;
  }
  return Object.fromEntries(Object.entries(own).filter(([, n]) => n > 0));
}

/**
 * Give the daily counts to the right device. Data that was linked under
 * another name (an earlier link, or a backup from another computer) keeps its
 * counts under that name, so they are never counted twice.
 */
function claim(store: WoodpeckerStore, device: string): boolean {
  const before = store.shared;
  if (before?.device === device) return false;
  store.shared = {
    device,
    epoch: before?.epoch ?? NO_EPOCH,
    solvedElsewhere: before ? { ...before.solvedElsewhere, [before.device]: ownCounts(store) } : {},
  };
  return true;
}

/**
 * Results from the future would beat every later attempt on other devices.
 * They come from a clock that was wrong for a while, so date them now.
 *
 * Goes by the server's time, and only corrects what the server would refuse.
 * That cannot have come from another device, whose copy would then win over a
 * later attempt made here. Only call this once clockIsWrong() has said no.
 */
export function fixFutureDates(serverNow: number): void {
  const now = Date.now();
  const limit = serverNow + MAX_AHEAD_MS;
  let changed = false;
  const fix = <K extends string>(o: { [P in K]?: number | null }, keys: K[], latest = limit) => {
    for (const key of keys) if ((o[key] ?? 0) > latest) { o[key] = now; changed = true; }
  };
  const { settings } = readState();
  for (const setting of Object.values(settings)) fix(setting, ["at"]);
  if (changed) writeState({ settings });

  changed = false;
  const store = loadStore();
  if (store.deletedSets) fix(store.deletedSets, Object.keys(store.deletedSets));
  for (const set of store.sets) {
    fix(set, ["createdAt", "completedAt", "tunedAt", "layoutAt", "ruleAt"]);
    for (const p of set.puzzles) {
      fix(p, ["lastAttemptAt", "firstTryAt", "editedAt", "masteredAt"]);
      fix(p, ["dueAt"], now + 60 * DAY_MS);
    }
  }
  if (changed) saveStore(store);

  changed = false;
  const level = readJson<TacticsRatingData>(LEVEL_KEY);
  if (level) fix(level, ["updatedAt"]);
  if (Array.isArray(level?.tacticsRatingHistory)) for (const h of level.tacticsRatingHistory) fix(h, ["at"]);
  const analysis = readJson<StoredGameAnalysis>(ANALYSIS_KEY);
  try {
    if (changed) localStorage.setItem(LEVEL_KEY, JSON.stringify(level));
    for (const name of LOG_NAMES) {
      const log: Array<Logs[LogName]> = LOGS[name].load();
      if (!log.some((e) => e[0] > limit)) continue;
      // Their order counts: one after the other, and before anything done since the clock was put right.
      let next = Infinity;
      for (let i = log.length - 1; i >= 0; i--) {
        if (log[i][0] > limit) log[i] = [Math.min(now + i, next - 1), ...log[i].slice(1)] as Logs[LogName];
        next = log[i][0];
      }
      saveLog(name, log);
    }
    if (analysis && Date.parse(analysis.analyzedAt) > limit) {
      localStorage.setItem(ANALYSIS_KEY, JSON.stringify({ ...analysis, analyzedAt: new Date(now).toISOString() }));
    }
  } catch { /* full: tried again at the next sync */ }
}

/** Where each list of attempts is saved. Both are kept in the same form. */
const LOGS: { [N in LogName]: { key: string; load: () => Array<Logs[N]> } } = {
  drills: { key: DRILLS_KEY, load: () => loadDrills().log },
  moments: { key: MOMENT_LOG_KEY, load: loadAttempts },
};

const saveLog = (name: LogName, log: Array<Logs[LogName]>) => setIfChanged(LOGS[name].key, JSON.stringify({ version: 1, log }));

/** The attempts in the order every device puts them in. */
function readLog<N extends LogName>(name: N, now: number): Array<Logs[N]> {
  const good = validEntries(name, LOGS[name].load(), now);
  return mergeLogs(good, good);
}

function readLevel(now: number): TacticsRatingData | null {
  const raw = readJson<TacticsRatingData>(LEVEL_KEY);
  if (!raw) return null;
  const known = (at: number | undefined) => at !== undefined && at <= now + DAY_MS;
  const level: TacticsRatingData = {
    tacticsRating: raw.tacticsRating,
    tacticsRatingStart: raw.tacticsRatingStart ?? raw.tacticsRating,
    totalPuzzlesRated: raw.totalPuzzlesRated ?? 0,
    lastMilestoneAt: raw.lastMilestoneAt ?? raw.tacticsRating,
    ...(known(raw.updatedAt) && { updatedAt: raw.updatedAt }),
    tacticsRatingHistory: Array.isArray(raw.tacticsRatingHistory)
      ? raw.tacticsRatingHistory.map((h) => ({ date: h.date, rating: h.rating, ...(known(h.at) && { at: h.at }) }))
      : [],
  };
  return isValidLevel(level, now) ? level : null;
}

/**
 * A setting that differs from what we last saw was changed here, just now. On a
 * device that is only joining, nobody has kept track of when it was changed:
 * then what the linked devices have goes first.
 */
function readSettings(now: number, save: boolean): SyncDoc["settings"] {
  const known = readState().settings;
  const settings: SyncDoc["settings"] = { ...known };
  let changed = false;
  for (const key of SETTING_KEYS) {
    const value = localStorage.getItem(key);
    if (value === null || value === known[key]?.value || !settingIsValid(key, value)) continue;
    const before = known[key];
    settings[key] = { at: before || save ? Math.max(now, (before?.at ?? 0) + 1) : 0, value };
    changed = true;
  }
  if (changed && save) writeState({ settings });
  return settings;
}

/** What this device has, under the name `device`. Only call this while savingWorks(): it may save repairs. */
export function readLocal(device: string, now: number): SyncDoc {
  return read(device, now, true);
}

/** The same without saving anything, for a device that is not linked (yet). */
export function peekLocal(device: string, now: number): SyncDoc {
  return read(device, now, false);
}

function read(device: string, now: number, save: boolean): SyncDoc {
  const store = loadStore();
  if (claim(store, device) && save) saveStore(store);
  const analysis = readJson<StoredGameAnalysis>(ANALYSIS_KEY);
  return {
    epoch: store.shared?.epoch ?? NO_EPOCH,
    sets: store.sets.map(tidySet),
    deletedSets: store.deletedSets ?? {},
    solved: { ...store.shared?.solvedElsewhere, [device]: ownCounts(store) },
    level: readLevel(now),
    settings: readSettings(now, save),
    analysis: analysis && isValidPart("analysis", analysis, now) ? analysis : null,
    drills: readLog("drills", now),
    moments: readLog("moments", now),
  };
}

// ── Writing ─────────────────────────────────────────────────────────────────

function toStore(doc: SyncDoc, device: string): WoodpeckerStore {
  const { [device]: own = {}, ...solvedElsewhere } = doc.solved;
  const solvedByDay = { ...own };
  for (const days of Object.values(solvedElsewhere)) {
    for (const [day, n] of Object.entries(days)) solvedByDay[day] = (solvedByDay[day] ?? 0) + n;
  }
  return {
    version: 1, sets: doc.sets, solvedByDay, deletedSets: doc.deletedSets,
    shared: { device, epoch: doc.epoch, solvedElsewhere },
  };
}

const setIfChanged = (key: string, value: string) => {
  if (localStorage.getItem(key) !== value) localStorage.setItem(key, value);
};

/** False when the browser had no room. Whatever was not written is still on the server. */
export function writeLocal(doc: SyncDoc, device: string): boolean {
  if (!saveStore(toStore(doc, device))) return false;
  loadStore(); // together the devices may have finished a block
  try {
    const username = doc.settings.ctt_custom_username?.value;
    if (username) adoptPlayer(username, doc.level?.tacticsRatingStart ?? 1200);
    for (const key of SETTING_KEYS) {
      const setting = doc.settings[key];
      if (setting) setIfChanged(key, setting.value);
    }
    writeState({ settings: doc.settings });
    for (const name of LOG_NAMES) {
      if (doc[name].length === 0) continue;
      // Left out by readLog() for now, because the clock jumped back. fixFutureDates() gives them their place.
      const early = LOGS[name].load().filter((e) => e[0] > Date.now() + DAY_MS);
      saveLog(name, mergeLogs<Logs[LogName]>(doc[name], early));
    }
    if (doc.level) setIfChanged(LEVEL_KEY, JSON.stringify({ ...readJson<object>(LEVEL_KEY), updatedAt: undefined, ...doc.level }));
  } catch {
    return false;
  }
  // Large, and worked out again by itself when it does not fit.
  try { if (doc.analysis) setIfChanged(ANALYSIS_KEY, JSON.stringify(doc.analysis)); } catch { /* full */ }
  return true;
}

// ── Safety copies ───────────────────────────────────────────────────────────

export function hasProgress(doc: SyncDoc): boolean {
  return doc.sets.some((s) => s.puzzles.some(wasTried));
}

export function safetyCopies(): SafetyCopy[] {
  const copies = readJson<SafetyCopy[]>(COPIES_KEY);
  return Array.isArray(copies) ? copies : [];
}

export function hasSafetyCopies(): boolean {
  return localStorage.getItem(COPIES_KEY) !== null;
}

/** False when there is no room. Then nothing may be replaced. */
export function keepSafetyCopy(what: string, doc: SyncDoc, device: string): boolean {
  const keys: Record<string, string> = { ctt_woodpecker: JSON.stringify(toStore(doc, device)) };
  if (doc.level) keys[LEVEL_KEY] = JSON.stringify(doc.level);
  if (doc.analysis) keys[ANALYSIS_KEY] = JSON.stringify(doc.analysis);
  for (const [key, setting] of Object.entries(doc.settings)) keys[key] = setting.value;
  try {
    const copy: SafetyCopy = { savedAt: Date.now(), what, keys };
    localStorage.setItem(COPIES_KEY, JSON.stringify([copy, ...safetyCopies()].slice(0, COPIES_KEPT)));
    return true;
  } catch {
    return false;
  }
}

/** A normal backup file: what this browser has now, with the training data of the copy. */
export function copyAsFile(copy: SafetyCopy): string {
  return buildFullBackup(copy.keys);
}

export function dropSafetyCopy(savedAt: number): void {
  const left = safetyCopies().filter((c) => c.savedAt !== savedAt);
  if (left.length) localStorage.setItem(COPIES_KEY, JSON.stringify(left));
  else localStorage.removeItem(COPIES_KEY);
}
