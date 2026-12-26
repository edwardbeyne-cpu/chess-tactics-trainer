/**
 * Woodpecker training sets with spaced repetition.
 *
 *   speed        200 puzzles at or just above the player's level. Mastered = a
 *                clean solve in under 10 seconds.
 *   calculation  50 harder and longer puzzles, no time limit. The player enters
 *                the whole line before a piece moves: see lib/line.ts.
 *                Mastered = any clean solve.
 *   own          Imported puzzles from the player's own games.
 *
 * How a set is worked through:
 *   1. Blocks. A set is split into blocks of 50. Training goes on to puzzles
 *      that were never tried, block after block: trying all 50 opens the next.
 *   2. Missed or too slow. Solving a puzzle minutes after missing it, or faster
 *      minutes after a slow solve, only shows a fresh memory. So it waits 3 days
 *      before it can count again, and practising or studying it in between
 *      starts the 3 days over.
 *   3. Reviews. A mastered puzzle comes back after 1, 3, 7 and 21 days.
 *      Passing moves it to the next interval; after the last one it is learned.
 *      Missed or too slow, it waits 3 days like any other.
 *   4. The end. A set is complete once every puzzle is mastered and none waits.
 *      A calculation set doesn't wait for its missed puzzles.
 *
 * Reviews are offered before new puzzles. Puzzles never repeat across sets, and
 * each new set is built for a higher level than the last.
 */

import { Chess } from "chess.js";
import { loadAnalysis } from "@/lib/analysis-runner";
import { drilledIds } from "@/lib/drill-log";
import { getRatings, getUsername, levelFromGames, type GameLevel } from "@/lib/profile";
import { getTacticsRatingData } from "@/lib/storage";

export type SetKind = "speed" | "calculation" | "own";

/** How a puzzle earns "mastered" in a given set. */
export type MasteryRule = "under10s" | "anySolve";

export type PuzzleStatus = "new" | "missed" | "slow" | "fast" | "mastered";

/** Context carried by puzzles built from the user's own games. */
export interface PuzzleMeta {
  youPlayed?: string;
  best?: string;
  drop?: number;
  gameUrl?: string;
  refutation?: string;
  timeClass?: string;
  moveNo?: number;
}

export interface WoodpeckerPuzzle {
  id: string;
  fen: string;          // player to move
  solution: string[];   // UCI, odd length, solution[0] is the player's move
  rating: number;
  theme: string;
  source: "lichess" | "own-game";
  attempts: number;
  solves: number;       // clean correct solves (no hint, not a retry)
  bestTimeMs: number | null;
  lastAttemptAt: number;
  /** Was the very first attempt a clean solve? Drives the difficulty hint. */
  firstTry?: boolean;
  firstTryAt?: number;
  /** When it was mastered for the first time. Kept if it slips later. */
  masteredAt?: number;
  /** Reviews passed so far: an index into REVIEW_DAYS. */
  reviewStage?: number;
  /** Local midnight of the day the next review is due. */
  dueAt?: number | null;
  /** When a change of the mastery rule last reset this puzzle's reviews. */
  editedAt?: number;
  meta?: PuzzleMeta;
}

/** An untried puzzle hidden by one the player solved on another device. */
export interface CoveredPuzzle {
  at: number;
  /** null when the set had no untried place left and grew by one instead. */
  puzzle: WoodpeckerPuzzle | null;
}

export interface WoodpeckerSet {
  id: string;
  kind: SetKind;
  setNumber: number;
  targetRating: number;
  ratingFloor: number;
  ratingCeiling: number;
  puzzles: WoodpeckerPuzzle[];
  cursor: number;       // next index to serve in sequential mode
  createdAt: number;
  completedAt: number | null;
  /** Absent on sets stored before mastery rules were configurable. */
  masteryRule?: MasteryRule;
  /** How many blocks of 50 are open. Absent on sets stored before blocks. */
  unlockedBlocks?: number;
  /** When the difficulty was last changed; earlier results no longer apply. */
  tunedAt?: number;
  /** When untried puzzles were last swapped, for any reason. */
  layoutAt?: number;
  /** When the mastery rule was last changed. */
  ruleAt?: number;
  /** Only after linking devices: see arrange() in lib/sync/merge.ts. */
  covered?: CoveredPuzzle[];
  /** Display name for imported sets. */
  label?: string;
}

export interface WoodpeckerStore {
  version: 1;
  sets: WoodpeckerSet[];
  /** Puzzles solved per day, on all linked devices together. */
  solvedByDay: Record<string, number>;
  /** Sets the player removed, so a linked device does not bring them back. */
  deletedSets?: Record<string, number>;
  /** Only on a device that was linked to others: see lib/sync/local.ts. */
  shared?: SharedInfo;
}

export interface SharedInfo {
  /** This device's name in the shared data. */
  device: string;
  /** Which generation of the shared data the sets belong to. */
  epoch: { at: number; id: string };
  /** The part of solvedByDay that was solved on other devices, by device. */
  solvedElsewhere: Record<string, Record<string, number>>;
}

export const SPEED_SET_SIZE = 200;
export const CALC_SET_SIZE = 50;
export const MASTERY_MS = 10_000;
export const FAST_MS = 30_000;
export const BLOCK_SIZE = 50;
/** Days until each review, counted from the previous success. */
export const REVIEW_DAYS = [1, 3, 7, 21];
/** The review that settles a puzzle that was missed or too slow, as an index into REVIEW_DAYS. */
const MISSED_STAGE = 1;
/** How long such a puzzle waits, so that solving it shows more than a fresh memory. */
export const MISSED_WAIT_DAYS = REVIEW_DAYS[MISSED_STAGE];
/** Puzzles mastered before reviews existed are eased in at this rate. */
const BACKLOG_PER_DAY = 20;
const OWN_GAME_PUZZLES_PER_SET = 24;

const STORE_KEY = "ctt_woodpecker";

// ── Storage ─────────────────────────────────────────────────────────────────

function emptyStore(): WoodpeckerStore {
  return { version: 1, sets: [], solvedByDay: {} };
}

export function loadStore(): WoodpeckerStore {
  if (typeof window === "undefined") return emptyStore();
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return emptyStore();
    const parsed = JSON.parse(raw) as WoodpeckerStore;
    if (parsed?.version !== 1 || !Array.isArray(parsed.sets)) return emptyStore();
    return reconcile({ ...emptyStore(), ...parsed });
  } catch {
    return emptyStore();
  }
}

/** Fill in anything an older version of the app did not store. */
function reconcile(store: WoodpeckerStore): WoodpeckerStore {
  let changed = false;
  for (const set of store.sets) {
    const rule = setRule(set);
    for (const p of set.puzzles) if (giveWait(p, rule)) changed = true;
    if (!set.completedAt && allDone(set)) {
      set.completedAt = Date.now();
      changed = true;
    }
    if (set.unlockedBlocks === undefined) {
      // Stored before blocks existed. A finished set is open throughout, and
      // anything missed in it since then comes back as a review.
      set.unlockedBlocks = set.completedAt ? blockCount(set) : 1;
      if (set.completedAt) {
        for (const p of set.puzzles) if (!isMastered(p, rule)) p.dueAt = dayStart();
      }
      changed = true;
    }
    for (const p of set.puzzles) {
      // Counted only because the time limit was off for a while: undo it.
      if (rule === "under10s" && masteredWithoutLimit(p)) {
        delete p.masteredAt;
        changed = true;
      }
      // Mastered before the date was recorded. The last attempt is the best
      // guess: finished puzzles were rarely served again back then.
      if (p.masteredAt === undefined && p.lastAttemptAt > 0 && isMastered(p, rule)) {
        p.masteredAt = p.lastAttemptAt;
        changed = true;
      }
    }
    if (unlockFinishedBlocks(set)) changed = true;
    if (scheduleBacklog(set)) changed = true;
  }
  if (separateNumbers(store.sets)) changed = true;
  if (changed) saveStore(store);
  return store;
}

/**
 * Missed and slow puzzles used to come back in the same block, and after
 * mastering them there the next day. Give those the wait they would get now.
 * What was mastered that way after a miss has to be solved again.
 *
 * Stage and date only ever go up here. Between equal attempts linked devices
 * keep the higher ones, so anything else would be undone and redone for ever.
 */
function giveWait(p: WoodpeckerPuzzle, rule: MasteryRule): boolean {
  if (!inMissed(p, rule) || (p.dueAt != null && (p.reviewStage ?? 0) >= MISSED_STAGE)) return false;
  p.reviewStage = Math.max(p.reviewStage ?? 0, MISSED_STAGE);
  p.dueAt = Math.max(p.dueAt ?? 0, dayStart(MISSED_WAIT_DAYS, p.lastAttemptAt));
  return true;
}

/**
 * Two linked devices can each build the next set while offline. Both are kept,
 * and the later one takes the next number so they can be told apart.
 */
function separateNumbers(sets: WoodpeckerSet[]): boolean {
  let changed = false;
  for (const kind of ["speed", "calculation"] as const) {
    let last = 0;
    const inOrder = sets.filter((s) => s.kind === kind).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
    for (const set of inOrder) {
      if (set.setNumber <= last) {
        set.setNumber = last + 1;
        changed = true;
      }
      last = set.setNumber;
    }
  }
  return changed;
}

/** Mastered puzzles with no review date yet get one, spread over several days. */
function scheduleBacklog(set: WoodpeckerSet): boolean {
  const rule = setRule(set);
  const waiting = set.puzzles
    .filter((p) => isMastered(p, rule) && p.dueAt == null && (p.reviewStage ?? 0) < REVIEW_DAYS.length)
    .sort((a, b) => a.lastAttemptAt - b.lastAttemptAt);
  waiting.forEach((p, i) => {
    p.reviewStage = p.reviewStage ?? 0;
    p.dueAt = dayStart(Math.floor(i / BACKLOG_PER_DAY));
  });
  return waiting.length > 0;
}

let lastSaveWorked = true;

/** False while the browser is refusing to save: memory is then ahead of disk. */
export function savingWorks(): boolean {
  return lastSaveWorked;
}

/** Returns false when the browser refused to save (storage full or blocked). */
export function saveStore(store: WoodpeckerStore): boolean {
  if (typeof window === "undefined") return false;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
    lastSaveWorked = true;
  } catch {
    lastSaveWorked = false;
  }
  return lastSaveWorked;
}

/**
 * Pick up what another tab or device saved while we were busy. When saving is
 * failing, the copy in memory is the newer one and must be kept.
 */
function syncFromSaved(store: WoodpeckerStore): void {
  if (lastSaveWorked) Object.assign(store, loadStore());
}

/** Local midnight, `offsetDays` from today (or from the day of `from`). Date maths keeps DST changes right. */
export function dayStart(offsetDays = 0, from = Date.now()): number {
  const d = new Date(from);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offsetDays).getTime();
}

/** Local calendar date, so an evening session does not count as tomorrow. */
function todayKey(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/**
 * The day a due date stands for. It is saved as midnight, and midnight falls on
 * another day one time zone further. Noon of that day does not.
 */
const dayOf = (dueAt: number): number => dayStart(0, dueAt + 43_200_000);

/** Whole days from today to a due date. */
export function daysUntil(dueAt: number): number {
  return Math.max(0, Math.round((dayOf(dueAt) - dayStart()) / 86_400_000));
}

export function solvedToday(store: WoodpeckerStore): number {
  return store.solvedByDay[todayKey()] ?? 0;
}

// ── Status ──────────────────────────────────────────────────────────────────

export function setName(set: WoodpeckerSet): string {
  if (set.kind === "speed") return `Set ${set.setNumber}`;
  if (set.kind === "calculation") return `Calculation ${set.setNumber}`;
  return set.label ?? `My games ${set.setNumber}`;
}

/** A set's mastery rule, defaulting by kind for sets stored before the field. */
export function setRule(set: WoodpeckerSet): MasteryRule {
  return set.masteryRule ?? (set.kind === "calculation" ? "anySolve" : "under10s");
}

export function puzzleStatus(p: WoodpeckerPuzzle, rule: MasteryRule): PuzzleStatus {
  if (p.attempts === 0) return "new";
  // Missed and not solved again after the wait since. Older versions let a fast solve minutes later count.
  if (p.bestTimeMs === null || (missCount(p) > 0 && (p.reviewStage ?? 0) <= MISSED_STAGE)) return "missed";
  if (rule === "anySolve") return "mastered";
  if (p.bestTimeMs < MASTERY_MS) return "mastered";
  if (p.bestTimeMs < FAST_MS) return "fast";
  return "slow";
}

export function isMastered(p: WoodpeckerPuzzle, rule: MasteryRule): boolean {
  return puzzleStatus(p, rule) === "mastered";
}

/** How often it was missed. A solve with a hint counts, a retry straight after does not. */
export function missCount(p: WoodpeckerPuzzle): number {
  return Math.max(0, p.attempts - p.solves);
}

/**
 * On the list "Missed or too slow": tried and not mastered. Not served in
 * training, but back on its date. Every puzzle is new, mastered or on the list.
 */
export function inMissed(p: WoodpeckerPuzzle, rule: MasteryRule): boolean {
  return p.attempts > 0 && !isMastered(p, rule);
}

/**
 * Has a set reached its goal: every puzzle mastered, and every one that was
 * missed or too slow solved again after its wait? That opens the next set. Once
 * complete it stays so, whatever slips in a later review.
 */
function allDone(set: WoodpeckerSet): boolean {
  const rule = setRule(set);
  // Whole lines take many more tries. Waiting for the last one would leave days without any calculation.
  return set.puzzles.length > 0 && set.puzzles.every((p) => p.attempts > 0 && (set.kind === "calculation" || !inMissed(p, rule)));
}

/** Would requiring under 10 seconds restart the reviews of slower solves? */
export function timeLimitRestartsReviews(set: WoodpeckerSet): boolean {
  return set.puzzles.some(
    (p) => (p.bestTimeMs ?? 0) >= MASTERY_MS && (p.dueAt != null || (p.reviewStage ?? 0) > 0)
  );
}

/** Is the date this was mastered one that only counts while the set has no time limit? */
export function masteredWithoutLimit(p: WoodpeckerPuzzle): boolean {
  return p.masteredAt !== undefined && p.masteredAt === p.lastAttemptAt && (p.bestTimeMs ?? 0) >= MASTERY_MS;
}

/**
 * The date for something that replaces what was done at `before`. Devices go
 * by dates to tell which came later, and the clock can say otherwise: it was
 * wrong and got corrected, or `before` comes from a device whose clock is ahead.
 */
function laterThan(before = 0): number {
  return Math.max(Date.now(), before + 1);
}

/** Switch a set's mastery rule. Statuses are derived, so this is instant. */
export function setMasteryRule(store: WoodpeckerStore, setId: string, rule: MasteryRule): void {
  const set = store.sets.find((s) => s.id === setId);
  if (!set) return;
  set.masteryRule = rule;
  set.ruleAt = laterThan(set.ruleAt);
  if (allDone(set)) set.completedAt ??= Date.now();
  else if (rule === "under10s") set.completedAt = null;
  // No longer mastered under the stricter rule: it waits from its last try, not until its review day.
  for (const p of set.puzzles) {
    if (p.attempts === 0 || isMastered(p, rule) || (missCount(p) > 0 && p.dueAt != null && (p.reviewStage ?? 0) <= MISSED_STAGE)) continue;
    p.dueAt = null;
    p.reviewStage = 0;
    p.editedAt = set.ruleAt;
    giveWait(p, rule);
  }
  unlockFinishedBlocks(set);
  scheduleBacklog(set);
  saveStore(store);
}

export interface SetSummary {
  total: number;
  mastered: number;
  fast: number;
  slow: number;
  missed: number;
  fresh: number;
}

export function summarize(set: WoodpeckerSet, puzzles = set.puzzles): SetSummary {
  const rule = setRule(set);
  const s: SetSummary = { total: puzzles.length, mastered: 0, fast: 0, slow: 0, missed: 0, fresh: 0 };
  for (const p of puzzles) {
    const st = puzzleStatus(p, rule);
    if (st === "mastered") s.mastered++;
    else if (st === "fast") s.fast++;
    else if (st === "slow") s.slow++;
    else if (st === "missed") s.missed++;
    else s.fresh++;
  }
  return s;
}

// ── Blocks ──────────────────────────────────────────────────────────────────

export function blockCount(set: WoodpeckerSet): number {
  return Math.max(1, Math.ceil(set.puzzles.length / BLOCK_SIZE));
}

export function unlockedBlocks(set: WoodpeckerSet): number {
  return Math.min(blockCount(set), Math.max(1, set.unlockedBlocks ?? 1));
}

export function blockOf(index: number): number {
  return Math.floor(index / BLOCK_SIZE);
}

export function blockPuzzles(set: WoodpeckerSet, block: number): WoodpeckerPuzzle[] {
  return set.puzzles.slice(block * BLOCK_SIZE, (block + 1) * BLOCK_SIZE);
}

/** Open the next block for as long as every puzzle in the newest open one was tried. */
function unlockFinishedBlocks(set: WoodpeckerSet): boolean {
  const before = unlockedBlocks(set);
  let open = before;
  while (open < blockCount(set) && blockPuzzles(set, open - 1).every((p) => p.attempts > 0)) open++;
  set.unlockedBlocks = open;
  return open !== before;
}

// ── Reviews ─────────────────────────────────────────────────────────────────

export function isDue(p: WoodpeckerPuzzle, now = Date.now()): boolean {
  return p.dueAt != null && dayOf(p.dueAt) <= dayStart(0, now);
}

/** Passed every review: this one is learned. */
export function isLearned(p: WoodpeckerPuzzle): boolean {
  return (p.reviewStage ?? 0) >= REVIEW_DAYS.length;
}

/** Slow, deliberate puzzles are not mixed into a speed session. */
function sameSession(a: SetKind, b: SetKind): boolean {
  return (a === "calculation") === (b === "calculation");
}

export interface PuzzleRef {
  setId: string;
  index: number;
}

function scramble(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Reviews due now, oldest first. Within a day the order is scrambled (but
 * stable), so a puzzle is recognised from the board and not from its place in
 * a familiar sequence.
 */
export function dueReviews(store: WoodpeckerStore, kind: SetKind): PuzzleRef[] {
  const now = Date.now();
  const due: Array<PuzzleRef & { at: number; mix: number }> = [];
  for (const set of store.sets) {
    if (!sameSession(set.kind, kind)) continue;
    set.puzzles.forEach((p, index) => {
      if (isDue(p, now)) due.push({ setId: set.id, index, at: p.dueAt ?? 0, mix: scramble(`${p.id}${p.dueAt}`) });
    });
  }
  return due.sort((a, b) => a.at - b.at || a.mix - b.mix).map(({ setId, index }) => ({ setId, index }));
}

export interface MissedPuzzle extends PuzzleRef {
  /** 0 when it was only ever too slow. */
  misses: number;
  /** When it can be tried again. */
  dueAt: number;
}

/** Everything missed or too slow for this kind of session: soonest first, then the most missed. */
export function missedPuzzles(store: WoodpeckerStore, kind: SetKind): MissedPuzzle[] {
  return store.sets
    .filter((set) => sameSession(set.kind, kind))
    .flatMap((set) => set.puzzles.flatMap((p, index) => (inMissed(p, setRule(set)) ? [{ setId: set.id, index, misses: missCount(p), dueAt: p.dueAt ?? 0 }] : [])))
    .sort((a, b) => a.dueAt - b.dueAt || b.misses - a.misses);
}

/** Missed once, and solved after the wait since. */
export function gotBackCount(store: WoodpeckerStore, kind: SetKind): number {
  return store.sets
    .filter((set) => sameSession(set.kind, kind))
    .reduce((n, set) => n + set.puzzles.filter((p) => missCount(p) > 0 && !inMissed(p, setRule(set))).length, 0);
}

/** Reviews falling on each of the next `days` days; overdue ones count today. */
export function reviewForecast(store: WoodpeckerStore, days: number): number[] {
  const out = new Array<number>(days).fill(0);
  for (const set of store.sets) {
    for (const p of set.puzzles) {
      const day = p.dueAt == null ? days : daysUntil(p.dueAt);
      if (day < days) out[day]++;
    }
  }
  return out;
}

export function learnedCount(store: WoodpeckerStore): number {
  return store.sets.reduce((n, s) => n + s.puzzles.filter(isLearned).length, 0);
}

// ── Sequencing ──────────────────────────────────────────────────────────────

/** How many puzzles in the open blocks were never tried. */
export function untriedLeft(set: WoodpeckerSet): number {
  return set.puzzles.slice(0, unlockedBlocks(set) * BLOCK_SIZE).filter((p) => p.attempts === 0).length;
}

/**
 * Next puzzle that was never tried, at or after `from` within the open blocks,
 * wrapping round for the ones that were skipped. -1 when all of them were tried.
 */
export function nextIndex(set: WoodpeckerSet, from = set.cursor): number {
  const n = Math.min(set.puzzles.length, unlockedBlocks(set) * BLOCK_SIZE);
  for (let step = 0; step < n; step++) {
    const i = (from + step) % n;
    if (set.puzzles[i].attempts === 0) return i;
  }
  return -1;
}

export type NextUp = (PuzzleRef & { mode: "review" | "practice" }) | null;

/** The next puzzle that was missed or too slow, and whose wait is over. */
export function nextMissed(store: WoodpeckerStore, kind: SetKind): NextUp {
  const ready = dueReviews(store, kind).find((r) => {
    const set = store.sets.find((s) => s.id === r.setId);
    return set !== undefined && inMissed(set.puzzles[r.index], setRule(set));
  });
  return ready ? { ...ready, mode: "review" } : null;
}

/** The next puzzle of this set that was never tried. */
export function nextNew(set: WoodpeckerSet): NextUp {
  const index = nextIndex(set);
  return index >= 0 ? { setId: set.id, index, mode: "practice" } : null;
}

/** What to train next: what is due, then new puzzles. */
export function nextUp(store: WoodpeckerStore, set: WoodpeckerSet): NextUp {
  const review = dueReviews(store, set.kind)[0];
  return review ? { ...review, mode: "review" } : nextNew(set);
}

export function activeSet(store: WoodpeckerStore, kind: SetKind): WoodpeckerSet | null {
  const live = store.sets.filter((s) => s.kind === kind && !s.completedAt);
  return live.length ? live[live.length - 1] : null;
}

export function setsOfKind(store: WoodpeckerStore, kind: SetKind): WoodpeckerSet[] {
  return store.sets.filter((s) => s.kind === kind).sort((a, b) => a.setNumber - b.setNumber);
}

// ── Recording ───────────────────────────────────────────────────────────────

export interface AttemptInput {
  setId: string;
  index: number;
  correct: boolean;
  usedHint: boolean;
  isRetry: boolean;
  solveTimeMs: number;
}

export interface AttemptOutcome {
  status: PuzzleStatus;
  previousStatus: PuzzleStatus;
  newlyMastered: boolean;
  setComplete: boolean;
  firstAttempt: boolean;
  /** This attempt was a scheduled review. */
  wasReview: boolean;
  /** Days until the next review, or null when none is scheduled. */
  nextReviewDays: number | null;
  /** How often this puzzle has been missed, this attempt included. */
  misses: number;
  /** It is on the list "Missed or too slow" now. */
  inMissed: boolean;
  /** This attempt took it off that list. */
  gotBack: boolean;
  /** Tried before its wait was over: practice, which starts the wait over. */
  early: boolean;
  /** 1-based number of the block this attempt opened, if any. */
  unlockedBlock: number | null;
  /** False when the browser could not save the result. */
  saved: boolean;
}

/**
 * `correct` means solved without help. A solve with a hint is passed as
 * correct: false, usedHint: true and is treated like a miss.
 */
export function recordAttempt(store: WoodpeckerStore, a: AttemptInput): AttemptOutcome | null {
  const set = store.sets.find((s) => s.id === a.setId);
  if (!set) return null;
  const p = set.puzzles[a.index];
  if (!p) return null;

  const rule = setRule(set);
  const previousStatus = puzzleStatus(p, rule);
  const wasMastered = previousStatus === "mastered";
  const firstAttempt = p.attempts === 0;
  const wasReview = isDue(p);
  const clean = a.correct && !a.usedHint;
  const wasNext = !wasReview && a.index === nextIndex(set);
  const wasInMissed = inMissed(p, rule);
  const early = wasInMissed && p.dueAt != null && !wasReview;

  const wait = () => {
    p.reviewStage = MISSED_STAGE;
    p.dueAt = dayStart(MISSED_WAIT_DAYS);
  };

  if (a.isRetry || early) {
    // Too soon after it went wrong: useful practice, but proves nothing.
    p.lastAttemptAt = laterThan(p.lastAttemptAt);
    if (wasInMissed) p.dueAt = dayStart(MISSED_WAIT_DAYS);
  } else {
    p.attempts += 1;
    p.lastAttemptAt = laterThan(p.lastAttemptAt);
    if (firstAttempt) {
      p.firstTry = clean;
      p.firstTryAt = p.lastAttemptAt;
    }

    if (!clean) {
      p.bestTimeMs = null;
      wait();
    } else {
      p.solves += 1;
      const day = todayKey();
      store.solvedByDay[day] = (store.solvedByDay[day] ?? 0) + 1;
      const inTime = rule === "anySolve" || a.solveTimeMs < MASTERY_MS;
      if (!inTime && (wasReview || !wasMastered)) {
        // Found it, but not quickly. Speeding up right away would be from memory.
        p.bestTimeMs = missCount(p) > 0 ? null : a.solveTimeMs;
        wait();
      } else {
        p.bestTimeMs = Math.min(p.bestTimeMs ?? Infinity, a.solveTimeMs);
        if (wasReview || !wasMastered) {
          p.reviewStage = wasReview && (wasMastered || wasInMissed) ? (p.reviewStage ?? 0) + 1 : 0;
          p.dueAt = isLearned(p) ? null : dayStart(REVIEW_DAYS[p.reviewStage]);
        }
      }
    }
  }

  // Jumping to a square to practise it must not lose your place in the block.
  if (wasNext) set.cursor = (a.index + 1) % set.puzzles.length;

  const openBefore = unlockedBlocks(set);
  unlockFinishedBlocks(set);
  const openAfter = unlockedBlocks(set);

  const status = puzzleStatus(p, rule);
  if (status === "mastered") p.masteredAt ??= p.lastAttemptAt;
  const setComplete = allDone(set);
  if (setComplete && !set.completedAt) set.completedAt = Date.now();

  return {
    status,
    previousStatus,
    newlyMastered: status === "mastered" && !wasMastered,
    setComplete,
    firstAttempt,
    wasReview,
    nextReviewDays: p.dueAt == null ? null : daysUntil(p.dueAt),
    misses: missCount(p),
    inMissed: inMissed(p, rule),
    gotBack: wasInMissed && !inMissed(p, rule),
    early,
    unlockedBlock: openAfter > openBefore ? openAfter : null,
    saved: saveStore(store),
  };
}

/** Looking at a missed or slow puzzle again starts its wait over. The date only ever moves back. */
export function markStudied(store: WoodpeckerStore, refs: PuzzleRef[]): void {
  for (const { setId, index } of refs) {
    const set = store.sets.find((s) => s.id === setId);
    const p = set?.puzzles[index];
    if (set && p && inMissed(p, setRule(set))) p.dueAt = Math.max(p.dueAt ?? 0, dayStart(MISSED_WAIT_DAYS));
  }
  saveStore(store);
}

/** Move the sequential cursor past `index` without recording an attempt. */
export function skipPuzzle(store: WoodpeckerStore, setId: string, index: number): void {
  const set = store.sets.find((s) => s.id === setId);
  if (!set || set.puzzles.length === 0) return;
  const p = set.puzzles[index];
  // A skipped review waits until tomorrow, or it would be served straight back.
  if (p && isDue(p)) p.dueAt = dayStart(1);
  else set.cursor = (index + 1) % set.puzzles.length;
  saveStore(store);
}

// ── Generation ──────────────────────────────────────────────────────────────

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Lichess convention: fen is BEFORE the opponent's setup move (moves[0]).
export function applyFirstMove(fen: string, moves: string[]): { fen: string; solution: string[] } | null {
  if (!moves || moves.length < 2) return null;
  try {
    const chess = new Chess(fen);
    const opp = moves[0];
    chess.move({ from: opp.slice(0, 2), to: opp.slice(2, 4), promotion: opp[4] || undefined });
    const solution = moves.slice(1);
    // Solutions must end on the player's move (odd length)
    if (solution.length % 2 === 0) solution.pop();
    if (solution.length === 0) return null;
    return { fen: chess.fen(), solution };
  } catch {
    return null;
  }
}

function usedIdsAcrossAllSets(store: WoodpeckerStore): Set<string> {
  const ids = drilledIds(); // the first try in a set has to be a real first try
  for (const s of store.sets) for (const p of s.puzzles) ids.add(p.id);
  return ids;
}

function weaknessThemes(): string[] {
  // Labels from the engine motif classifier → cache theme keys
  const map: Record<string, string> = {
    "Fork": "fork", "Pin": "pin", "Skewer": "skewer",
    "Discovered Attacks": "discoveredAttack", "Discovered Checks": "discoveredCheck",
    "Back Rank Mates": "backRankMate", "Smothered Mates": "smotheredMate",
    "Checkmates": "backRankMate", "Winning Captures": "fork", "Checks": "fork",
  };
  const username = getUsername();
  const analysis = username ? loadAnalysis(username) : null;
  return Array.from(new Set((analysis?.weaknesses ?? []).map((w) => map[w.pattern]).filter(Boolean)));
}

function makePuzzle(
  id: string, fen: string, solution: string[], rating: number, theme: string, source: WoodpeckerPuzzle["source"]
): WoodpeckerPuzzle {
  return { id, fen, solution, rating, theme, source, attempts: 0, solves: 0, bestTimeMs: null, lastAttemptAt: 0 };
}

interface CachedPuzzle { id: string; fen: string; moves: string[]; rating: number; themes: string[] }

async function loadCache(): Promise<Record<string, CachedPuzzle[]>> {
  const { cachedPuzzlesByTheme } = await import("@/data/lichess-puzzles");
  return cachedPuzzlesByTheme as Record<string, CachedPuzzle[]>;
}

/**
 * Pull `count` puzzles from the cache inside [floor, ceiling], weighting the
 * user's weak themes, never repeating an id in `used`. Widens the band if the
 * pool runs short. Returns them sorted ascending by rating.
 */
function pickFromCache(
  cache: Record<string, CachedPuzzle[]>,
  count: number,
  floor: number,
  ceiling: number,
  used: Set<string>,
  opts: { weakThemes: string[]; weakShare: number; minMoves: number; maxMoves?: number }
): WoodpeckerPuzzle[] {
  const out: WoodpeckerPuzzle[] = [];
  const seen = new Set<string>(used);
  const themes = Object.keys(cache);

  const eligible = (theme: string, lo: number, hi: number, minMoves: number) =>
    (cache[theme] ?? []).filter(
      (p) => p.rating >= lo && p.rating <= hi && !seen.has(p.id) && p.moves.length >= minMoves && p.moves.length <= (opts.maxMoves ?? Infinity)
    );

  const take = (fromThemes: string[], n: number, lo: number, hi: number, minMoves: number) => {
    if (n <= 0 || fromThemes.length === 0) return;
    // Round-robin across themes so no single theme dominates
    const pools = fromThemes.map((t) => shuffle(eligible(t, lo, hi, minMoves)));
    let added = 0;
    let idle = 0;
    while (added < n && idle < pools.length) {
      let progressed = false;
      for (const pool of pools) {
        if (added >= n) break;
        const raw = pool.pop();
        if (!raw) continue;
        if (seen.has(raw.id)) continue;
        const applied = applyFirstMove(raw.fen, raw.moves);
        if (!applied) continue;
        seen.add(raw.id);
        const theme = raw.themes.find((t) => themes.includes(t)) ?? fromThemes[0];
        out.push(makePuzzle(raw.id, applied.fen, applied.solution, raw.rating, theme, "lichess"));
        added++;
        progressed = true;
      }
      idle = progressed ? 0 : idle + 1;
    }
  };

  const weak = opts.weakThemes.filter((t) => themes.includes(t));
  const spread = themes.filter((t) => !weak.includes(t));

  // Pass 1: strict band, strict length
  const weakTarget = weak.length ? Math.round(count * opts.weakShare) : 0;
  take(weak, weakTarget, floor, ceiling, opts.minMoves);
  take(spread.length ? spread : themes, count - out.length, floor, ceiling, opts.minMoves);

  // Pass 2: widen band ±100 if short
  if (out.length < count) take(themes, count - out.length, floor - 100, ceiling + 100, opts.minMoves);
  // Pass 3: relax move-length requirement
  if (out.length < count && opts.minMoves > 2) take(themes, count - out.length, floor - 100, ceiling + 100, 2);
  // Pass 4: anything not yet used, widest band
  if (out.length < count) take(themes, count - out.length, floor - 300, ceiling + 300, 2);

  return out.sort((a, b) => a.rating - b.rating);
}

/** In a calculation set, every extra move to see counts like this many rating points. */
const EXTRA_MOVE = 60;
/** One puzzle in this many has a line of seven moves or more. If all were equally long, the player would know when to stop. */
const LONG_EVERY = 4;
/** Before the first long one, for an easy way into the set. */
const SHORT_FIRST = 5;

/** The puzzles of a calculation set, or of the untried part of one: easier to harder, with long lines at irregular places in between. */
function pickLines(cache: Record<string, CachedPuzzle[]>, count: number, floor: number, ceiling: number, used: Set<string>): WoodpeckerPuzzle[] {
  const any = { weakThemes: [], weakShare: 0 };
  // The opponent's move that starts a puzzle is counted here, so 6 is a line of five.
  // Where there are too few long ones, the search falls back on any puzzle. Those are left out again.
  const picked = pickFromCache(cache, Math.round(count / LONG_EVERY), floor, ceiling, used, { ...any, minMoves: 8 }).filter((p) => p.solution.length > 5);
  picked.push(...pickFromCache(cache, count - picked.length, floor, ceiling, new Set([...used, ...picked.map((p) => p.id)]), { ...any, minMoves: 6, maxMoves: 7 }));
  const effort = (p: WoodpeckerPuzzle) => p.rating + EXTRA_MOVE * p.solution.length;
  picked.sort((a, b) => effort(a) - effort(b));

  const long = picked.filter((p) => p.solution.length > 5);
  const short = picked.filter((p) => p.solution.length <= 5);
  const start = short.splice(0, SHORT_FIRST);
  const rest = short.length + long.length;
  // Every stretch gets one long line, somewhere in it.
  const stretch = rest / long.length;
  const slots = new Set(long.map((_, i) => {
    const [from, to] = [Math.floor(i * stretch), Math.floor((i + 1) * stretch)];
    return from + Math.floor(Math.random() * (to - from));
  }));
  return [...start, ...Array.from({ length: rest }, (_, i) => (slots.has(i) ? long : short).shift()!)];
}

/** Same position = same puzzle, whichever analysis run found it. */
function positionKey(fen: string): string {
  return fen.split(" ").slice(0, 4).join(" ");
}

/** Chances the player missed in their own games, most recent first. */
function ownGamePuzzles(store: WoodpeckerStore, max: number): WoodpeckerPuzzle[] {
  const username = getUsername();
  const analysis = username ? loadAnalysis(username) : null;
  const seen = new Set(store.sets.flatMap((s) => s.puzzles.map((p) => positionKey(p.fen))));
  const out: WoodpeckerPuzzle[] = [];
  for (const m of analysis?.missedTactics ?? []) {
    if (out.length >= max) break;
    const key = positionKey(m.fen);
    if (!m.bestLine?.length || m.bestLine.length % 2 === 0 || seen.has(key)) continue;
    seen.add(key);
    const p = makePuzzle(
      `own_${scramble(key).toString(36)}`, m.fen, m.bestLine, m.rating ?? 1500, m.pattern.toLowerCase(), "own-game"
    );
    p.meta = {
      youPlayed: m.playedSan, best: m.bestSan, gameUrl: m.gameUrl, timeClass: m.timeClass, moveNo: m.moveNumber,
    };
    out.push(p);
  }
  return out;
}

/** Spread `extra` evenly through `base`, so every block gets its share. */
function spreadThrough<T>(base: T[], extra: T[]): T[] {
  const total = base.length + extra.length;
  const slots = new Set(extra.map((_, i) => Math.floor(((i + 0.5) * total) / extra.length)));
  const rest = [...base];
  const added = [...extra];
  return Array.from({ length: total }, (_, i) => (slots.has(i) ? added.shift() : rest.shift()) as T);
}

/** Below this many rated puzzles, the app's own rating is still mostly its starting guess. */
const RATED_ENOUGH = 30;
/** The first set starts this far below the player's level and ends this far above it. */
const RAMP_BELOW = 250;
const RAMP_ABOVE = 150;

const roundTo50 = (n: number) => Math.round(n / 50) * 50;

/** The puzzle rating to train at: a little above the game ratings, or higher once the puzzles say so. */
export function playerLevel(): number {
  const { tacticsRating, totalPuzzlesRated } = getTacticsRatingData();
  const games = levelFromGames(getRatings())?.level;
  if (!games) return tacticsRating || 1200;
  return totalPuzzlesRated >= RATED_ENOUGH ? Math.max(tacticsRating, games) : games;
}

function anchorRating(store: WoodpeckerStore, kind: SetKind): number {
  const last = setsOfKind(store, kind).at(-1);
  if (!last) return playerLevel();
  // Each set is 100 to 200 above the last: always a step up, never a leap.
  return Math.min(Math.max(getTacticsRatingData().tacticsRating || 0, last.targetRating + 100), last.targetRating + 200);
}

/** A calculation set starts this far above the level, and ends this far above it. */
const CALC_FROM = 150;
const CALC_TO = 450;

/** The ratings a set spans. The first speed set climbs from easy to hard; later ones go on from there. */
function bandFor(kind: SetKind, level: number, first: boolean): { floor: number; ceiling: number } {
  // Harder than speed puzzles. Not by more: seeing a whole line in the head is much harder than playing it move by move.
  if (kind === "calculation") return { floor: level + CALC_FROM, ceiling: level + CALC_TO };
  return first
    ? { floor: Math.max(LOWEST_FLOOR, roundTo50(level - RAMP_BELOW)), ceiling: roundTo50(level + RAMP_ABOVE) }
    : { floor: level, ceiling: level + 200 };
}

export async function generateSet(store: WoodpeckerStore, kind: SetKind): Promise<WoodpeckerSet> {
  const cache = await loadCache();
  const used = usedIdsAcrossAllSets(store);
  const setNumber = setsOfKind(store, kind).length + 1;
  const target = Math.round(anchorRating(store, kind));

  const { floor, ceiling } = bandFor(kind, target, setNumber === 1);

  let puzzles: WoodpeckerPuzzle[];
  if (kind === "speed") {
    const own = ownGamePuzzles(store, OWN_GAME_PUZZLES_PER_SET);
    const fromCache = pickFromCache(cache, SPEED_SET_SIZE - own.length, floor, ceiling, used, {
      weakThemes: weaknessThemes(),
      weakShare: 0.5,
      minMoves: 2,
    });
    // Easier to harder, with the player's own games mixed into every block.
    puzzles = spreadThrough(fromCache, own);
  } else {
    puzzles = pickLines(cache, CALC_SET_SIZE, floor, ceiling, used);
  }

  const set: WoodpeckerSet = {
    id: `${kind}_${setNumber}_${Date.now().toString(36)}`,
    kind,
    setNumber,
    targetRating: target,
    ratingFloor: floor,
    ratingCeiling: ceiling,
    puzzles,
    cursor: 0,
    createdAt: Date.now(),
    completedAt: null,
    masteryRule: kind === "calculation" ? "anySolve" : "under10s",
    unlockedBlocks: 1,
  };
  // Loading the puzzles took a moment. If another tab built this set
  // meanwhile, use that one and don't overwrite it.
  syncFromSaved(store);
  const existing = store.sets.find((s) => s.kind === kind && s.setNumber === setNumber);
  if (existing) return existing;
  store.sets.push(set);
  saveStore(store);
  return set;
}

/**
 * Swap newly found missed chances into untried slots of a live set, so each
 * weekly check of the games feeds the training. Returns how many were added.
 */
export function addOwnGamePuzzles(store: WoodpeckerStore, setId: string): number {
  const set = store.sets.find((s) => s.id === setId);
  if (!set || set.kind !== "speed" || set.completedAt) return 0;
  const have = set.puzzles.filter((p) => p.source === "own-game").length;
  const own = ownGamePuzzles(store, OWN_GAME_PUZZLES_PER_SET - have);
  const free = set.puzzles.flatMap((p, i) => (p.attempts === 0 && p.source === "lichess" ? [i] : []));
  const count = Math.min(own.length, free.length);
  for (let i = 0; i < count; i++) {
    set.puzzles[free[Math.floor(((i + 0.5) * free.length) / count)]] = own[i];
  }
  if (count > 0) {
    set.layoutAt = laterThan(set.layoutAt);
    delete set.covered;
    saveStore(store);
  }
  return count;
}

// ── Difficulty ──────────────────────────────────────────────────────────────

const LOWEST_FLOOR = 600;
const HIGHEST_FLOOR = 2400;

const untriedSlots = (set: WoodpeckerSet): number[] =>
  set.puzzles.flatMap((p, i) => (p.attempts === 0 && p.source === "lichess" ? [i] : []));

/**
 * Replace the puzzles nobody has tried yet, easiest first. Anything already
 * attempted stays, so no progress is lost. Returns how many were replaced.
 */
async function swapUntried(
  store: WoodpeckerStore, setId: string, bandOf: (set: WoodpeckerSet) => { floor: number; ceiling: number; target: number } | null
): Promise<number> {
  const cache = await loadCache();
  syncFromSaved(store);
  const set = store.sets.find((s) => s.id === setId);
  const band = set ? bandOf(set) : null;
  if (!set || !band) return 0;
  const slots = untriedSlots(set);
  if (slots.length === 0) return 0;

  const used = usedIdsAcrossAllSets(store);
  const fresh = set.kind === "calculation"
    ? pickLines(cache, slots.length, band.floor, band.ceiling, used)
    : pickFromCache(cache, slots.length, band.floor, band.ceiling, used, { weakThemes: weaknessThemes(), weakShare: 0.5, minMoves: 2 });
  fresh.forEach((p, i) => { set.puzzles[slots[i]] = p; });
  set.ratingFloor = band.floor;
  set.ratingCeiling = band.ceiling;
  set.targetRating = band.target;
  set.tunedAt = set.layoutAt = laterThan(Math.max(set.tunedAt ?? 0, set.layoutAt ?? 0));
  delete set.covered;
  saveStore(store);
  return fresh.length;
}

/** Make the untouched part of a set easier or harder. */
export function shiftDifficulty(store: WoodpeckerStore, setId: string, delta: number): Promise<number> {
  return swapUntried(store, setId, (set) => {
    // The limits stop a change; they never push a set the opposite way.
    const floor = delta > 0
      ? Math.max(set.ratingFloor, Math.min(HIGHEST_FLOOR, set.ratingFloor + delta))
      : Math.min(set.ratingFloor, Math.max(LOWEST_FLOOR, set.ratingFloor + delta));
    const moved = floor - set.ratingFloor;
    return moved === 0 ? null : { floor, ceiling: set.ratingCeiling + moved, target: set.targetRating + moved };
  });
}

/** Catching up from further below the player's level than this would waste a block. */
const CATCH_UP_BELOW = 400;

export interface LevelOffer extends GameLevel {
  floor: number;
  ceiling: number;
  untried: number;
}

/**
 * When a speed set ends below the player's rating: the climb that gets its
 * untried part to the player's level. It goes on from where the set ends now, so
 * the blocks still get harder step by step. Null once the player has chosen a
 * difficulty, unless that turns out too easy as well.
 */
export function levelOffer(set: WoodpeckerSet): LevelOffer | null {
  const games = levelFromGames(getRatings());
  if (!games || set.kind !== "speed" || set.completedAt || set.ratingCeiling >= games.rating) return null;
  // Turned down: see keepDifficulty(). After "Harder" or "Easier" the puzzles were swapped at that moment.
  if (set.tunedAt && set.layoutAt !== undefined && set.layoutAt < set.tunedAt) return null;
  if (set.tunedAt && difficultyAdvice(set) !== "harder") return null;
  const goal = bandFor("speed", games.level, true);
  const untried = untriedSlots(set).length;
  if (untried === 0 || goal.ceiling <= set.ratingCeiling) return null;
  const floor = Math.min(goal.floor, Math.max(set.ratingCeiling, roundTo50(games.level - CATCH_UP_BELOW)));
  return { ...games, floor, ceiling: goal.ceiling, untried };
}

/** With more of a calculation set tried than this, it is the player's own, however hard. */
const HARDLY_STARTED = 10;
/** Closer to where a new set would start than this, a swap changes too little. */
const FAR_ABOVE = 150;

/**
 * For a calculation set from when they were built much harder, because the
 * pieces moved while solving: the ratings its untried part would get now. Asked
 * once, and only while the set is hardly started. Sets built since then are a
 * step up from the last one on purpose.
 */
export function gentlerOffer(set: WoodpeckerSet): Pick<LevelOffer, "level" | "floor" | "ceiling" | "untried"> | null {
  if (set.kind !== "calculation" || set.completedAt || set.tunedAt || set.ratingFloor - set.targetRating <= CALC_FROM) return null;
  const level = playerLevel();
  const goal = bandFor("calculation", level, true);
  const untried = untriedSlots(set).length;
  if (untried === 0 || set.puzzles.filter((p) => p.attempts > 0).length > HARDLY_STARTED || set.ratingFloor - goal.floor < FAR_ABOVE) return null;
  return { level, ...goal, untried };
}

/** Take the offer. Returns how many puzzles were replaced. */
export function matchLevel(store: WoodpeckerStore, setId: string): Promise<number> {
  return swapUntried(store, setId, (set) => {
    const offer = levelOffer(set) ?? gentlerOffer(set);
    return offer && { floor: offer.floor, ceiling: offer.ceiling, target: offer.level };
  });
}

/** Turn the offer down: this set stays as it is. */
export function keepDifficulty(store: WoodpeckerStore, setId: string): void {
  const set = store.sets.find((s) => s.id === setId);
  if (!set) return;
  set.tunedAt = laterThan(Math.max(set.tunedAt ?? 0, set.layoutAt ?? 0));
  set.layoutAt ??= set.createdAt; // earlier than the choice, which is how levelOffer() knows it
  saveStore(store);
}

const TRIES_BEFORE_ADVICE = 15;

/** Suggest a change once there are enough first attempts to judge by. */
export function difficultyAdvice(set: WoodpeckerSet): "easier" | "harder" | null {
  if (!set.puzzles.some((p) => p.attempts === 0 && p.source === "lichess")) return null;
  const tries = set.puzzles.filter(
    (p) => p.source === "lichess" && (p.firstTryAt ?? 0) > (set.tunedAt ?? 0)
  );
  if (tries.length < TRIES_BEFORE_ADVICE) return null;
  const recent = tries.sort((a, b) => (b.firstTryAt ?? 0) - (a.firstTryAt ?? 0)).slice(0, 30);
  const rate = recent.filter((p) => p.firstTry).length / recent.length;
  if (rate < 0.45) return "easier";
  if (rate > 0.92) return "harder";
  return null;
}

/**
 * First-run only: build the initial set of each kind. When a set is finished
 * we deliberately do NOT auto-roll — the user starts the next one from the
 * completion screen so the milestone is visible.
 */
export async function ensureActiveSets(store: WoodpeckerStore): Promise<WoodpeckerStore> {
  if (setsOfKind(store, "speed").length === 0) await generateSet(store, "speed");
  if (setsOfKind(store, "calculation").length === 0) await generateSet(store, "calculation");
  return store;
}

/** The set to show by default: the live one, else the most recent. */
export function defaultSet(store: WoodpeckerStore, kind: SetKind): WoodpeckerSet | null {
  const live = activeSet(store, kind);
  if (live) return live;
  const all = setsOfKind(store, kind);
  return all.length ? all[all.length - 1] : null;
}

// ── Importing puzzles built from the user's own games ───────────────────────
//
// Input format (produced by Eddy's analysis script): an array of
//   { PuzzleId, FEN, Moves, Rating, Themes, GameUrl, time_class,
//     you_played, best, drop, refutation, move_no }
// FEN is the position BEFORE the opponent's move; Moves[0] is that move and
// Moves[1] is the move the user should have found — same convention as the
// Lichess cache, so applyFirstMove normalizes it.

const MAX_IMPORT_PLIES = 5;

interface RawOwnPuzzle {
  PuzzleId?: string;
  FEN?: string;
  Moves?: string;
  Rating?: number;
  Themes?: string;
  GameUrl?: string;
  time_class?: string;
  you_played?: string;
  best?: string;
  drop?: number;
  refutation?: string;
  move_no?: number;
}

// Most specific tactical motif first; falls back to the blunder tag, then phase.
const THEME_PRIORITY = [
  "mateIn1", "mateIn2", "mate", "smotheredMate", "backRankMate",
  "fork", "pin", "skewer", "discoveredAttack", "discoveredCheck", "doubleCheck",
  "hangingPiece", "deflection", "interference", "overloading", "trappedPiece",
  "defensiveMove", "check",
  "missedWin", "ownBlunder",
  "endgame", "middlegame", "opening",
];

function pickTheme(themes: string): string {
  const tags = (themes || "").split(/\s+/).filter(Boolean);
  for (const want of THEME_PRIORITY) if (tags.includes(want)) return want;
  return tags[0] ?? "own game";
}

export interface ImportResult {
  set: WoodpeckerSet | null;
  imported: number;
  skipped: number;
  errors: string[];
}

export function importOwnPuzzles(
  store: WoodpeckerStore,
  raw: unknown,
  opts: { label?: string; masteryRule?: MasteryRule } = {}
): ImportResult {
  const list: RawOwnPuzzle[] = Array.isArray(raw)
    ? (raw as RawOwnPuzzle[])
    : Array.isArray((raw as { puzzles?: unknown })?.puzzles)
    ? ((raw as { puzzles: RawOwnPuzzle[] }).puzzles)
    : [];

  if (list.length === 0) {
    return { set: null, imported: 0, skipped: 0, errors: ["No puzzles found — expected a JSON array."] };
  }

  const puzzles: WoodpeckerPuzzle[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  let skipped = 0;

  for (const r of list) {
    const id = r?.PuzzleId;
    const fen = r?.FEN;
    const movesStr = r?.Moves;
    if (!id || !fen || !movesStr) { skipped++; continue; }
    if (seen.has(id)) { skipped++; continue; }

    const moves = movesStr.trim().split(/\s+/).filter(Boolean);
    const applied = applyFirstMove(fen, moves);
    if (!applied) {
      skipped++;
      errors.push(`${id}: could not apply the opponent's move`);
      continue;
    }

    // Verify the whole line is legal, and trim to a playable length.
    let solution = applied.solution.slice(0, MAX_IMPORT_PLIES);
    if (solution.length % 2 === 0) solution = solution.slice(0, -1);
    if (solution.length === 0) { skipped++; continue; }
    try {
      const c = new Chess(applied.fen);
      for (const uci of solution) {
        const mv = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
        if (!mv) throw new Error("illegal");
      }
    } catch {
      skipped++;
      errors.push(`${id}: solution line is not legal from the position`);
      continue;
    }

    seen.add(id);
    const p = makePuzzle(
      id, applied.fen, solution,
      typeof r.Rating === "number" ? r.Rating : 1500,
      pickTheme(r.Themes ?? ""),
      "own-game"
    );
    p.meta = {
      youPlayed: r.you_played,
      best: r.best,
      drop: typeof r.drop === "number" ? r.drop : undefined,
      gameUrl: r.GameUrl,
      refutation: r.refutation,
      timeClass: r.time_class,
      moveNo: r.move_no,
    };
    puzzles.push(p);
  }

  if (puzzles.length === 0) {
    return { set: null, imported: 0, skipped, errors: errors.length ? errors : ["Nothing importable in that file."] };
  }

  // Gentle ramp, biggest blunders first within a rating tier.
  puzzles.sort((a, b) => a.rating - b.rating || (b.meta?.drop ?? 0) - (a.meta?.drop ?? 0));

  const setNumber = setsOfKind(store, "own").length + 1;
  const ratings = puzzles.map((p) => p.rating);
  const set: WoodpeckerSet = {
    id: `own_${setNumber}_${Date.now().toString(36)}`,
    kind: "own",
    setNumber,
    label: opts.label?.trim() || `My Games ${setNumber}`,
    targetRating: Math.round(ratings.reduce((a, b) => a + b, 0) / ratings.length),
    ratingFloor: Math.min(...ratings),
    ratingCeiling: Math.max(...ratings),
    puzzles,
    cursor: 0,
    createdAt: Date.now(),
    completedAt: null,
    masteryRule: opts.masteryRule ?? "under10s",
    unlockedBlocks: 1,
  };
  store.sets.push(set);
  saveStore(store);
  return { set, imported: puzzles.length, skipped, errors };
}

export function deleteSet(store: WoodpeckerStore, setId: string): void {
  const i = store.sets.findIndex((s) => s.id === setId);
  if (i < 0) return;
  store.sets.splice(i, 1);
  store.deletedSets = { ...store.deletedSets, [setId]: Date.now() };
  saveStore(store);
}
