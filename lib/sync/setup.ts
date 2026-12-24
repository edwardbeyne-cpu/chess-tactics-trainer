/** Turning sync on, joining from another device, and replacing a leaked link. */

import { isMastered, loadStore, saveStore, savingWorks, setName, setRule } from "@/lib/woodpecker";
import { ApiError, clockIsWrong, createProfile, pull, replaceSecret, type ApiProblem, type Credentials } from "./api";
import type { SyncEngine } from "./engine";
import { newCredentials, newDeviceName, newEpochId, newSecret } from "./link";
import {
  fixFutureDates, hasProgress, keepSafetyCopy, peekLocal, readLink, readLocal, writeLink, writeLocal, writeState, type Link,
} from "./local";
import { emptyDoc, mergeDocs, mergeLogs, wasTried } from "./merge";
import { fromParts, UnreadableData } from "./parts";
import type { SyncDoc } from "./schema";

/**
 * full       this browser has no room for a safety copy, so nothing was changed
 * update     the shared data comes from a newer version of the app
 * empty      this device has no sets to share yet
 * not-ready  the other device has not finished its first upload
 * clock      this device's clock is wrong
 */
export type SetupProblem = ApiProblem | "full" | "update" | "empty" | "not-ready" | "clock";

export class SetupError extends Error {
  readonly problem: SetupProblem;
  constructor(problem: SetupProblem) {
    super(`sync setup: ${problem}`);
    this.problem = problem;
  }
}

function asSetupError(e: unknown): SetupError {
  if (e instanceof SetupError) return e;
  if (e instanceof ApiError) return new SetupError(e.problem);
  if (e instanceof UnreadableData) return new SetupError("update");
  return new SetupError("full"); // the only thing left that can fail here is saving
}

/** Make this device's data the start of a new generation, which every linked device then takes over. */
function startEpoch(link: Link, after: number): void {
  readLocal(link.device, Date.now()); // gives the store this device's new name
  const store = loadStore();
  const at = Math.max(Date.now(), after + 1);
  // What was solved on other devices stays theirs: they bring the same solves along when they are linked again.
  store.shared = { device: link.device, epoch: { at, id: newEpochId() }, solvedElsewhere: store.shared?.solvedElsewhere ?? {} };
  if (!saveStore(store)) throw new SetupError("full");
}

export async function turnOn(engine: SyncEngine): Promise<void> {
  if (loadStore().sets.length === 0) throw new SetupError("empty");
  if (!savingWorks()) throw new SetupError("full");
  try {
    const link: Link = { ...newCredentials(), device: newDeviceName() };
    const { now } = await createProfile(link);
    if (clockIsWrong(now)) throw new SetupError("clock");
    writeState({ rev: 0, syncedAt: null, settings: {} });
    startEpoch(link, 0);
    writeLink(link);
  } catch (e) {
    throw asSetupError(e);
  }
  await engine.sync();
}

/** One side of the choice, in the words the player sees. */
export interface SideSummary {
  username: string | null;
  sets: string[];
  mastered: number;
  tried: number;
  lastTrained: number;
}

export function describeSide(doc: SyncDoc): SideSummary {
  const trained = doc.sets.filter((s) => s.puzzles.some(wasTried));
  const tried = trained.flatMap((s) => s.puzzles.filter(wasTried).map((p) => ({ p, mastered: isMastered(p, setRule(s)) })));
  return {
    username: doc.settings.ctt_custom_username?.value ?? null,
    sets: (trained.length ? trained : doc.sets).map(setName),
    mastered: tried.filter((t) => t.mastered).length,
    tried: tried.length,
    lastTrained: Math.max(0, ...tried.map((t) => t.p.lastAttemptAt)),
  };
}

export type Side = "here" | "shared";

export interface JoinPreview {
  who: Credentials;
  rev: number;
  /** The server's clock. */
  now: number;
  shared: SyncDoc;
  /** ask: two different histories, and the player has to say which one to keep. */
  plan: "take" | "merge" | "ask";
  here: SideSummary;
  there: SideSummary;
  suggested: Side;
}

/**
 * Sets with the same id began as one set, on this device or in a backup of it,
 * and can be merged puzzle by puzzle. Sets that merely share a number cannot.
 */
export function planJoin(here: SyncDoc, shared: SyncDoc): JoinPreview["plan"] {
  if (!hasProgress(here)) return "take";
  const known = new Set([...shared.sets.map((s) => s.id), ...Object.keys(shared.deletedSets)]);
  const trained = here.sets.filter((s) => s.puzzles.some(wasTried));
  const unknown = trained.filter((s) => !known.has(s.id));
  if (unknown.length === 0) return "merge";
  const clash = unknown.some((s) => shared.sets.some((t) => t.kind === s.kind && t.setNumber === s.setNumber));
  return clash || unknown.length === trained.length ? "ask" : "merge";
}

function moreProgress(here: SideSummary, there: SideSummary): Side {
  const difference = here.mastered - there.mastered || here.tried - there.tried || here.lastTrained - there.lastTrained;
  return difference > 0 ? "here" : "shared";
}

/** Look at the shared data. Changes nothing on this device. */
export async function previewJoin(who: Credentials): Promise<JoinPreview> {
  try {
    const pulled = await pull(who, new Map());
    if (clockIsWrong(pulled.now)) throw new SetupError("clock");
    if (pulled.parts.size === 0) throw new SetupError("not-ready");
    const shared = fromParts(pulled.parts, Date.now());
    const mine = peekLocal(newDeviceName(), Date.now());
    const here = describeSide(mine);
    const there = describeSide(shared);
    return { who, rev: pulled.rev, now: pulled.now, shared, plan: planJoin(mine, shared), here, there, suggested: moreProgress(here, there) };
  } catch (e) {
    throw asSetupError(e);
  }
}

/** The day's total stays what it was on the busier device: a restored backup counts the same solves again. */
function countCopiesOnce(here: SyncDoc, shared: SyncDoc, device: string): SyncDoc["solved"] {
  const elsewhere: Record<string, number> = {};
  for (const days of Object.values(shared.solved)) for (const [day, n] of Object.entries(days)) elsewhere[day] = (elsewhere[day] ?? 0) + n;
  const own = Object.entries(here.solved[device] ?? {}).map(([day, n]) => [day, n - (elsewhere[day] ?? 0)] as const);
  return { [device]: Object.fromEntries(own.filter(([, n]) => n > 0)) };
}

/**
 * Link this device. `keep` only matters when the preview says "ask"; the side
 * that loses is kept as a file first, and without room for it nothing changes.
 */
export async function completeJoin(engine: SyncEngine, preview: JoinPreview, keep: Side): Promise<void> {
  if (!savingWorks()) throw new SetupError("full");
  const { who, shared, plan, rev } = preview;
  const link: Link = { ...who, device: newDeviceName() };
  try {
    fixFutureDates(preview.now);
    const neverLinked = !loadStore().shared;
    const here = peekLocal(link.device, Date.now());
    const copy = (what: string, doc: SyncDoc) => {
      if (!keepSafetyCopy(what, doc, link.device)) throw new SetupError("full");
    };
    if (plan === "ask" && keep === "here") {
      copy("The shared progress, before this device replaced it", shared);
      writeState({ rev, syncedAt: null, settings: {} });
      startEpoch(link, shared.epoch.at);
    } else {
      if (plan === "ask") copy("This device's progress from before it was linked", here);
      const imported = here.sets.filter((s) => s.kind === "own");
      const knownIds = new Set(shared.sets.map((s) => s.id));
      const next = plan === "ask" ? { ...shared, drills: mergeLogs(here.drills, shared.drills), moments: mergeLogs(here.moments, shared.moments) }
        // Nothing trained here yet, but puzzles imported from a file cannot be built again.
        : plan === "take" ? mergeDocs(shared, { ...emptyDoc(), epoch: shared.epoch, sets: imported, drills: here.drills, moments: here.moments })
        : mergeDocs(shared, {
          ...here,
          epoch: shared.epoch,
          sets: here.sets.filter((s) => knownIds.has(s.id) || s.kind === "own" || s.puzzles.some(wasTried)),
          solved: neverLinked ? countCopiesOnce(here, shared, link.device) : here.solved,
        });
      if (!writeLocal(next, link.device)) throw new SetupError("full");
      writeState({ rev, syncedAt: null });
    }
    // Last, so that a page closed half-way is simply not linked yet.
    writeLink(link);
  } catch (e) {
    throw asSetupError(e);
  }
  await engine.sync();
}

/** After this, the old link and every device still using it are shut out. */
export async function replaceLink(engine: SyncEngine): Promise<void> {
  // An earlier try may have reached the server unnoticed: find out which secret counts.
  if (readLink()?.nextSecret) await engine.sync();
  const link = readLink();
  if (!link) return;
  const secret = newSecret();
  try {
    // Remembered first: if the answer gets lost, the next sync tries both.
    writeLink({ ...link, nextSecret: secret });
    await replaceSecret(link, secret);
    writeLink({ profile: link.profile, device: link.device, secret });
  } catch (e) {
    throw asSetupError(e);
  }
  await engine.sync();
}
