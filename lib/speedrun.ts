/**
 * Speedrun: every puzzle of a mastered set once more, in one go and in a new
 * order, each in under 10 seconds and without help. A perfect run earns Diamond.
 * It is an extra: the next set doesn't ask for it, and nothing in a run changes
 * the set or its reviews.
 *
 * A finished run is one line in the drill log, under a type of its own, so it
 * syncs and is in the backup: the set is the "puzzle", its rating is the score,
 * and "clean" means perfect. The Drills page doesn't know the type.
 *
 * The run that is going on stays on this device. The clock doesn't stop for a
 * reload: the puzzle that was on the board then counts as too slow.
 */

import { recordDrill, type DrillLog } from "@/lib/drill-log";
import type { WoodpeckerSet } from "@/lib/woodpecker";

export const SPEEDRUN = "speedrun";
const KEY = "ctt_speedrun";
/** A longer break between two puzzles than this, and it isn't one go any more. */
export const LONGEST_BREAK_MS = 60 * 60_000;

export type Slip = "missed" | "slow";

export interface Run {
  version: 1;
  setId: string;
  startedAt: number;
  /** Puzzle ids. */
  order: string[];
  /** How many are behind the player. */
  at: number;
  /** What went wrong, with the moves up to the wrong one. */
  slips: Array<{ id: string; how: Slip; played?: string[] }>;
  /** Time spent on the puzzles, without the moments in between. */
  ms: number;
  lastAt: number;
  /** A puzzle is on the board. */
  open: boolean;
}

/** Only for a set that was mastered. A calculation set has no clock to beat. */
export const canRun = (set: WoodpeckerSet): boolean => set.kind !== "calculation" && set.completedAt !== null && set.puzzles.length > 0;

export function newRun(set: WoodpeckerSet, now = Date.now(), random = Math.random): Run {
  const order = set.puzzles.map((p) => p.id);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return { version: 1, setId: set.id, startedAt: now, order, at: 0, slips: [], ms: 0, lastAt: now, open: false };
}

export const isOver = (run: Run): boolean => run.at >= run.order.length;
export const isPerfect = (run: Run): boolean => run.slips.length === 0;
/** How many were right so far. */
export const score = (run: Run): number => run.at - run.slips.length;

/** The puzzle on the board is done. */
export function answer(run: Run, result: "right" | Slip, ms: number, played?: string[], now = Date.now()): Run {
  return {
    ...run,
    at: run.at + 1,
    slips: result === "right" ? run.slips : [...run.slips, { id: run.order[run.at], how: result, ...(played && { played }) }],
    ms: run.ms + Math.max(0, ms),
    lastAt: now,
    open: false,
  };
}

// ── The run that is going on ────────────────────────────────────────────────

/** False when the browser refused. The run can go on, but a reload would lose it. */
export function saveRun(run: Run | null): boolean {
  try {
    if (run) localStorage.setItem(KEY, JSON.stringify(run));
    else localStorage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}

/** The unfinished run, if its set is still there and the break wasn't too long. */
export function loadRun(sets: WoodpeckerSet[], now = Date.now()): Run | null {
  if (typeof window === "undefined") return null;
  try {
    const run = JSON.parse(localStorage.getItem(KEY) ?? "null") as Run | null;
    if (run?.version !== 1 || !Array.isArray(run.order) || !Array.isArray(run.slips) || !Number.isInteger(run.at)) return null;
    const ids = new Set(sets.find((s) => s.id === run.setId)?.puzzles.map((p) => p.id));
    if (isOver(run) || now - run.lastAt > LONGEST_BREAK_MS || !run.order.every((id) => ids.has(id))) return null;
    return run;
  } catch {
    return null;
  }
}

/** Go on after a break. Whatever was on the board when the page closed has run out of time. */
export function resume(run: Run, now = Date.now()): Run {
  return run.open ? answer(run, "slow", 0, undefined, now) : run;
}

// ── Finished runs ───────────────────────────────────────────────────────────

/** False when the browser refused to save it. */
export function recordRun(run: Run): boolean {
  return recordDrill({ type: SPEEDRUN, id: run.setId, rating: score(run), clean: isPerfect(run), ms: run.ms, level: run.order.length });
}

export interface RunRecord {
  runs: number;
  /** Most right in one run. */
  best: number;
  diamond: boolean;
  /** Of the perfect ones. */
  fastestMs: number | null;
}

/** What was reached in each set, by set id. */
export function runRecords(drills: DrillLog): Map<string, RunRecord> {
  const records = new Map<string, RunRecord>();
  for (const [, type, id, right, perfect, ms] of drills.log) {
    if (type !== SPEEDRUN) continue;
    const r = records.get(id) ?? { runs: 0, best: 0, diamond: false, fastestMs: null };
    records.set(id, {
      runs: r.runs + 1,
      best: Math.max(r.best, right),
      diamond: r.diamond || perfect === 1,
      fastestMs: perfect === 1 ? Math.min(r.fastestMs ?? Infinity, ms) : r.fastestMs,
    });
  }
  return records;
}
