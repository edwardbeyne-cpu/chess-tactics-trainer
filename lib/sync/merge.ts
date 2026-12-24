/**
 * Combine the training data of two devices.
 *
 * The unit that wins or loses is one puzzle: whoever tried it last is right
 * about it. The result is the same whichever side comes first, in whatever
 * order several devices are combined, and combining twice changes nothing.
 * That is what lets devices sync in any order, or after days offline, without
 * losing progress or passing changes back and forth for ever.
 *
 * To keep it that way, every rule below picks the larger of two values under
 * one fixed order, and nothing depends on "ours" or "theirs".
 */

import type { StoredGameAnalysis } from "@/lib/game-analysis";
import type { TacticsRatingData } from "@/lib/storage";
import type { CoveredPuzzle, WoodpeckerPuzzle, WoodpeckerSet } from "@/lib/woodpecker";
import type { Epoch, LogName, Logs, SettingKey, Stamped, SyncDoc } from "./schema";

export const NO_EPOCH: Epoch = { at: 0, id: "" };
const RATING_HISTORY_DAYS = 365;

export function emptyDoc(): SyncDoc {
  return { epoch: NO_EPOCH, sets: [], deletedSets: {}, solved: {}, level: null, settings: {}, analysis: null, drills: [], moments: [] };
}

// ── Orders ──────────────────────────────────────────────────────────────────

const byText = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);

/** The same text for the same data, whatever order its fields were written in. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => byText(a, b)))
      : v
  );
}

/** First difference in a list of numbers, highest value wins; then the content decides. */
function larger<T>(a: T, b: T, key: (x: T) => number[]): T {
  const ka = key(a);
  const kb = key(b);
  for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] > kb[i] ? a : b;
  return byText(canonical(a), canonical(b)) >= 0 ? a : b;
}

const compareEpoch = (a: Epoch, b: Epoch): number => a.at - b.at || byText(a.id, b.id);

// ── Puzzles ─────────────────────────────────────────────────────────────────

export function wasTried(p: WoodpeckerPuzzle): boolean {
  return p.attempts > 0 || p.lastAttemptAt > 0;
}

/**
 * Between equal attempts, a later review date is a review the player skipped.
 * Only the date of first mastering doesn't follow the last attempt: that is
 * the earliest one, whichever device knows it.
 */
function latest({ masteredAt: atA, ...a }: WoodpeckerPuzzle, { masteredAt: atB, ...b }: WoodpeckerPuzzle): WoodpeckerPuzzle {
  const masteredAt = Math.min(atA ?? Infinity, atB ?? Infinity);
  const last = larger(a, b, (p) => [p.lastAttemptAt, p.editedAt ?? 0, p.attempts, p.solves, p.dueAt ?? -1, p.reviewStage ?? -1]);
  return masteredAt < Infinity ? { ...last, masteredAt } : last;
}

/**
 * The puzzles as this set was last put together, before attempts from another
 * device were fitted in.
 */
function dealt(set: WoodpeckerSet): WoodpeckerPuzzle[] {
  if (!set.covered?.length) return set.puzzles;
  const under = new Map(set.covered.map((c) => [c.at, c.puzzle]));
  return set.puzzles.flatMap((p, i) => {
    const covered = under.get(i);
    return covered === undefined ? [p] : covered === null ? [] : [covered];
  });
}

/**
 * Lay out a set so that every puzzle in `keep` has a place. When two devices
 * swapped untried puzzles separately, one layout wins, and puzzles already
 * solved from the other take the first untried places in it. Only a set with
 * more tried puzzles than places grows, because an attempt is never dropped.
 *
 * What a puzzle covers is remembered: that is what makes the outcome the same
 * whether three devices meet at once or two at a time.
 */
function arrange(deal: WoodpeckerPuzzle[], keep: Map<string, WoodpeckerPuzzle>): Pick<WoodpeckerSet, "puzzles" | "covered"> {
  const puzzles = deal.map((p) => keep.get(p.id) ?? p);
  const inDeal = new Set(deal.map((p) => p.id));
  const extra = [...keep.values()].filter((p) => !inDeal.has(p.id)).sort((a, b) => a.rating - b.rating || byText(a.id, b.id));
  const covered: CoveredPuzzle[] = [];
  let at = 0;
  for (const p of extra) {
    while (at < deal.length && keep.has(deal[at].id)) at++;
    covered.push({ at, puzzle: deal[at] ?? null });
    puzzles[at] = p;
    at++;
  }
  return covered.length ? { puzzles, covered } : { puzzles };
}

function triedIn(...sets: WoodpeckerSet[]): Map<string, WoodpeckerPuzzle> {
  const tried = new Map<string, WoodpeckerPuzzle>();
  for (const set of sets) {
    for (const p of set.puzzles) {
      if (!wasTried(p)) continue;
      const seen = tried.get(p.id);
      tried.set(p.id, seen ? latest(seen, p) : p);
    }
  }
  return tried;
}

/** Put back a puzzle that was swapped out of the set while the player was solving it. */
export function putBack(set: WoodpeckerSet, puzzle: WoodpeckerPuzzle): void {
  const keep = triedIn(set).set(puzzle.id, puzzle);
  const next = arrange(dealt(set), keep);
  set.puzzles = next.puzzles;
  set.covered = next.covered;
}

// ── Sets ────────────────────────────────────────────────────────────────────

const lastTrained = (set: WoodpeckerSet): number => set.puzzles.reduce((t, p) => Math.max(t, p.lastAttemptAt), 0);

function mergeSets(a: WoodpeckerSet, b: WoodpeckerSet): WoodpeckerSet {
  // Nearly always the case for finished sets, and much faster than comparing puzzle by puzzle.
  if (JSON.stringify(a) === JSON.stringify(b)) return a;

  // Which puzzles are in the set, and in what order: the last change of
  // difficulty wins, then the last swap. The untried ones go with it.
  const dealA = dealt(a);
  const dealB = dealt(b);
  const cards = (s: WoodpeckerSet, deal: WoodpeckerPuzzle[]) =>
    JSON.stringify([s.targetRating, s.ratingFloor, s.ratingCeiling, deal.map((p) => p.id)]);
  const layout = (a.tunedAt ?? 0) - (b.tunedAt ?? 0) || (a.layoutAt ?? 0) - (b.layoutAt ?? 0) || byText(cards(a, dealA), cards(b, dealB));
  const deal = layout === 0 ? dealA.map((p, i) => latest(p, dealB[i])) : layout > 0 ? dealA : dealB;
  const dealer = layout >= 0 ? a : b;

  // "Complete" is judged by the rule in force, so the two go together.
  const rule = (a.ruleAt ?? 0) - (b.ruleAt ?? 0) || byText(a.masteryRule ?? "", b.masteryRule ?? "");
  const ruler = rule >= 0 ? a : b;
  const done = [a.completedAt, b.completedAt].filter((t): t is number => t !== null);
  const completedAt = rule !== 0 ? ruler.completedAt : done.length ? Math.min(...done) : null;

  const trainedA = lastTrained(a);
  const trainedB = lastTrained(b);
  const cursor = trainedA === trainedB ? Math.max(a.cursor, b.cursor) : trainedA > trainedB ? a.cursor : b.cursor;
  const label = byText(a.label ?? "", b.label ?? "") >= 0 ? a.label : b.label;
  const unlocked = Math.max(a.unlockedBlocks ?? 0, b.unlockedBlocks ?? 0);

  return {
    id: a.id,
    kind: byText(a.kind, b.kind) >= 0 ? a.kind : b.kind,
    setNumber: Math.max(a.setNumber, b.setNumber),
    createdAt: Math.min(a.createdAt, b.createdAt),
    targetRating: dealer.targetRating,
    ratingFloor: dealer.ratingFloor,
    ratingCeiling: dealer.ratingCeiling,
    cursor,
    completedAt,
    ...arrange(deal, triedIn(a, b)),
    ...(ruler.masteryRule !== undefined && { masteryRule: ruler.masteryRule }),
    ...(ruler.ruleAt && { ruleAt: ruler.ruleAt }),
    ...(unlocked > 0 && { unlockedBlocks: unlocked }),
    ...(dealer.tunedAt && { tunedAt: dealer.tunedAt }),
    ...(dealer.layoutAt && { layoutAt: dealer.layoutAt }),
    ...(label !== undefined && { label }),
  };
}

// ── Everything else ─────────────────────────────────────────────────────────

function mergeCounts(a: Record<string, number>, b: Record<string, number>): Record<string, number> {
  const out = { ...a };
  for (const [k, n] of Object.entries(b)) out[k] = Math.max(n, out[k] ?? 0);
  return out;
}

function mergeLevel(a: TacticsRatingData | null, b: TacticsRatingData | null): TacticsRatingData | null {
  if (!a || !b) return a ?? b;
  const days = new Map<string, TacticsRatingData["tacticsRatingHistory"][number]>();
  for (const h of [...a.tacticsRatingHistory, ...b.tacticsRatingHistory]) {
    const seen = days.get(h.date);
    days.set(h.date, seen ? larger(seen, h, (x) => [x.at ?? 0, x.rating]) : h);
  }
  // Compared without the history, which is combined separately.
  const current = (x: TacticsRatingData) => ({ ...x, tacticsRatingHistory: [] });
  return {
    ...larger(current(a), current(b), (x) => [x.updatedAt ?? 0, x.totalPuzzlesRated, x.tacticsRating]),
    tacticsRatingHistory: [...days.values()].sort((x, y) => byText(x.date, y.date)).slice(-RATING_HISTORY_DAYS),
  };
}

function mergeSettings(a: SyncDoc["settings"], b: SyncDoc["settings"]): SyncDoc["settings"] {
  const out = { ...a };
  for (const [key, theirs] of Object.entries(b) as Array<[SettingKey, Stamped]>) {
    const ours = out[key];
    out[key] = ours ? larger(ours, theirs, (s) => [s.at]) : theirs;
  }
  return out;
}

/** A newer method beats a newer date: the app ignores results of an older method. */
function mergeAnalysis(a: StoredGameAnalysis | null, b: StoredGameAnalysis | null): StoredGameAnalysis | null {
  if (!a || !b) return a ?? b;
  return larger(a, b, (x) => [x.version ?? 0, Date.parse(x.analyzedAt) || 0]);
}

/** Everything both have, once. Two attempts are the same only when all of it is. */
export function mergeLogs<E extends Logs[LogName]>(a: E[], b: E[]): E[] {
  if (a.length === 0 || b.length === 0) return a.length ? a : b;
  const all = new Map([...a, ...b].map((e) => [JSON.stringify(e), e]));
  return [...all].sort(([x, ex], [y, ey]) => ex[0] - ey[0] || byText(x, y)).map(([, e]) => e);
}

export function mergeDocs(a: SyncDoc, b: SyncDoc): SyncDoc {
  const logs = { drills: mergeLogs(a.drills, b.drills), moments: mergeLogs(a.moments, b.moments) };
  const epoch = compareEpoch(a.epoch, b.epoch);
  // Only the sets are a matter of one side or the other. Attempts at drills and moments add up in any case.
  if (epoch !== 0) return { ...(epoch > 0 ? a : b), ...logs };

  const deletedSets = mergeCounts(a.deletedSets, b.deletedSets);
  const sets = new Map<string, WoodpeckerSet>();
  for (const set of [...a.sets, ...b.sets]) {
    if (Object.hasOwn(deletedSets, set.id)) continue;
    const seen = sets.get(set.id);
    sets.set(set.id, seen ? mergeSets(seen, set) : set);
  }
  const solved = { ...a.solved };
  for (const [device, days] of Object.entries(b.solved)) solved[device] = mergeCounts(solved[device] ?? {}, days);

  return {
    epoch: a.epoch,
    // The app shows the last unfinished set, so the order has to agree too.
    sets: [...sets.values()].sort((x, y) => x.createdAt - y.createdAt || byText(x.id, y.id)),
    deletedSets,
    solved,
    level: mergeLevel(a.level, b.level),
    settings: mergeSettings(a.settings, b.settings),
    analysis: mergeAnalysis(a.analysis, b.analysis),
    ...logs,
  };
}
