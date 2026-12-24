/**
 * Keeps this device in step with the others.
 *
 * It pulls when the app opens or becomes visible, and pushes a few seconds
 * after something was saved and when the page is hidden. Offline it does
 * nothing but try again later: the app itself never waits for it.
 *
 * Two rules protect the training screen. While a puzzle is being solved
 * (`hold`), pulled data waits and nothing saved here is touched. And while the
 * browser refuses to save, memory is ahead of what is stored, so syncing stops
 * altogether.
 */

import { savingWorks } from "@/lib/woodpecker";
import { ApiError, clockIsWrong, LAST_REQUEST_LIMIT, pull, push, pushBody, type Change, type Pulled } from "./api";
import {
  fixFutureDates, forgetLink, hasProgress, keepSafetyCopy, readLink, readLocal, readState, savedText, writeLink, writeLocal,
  writeState, type Link,
} from "./local";
import { emptyDoc, mergeDocs } from "./merge";
import { fromParts, sameParts, toParts, UnreadableData, type Parts } from "./parts";
import { isPartKey, isValidPart, parseSetPart, type SyncDoc } from "./schema";

const TICK_MS = 2_500;
const MAX_ROUNDS = 25;
const FIRST_RETRY_MS = 15_000;
const LAST_RETRY_MS = 5 * 60_000;
/** Longer than any request, so only a tab that the browser put to sleep keeps the others waiting. */
const LOCK_PATIENCE_MS = 45_000;
const BATCH_PARTS = 60;
const BATCH_CHARS = 2_000_000;

/**
 * off      this device is not linked
 * syncing  busy
 * ok       up to date
 * offline  no answer; tries again by itself
 * auth     the link was replaced on another device
 * clock    this device's clock is wrong
 * storage  this browser has no room left
 * update   the shared data was written by a newer version of the app
 * paused   the server refused this device's data
 */
export type SyncPhase = "off" | "syncing" | "ok" | "offline" | "auth" | "clock" | "storage" | "update" | "paused";

export interface SyncStatus {
  phase: SyncPhase;
  syncedAt: number | null;
  /** A set with something unexpected in it stays on this device; the rest is shared. */
  leftOut: boolean;
}

class Stopped extends Error {
  readonly phase: SyncPhase;
  constructor(phase: SyncPhase) {
    super(`sync stopped: ${phase}`);
    this.phase = phase;
  }
}

interface Remote {
  profile: string;
  rev: number;
  parts: Parts;
  doc: SyncDoc;
}

export const NOT_LINKED: SyncStatus = { phase: "off", syncedAt: null, leftOut: false };

/**
 * One tab at a time, so that tabs do not send the same changes twice. The data
 * does not depend on it: the server checks the revision either way.
 */
async function oneTabAtATime(work: () => Promise<void>): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.locks) return work();
  const patience = new AbortController();
  const timer = setTimeout(() => patience.abort(), LOCK_PATIENCE_MS);
  let started = false;
  try {
    await navigator.locks.request("ctt_sync", { signal: patience.signal }, () => {
      started = true;
      clearTimeout(timer);
      return work();
    });
  } catch {
    if (!started) await work();
  }
}

export class SyncEngine {
  private remote: Remote | null = null;
  private status: SyncStatus = NOT_LINKED;
  private holds = 0;
  private waitingToApply = false;
  private wanted = false;
  private wantPull = true;
  private running: Promise<void> | null = null;
  private seen: Array<string | null> | null = null;
  private dueAt: number | null = null;
  private failures = 0;
  private leftOut = false;
  private readonly statusListeners = new Set<() => void>();
  private readonly appliedListeners = new Set<() => void>();

  // ── For the screens ──

  getStatus = (): SyncStatus => this.status;

  subscribe = (listener: () => void): (() => void) => {
    this.statusListeners.add(listener);
    return () => { this.statusListeners.delete(listener); };
  };

  /** Called after data from another device was saved here. */
  onApplied(listener: () => void): () => void {
    this.appliedListeners.add(listener);
    return () => { this.appliedListeners.delete(listener); };
  }

  /** Nothing saved here changes until the returned function is called. */
  hold(): () => void {
    this.holds++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds--;
      if (this.holds > 0 || !this.waitingToApply) return;
      try { this.applyRemote(); } catch (e) { this.fail(e); }
    };
  }

  /** Has this page heard from the other devices? Always true when there are none. */
  isCurrent(): boolean {
    const link = readLink();
    return !link || this.remote?.profile === link.profile;
  }

  // ── When to sync ──

  start(): () => void {
    const onVisibility = () => { if (document.visibilityState === "visible") void this.sync(); else this.flush(); };
    const onHide = () => this.flush();
    const onOnline = () => void this.sync();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onHide);
    window.addEventListener("online", onOnline);
    const timer = setInterval(() => { if (document.visibilityState === "visible") this.tick(); }, TICK_MS);
    void this.sync();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("online", onOnline);
      clearInterval(timer);
    };
  }

  /** Notices anything saved by any screen or tab, without those having to know about syncing. */
  tick(now = Date.now()): void {
    const link = readLink();
    if (!link) {
      if (this.status.phase !== "off") this.setPhase("off");
      return;
    }
    const text = savedText();
    const before = this.seen;
    this.seen = text;
    if (before && text.some((t, i) => t !== before[i]) && savingWorks()) {
      readLocal(link.device, now); // dates changed settings, also while offline
      this.seen = savedText();
      this.dueAt = Math.min(this.dueAt ?? Infinity, now + TICK_MS - 100);
      return;
    }
    if (this.dueAt !== null && now >= this.dueAt) void this.sync(false);
  }

  /** Never rejects: problems end up in the status. */
  sync(pullFirst = true): Promise<void> {
    if (pullFirst) this.wantPull = true;
    this.wanted = true;
    this.running ??= this.run().finally(() => { this.running = null; });
    return this.running;
  }

  /** Stop syncing here. Everything trained so far stays on this device. */
  unlink(): void {
    this.flush();
    forgetLink();
    this.remote = null;
    this.waitingToApply = false;
    this.setPhase("off");
  }

  private async run(): Promise<void> {
    while (this.wanted) {
      this.wanted = false;
      this.dueAt = null;
      await oneTabAtATime(() => this.once());
    }
  }

  private async once(): Promise<void> {
    const link = readLink();
    if (!link) {
      this.remote = null;
      return this.setPhase("off");
    }
    if (!savingWorks()) return this.setPhase("storage");
    this.setPhase("syncing");
    try {
      await this.exchange(link);
      this.failures = 0;
      this.setPhase(readLink() ? "ok" : "off");
    } catch (e) {
      this.wantPull = true;
      // The link was renewed in this browser while the old one was in use.
      if (e instanceof ApiError && e.problem === "auth" && readLink() && readLink()?.secret !== link.secret) this.wanted = true;
      else this.fail(e);
    }
  }

  private fail(e: unknown): void {
    if (e instanceof Stopped) return this.setPhase(e.phase);
    if (e instanceof UnreadableData) return this.setPhase("update");
    if (e instanceof ApiError && e.problem === "auth") return this.setPhase("auth");
    if (e instanceof ApiError && e.problem === "refused") return this.setPhase("paused");
    this.dueAt = Date.now() + Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** this.failures++);
    this.setPhase("offline");
  }

  private setPhase(phase: SyncPhase): void {
    const next: SyncStatus = phase === "off" ? NOT_LINKED : { phase, syncedAt: readState().syncedAt, leftOut: this.leftOut };
    const { status } = this;
    if (status.phase === next.phase && status.syncedAt === next.syncedAt && status.leftOut === next.leftOut) return;
    this.status = next;
    for (const l of this.statusListeners) l();
  }

  // ── The exchange ──

  /** Pull if needed, save what is new, push what the server lacks; again if another device got in between. */
  private async exchange(link: Link): Promise<void> {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const known = this.remote;
      const pulling = this.wantPull || !known || known.profile !== link.profile || readState().rev !== known.rev;
      if (pulling) {
        this.wantPull = false;
        this.remote = await this.fetchRemote(link);
        if (!this.stillLinked(link)) return;
      }
      this.applyRemote();
      const change = this.unsent(BATCH_CHARS);
      if (!change) {
        writeState({ rev: this.remote?.rev, syncedAt: Date.now() });
        return;
      }
      const base = this.remote!.rev;
      try {
        const { rev } = await push(readLink() ?? link, pushBody(base, change));
        if (!this.stillLinked(link)) return;
        this.accepted(base, change, rev);
      } catch (e) {
        // The server also refuses dates from a clock that has gone wrong since the
        // last pull. Pulling again checks the clock, and corrects those dates.
        const again = e instanceof ApiError && (e.problem === "conflict" || (e.problem === "refused" && !pulling));
        if (!again) throw e;
        this.wantPull = true;
        await new Promise((r) => setTimeout(r, 50 + Math.random() * 250)); // let the other device finish
      }
    }
    throw new ApiError("offline");
  }

  private stillLinked(link: Link): boolean {
    const now = readLink();
    return now?.profile === link.profile && now.device === link.device;
  }

  private async fetchRemote(link: Link): Promise<Remote> {
    const have = this.remote?.profile === link.profile ? this.remote.parts : toParts(readLocal(link.device, Date.now()));
    let pulled: Pulled;
    try {
      pulled = await pull(link, have);
    } catch (e) {
      // A renewed secret may have reached the server without us hearing back.
      if (!link.nextSecret || !(e instanceof ApiError) || e.problem !== "auth") throw e;
      const renewed: Link = { profile: link.profile, secret: link.nextSecret, device: link.device };
      pulled = await pull(renewed, have);
      if (this.stillLinked(link)) writeLink(renewed);
    }
    const now = Date.now();
    if (!savingWorks()) throw new Stopped("storage"); // may have changed while waiting
    if (clockIsWrong(pulled.now)) throw new Stopped("clock");
    fixFutureDates(pulled.now);
    return { profile: link.profile, rev: pulled.rev, parts: pulled.parts, doc: pulled.parts.size ? fromParts(pulled.parts, now) : emptyDoc() };
  }

  /** Save what the other devices did. */
  private applyRemote(): void {
    const link = readLink();
    if (!this.remote || !link || link.profile !== this.remote.profile) return;
    this.waitingToApply = this.holds > 0;
    if (this.waitingToApply) return;
    if (!savingWorks()) throw new Stopped("storage");

    const local = readLocal(link.device, Date.now());
    const merged = mergeDocs(local, this.remote.doc);
    if (sameParts(toParts(local), toParts(merged))) return;
    const replaced = merged.epoch.id !== local.epoch.id;
    if (replaced && hasProgress(local) && !keepSafetyCopy("This device's progress, before another device replaced it", local, link.device)) {
      throw new Stopped("storage");
    }
    if (!writeLocal(merged, link.device)) throw new Stopped("storage");
    this.seen = savedText();
    for (const l of this.appliedListeners) l();
  }

  /**
   * What the server lacks, up to about `limit` characters. A set's layout and
   * progress only travel together when both changed, or its progress could
   * mention puzzles nobody else knows.
   */
  private unsent(limit: number): Change | null {
    const link = readLink();
    if (!this.remote || !link) return null;
    if (!savingWorks()) throw new Stopped("storage");
    const now = Date.now();
    const known = this.remote.parts;
    const parts = toParts(mergeDocs(readLocal(link.device, now), this.remote.doc));
    this.seen = savedText(); // what is saved from here on counts as new
    this.leftOut = false;

    const groups = new Map<string, string[]>();
    for (const [key, text] of parts) {
      if (known.get(key) === text) continue;
      const group = parseSetPart(key)?.setId ?? key;
      groups.set(group, [...(groups.get(group) ?? []), key]);
    }
    // Something this version doesn't know was put there by a newer one. It is not ours to remove.
    const drop = [...known.keys()].filter((key) => !parts.has(key) && isPartKey(key));
    if (groups.size === 0 && drop.length === 0) return null;

    const put: Parts = new Map();
    let size = drop.join().length + 100;
    // Newest sets first: with a long history sent in several rounds, the one in training is there from the start.
    const newestFirst = [...groups.keys()].reverse().sort((a, b) => Number(b === "meta") - Number(a === "meta"));
    for (const group of newestFirst) {
      const keys = groups.get(group)!;
      if (!keys.every((k) => isValidPart(k, JSON.parse(parts.get(k)!), now))) {
        if (group === "meta") throw new Stopped("paused");
        this.leftOut = true;
        continue;
      }
      const chars = keys.reduce((n, k) => n + k.length + parts.get(k)!.length + 6, 0);
      const fits = size + chars <= limit && put.size + keys.length <= BATCH_PARTS;
      if (!fits && (limit < BATCH_CHARS || put.size > 0)) continue;
      size += chars;
      for (const key of keys) put.set(key, parts.get(key)!);
    }
    return put.size || drop.length ? { put, drop } : null;
  }

  private accepted(base: number, change: Change, rev: number): void {
    if (this.remote?.rev !== base) return; // something newer was pulled meanwhile
    const parts = new Map(this.remote.parts);
    for (const key of change.drop) parts.delete(key);
    for (const [key, text] of change.put) parts.set(key, text);
    this.remote = { ...this.remote, rev, parts, doc: fromParts(parts, Date.now()) };
    writeState({ rev, syncedAt: Date.now() });
  }

  /** The page is going away: send the last changes in one small request that can outlive it. */
  flush(): void {
    const link = readLink();
    const remote = this.remote;
    if (!link || !remote || remote.profile !== link.profile || remote.rev === 0 || !savingWorks()) return;
    if (readState().rev !== remote.rev) return; // another tab is ahead; the next pull sorts it out
    try {
      // Replacing everything is too important to send in pieces from a closing page.
      if (readLocal(link.device, Date.now()).epoch.id !== remote.doc.epoch.id) return;
      const change = this.unsent(LAST_REQUEST_LIMIT);
      if (!change) return;
      this.dueAt = Date.now() + TICK_MS; // in case the page stays after all and this fails
      push(link, pushBody(remote.rev, change), true)
        .then(({ rev }) => { if (this.stillLinked(link)) this.accepted(remote.rev, change, rev); })
        .catch(() => { this.wantPull = true; });
    } catch (e) {
      this.fail(e);
    }
  }
}
