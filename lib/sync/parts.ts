/** Turns a document into the parts that are sent and stored, and back. */

import type { StoredGameAnalysis } from "@/lib/game-analysis";
import { masteredWithoutLimit, setRule, type WoodpeckerPuzzle, type WoodpeckerSet } from "@/lib/woodpecker";
import {
  isValidPart, LOG_NAMES, logOf, logPart, parseSetPart, setPart, SYNC_VERSION,
  type FixedPuzzle, type LayoutPart, type LogName, type Logs, type MetaPart, type PartKey, type ProgressPart, type ProgressRow, type SyncDoc,
} from "./schema";

/** JSON text by part. The same document always gives the same text. */
export type Parts = Map<PartKey, string>;

/** The data is damaged, or comes from a newer version of the app. */
export class UnreadableData extends Error {}

const sortKeys = <T>(o: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));

function fixedFields(p: WoodpeckerPuzzle): FixedPuzzle {
  const { id, fen, solution, rating, theme, source, meta } = p;
  return { id, fen, solution, rating, theme, source, ...(meta && { meta: sortKeys(meta as Record<string, unknown>) as typeof meta }) };
}

/**
 * When the puzzle was first mastered, unless that only counts while a set that
 * normally has a time limit has none. Every device works that date out from the
 * last attempt by itself, and drops it when the limit is back. If it were sent,
 * an older copy of the set would bring it back after that.
 */
function masteredDate(s: WoodpeckerSet, p: WoodpeckerPuzzle): number | null {
  const neverLimited = s.kind === "calculation" && setRule(s) === "anySolve";
  return masteredWithoutLimit(p) && !neverLimited ? null : p.masteredAt ?? null;
}

function progressRow(s: WoodpeckerSet, p: WoodpeckerPuzzle): ProgressRow | null {
  const row: ProgressRow = [
    p.id, p.attempts, p.solves, p.bestTimeMs, p.lastAttemptAt,
    p.firstTry ?? null, p.firstTryAt ?? null, p.reviewStage ?? null, p.dueAt ?? null, p.editedAt ?? null, masteredDate(s, p),
  ];
  const [, attempts, solves, bestTimeMs, lastAttemptAt, ...rest] = row;
  const untouched = !attempts && !solves && bestTimeMs === null && !lastAttemptAt && rest.every((v) => v === null);
  return untouched ? null : row;
}

function withProgress(p: FixedPuzzle, row: ProgressRow | undefined): WoodpeckerPuzzle {
  const [, attempts, solves, bestTimeMs, lastAttemptAt, firstTry, firstTryAt, reviewStage, dueAt, editedAt, masteredAt] =
    row ?? [p.id, 0, 0, null, 0, null, null, null, null, null, null];
  return {
    ...p, attempts, solves, bestTimeMs, lastAttemptAt,
    ...(firstTry !== null && { firstTry }),
    ...(firstTryAt !== null && { firstTryAt }),
    ...(reviewStage !== null && { reviewStage }),
    ...(dueAt !== null && { dueAt }),
    ...(editedAt !== null && { editedAt }),
    ...(masteredAt !== null && { masteredAt }),
  };
}

function layoutPart(s: WoodpeckerSet): LayoutPart {
  return {
    kind: s.kind, setNumber: s.setNumber, createdAt: s.createdAt, label: s.label,
    targetRating: s.targetRating, ratingFloor: s.ratingFloor, ratingCeiling: s.ratingCeiling,
    tunedAt: s.tunedAt, layoutAt: s.layoutAt,
    puzzles: s.puzzles.map(fixedFields),
    covered: s.covered?.map((c) => ({ at: c.at, puzzle: c.puzzle && fixedFields(c.puzzle) })),
  };
}

function progressPart(s: WoodpeckerSet): ProgressPart {
  return {
    cursor: s.cursor, unlockedBlocks: s.unlockedBlocks, masteryRule: s.masteryRule, ruleAt: s.ruleAt,
    completedAt: s.completedAt, rows: s.puzzles.map((p) => progressRow(s, p)).filter((r): r is ProgressRow => r !== null),
  };
}

export function toParts(doc: SyncDoc): Parts {
  const meta: MetaPart = {
    v: SYNC_VERSION, epoch: { at: doc.epoch.at, id: doc.epoch.id },
    deletedSets: sortKeys(doc.deletedSets),
    solved: sortKeys(Object.fromEntries(Object.entries(doc.solved).map(([device, days]) => [device, sortKeys(days)]))),
    level: doc.level && {
      tacticsRating: doc.level.tacticsRating, tacticsRatingStart: doc.level.tacticsRatingStart,
      totalPuzzlesRated: doc.level.totalPuzzlesRated, lastMilestoneAt: doc.level.lastMilestoneAt, updatedAt: doc.level.updatedAt,
      tacticsRatingHistory: doc.level.tacticsRatingHistory.map((h) => ({ date: h.date, rating: h.rating, at: h.at })),
    },
    settings: sortKeys(Object.fromEntries(
      Object.entries(doc.settings).map(([key, s]) => [key, { at: s.at, value: s.value }])
    )),
  };
  const parts: Parts = new Map([["meta", JSON.stringify(meta)]]);
  if (doc.analysis) parts.set("analysis", JSON.stringify(doc.analysis));
  const months = new Map<PartKey, Array<Logs[LogName]>>();
  for (const name of LOG_NAMES) {
    for (const e of doc[name]) {
      const key = logPart(name, e[0]);
      const month = months.get(key);
      if (month) month.push(e);
      else months.set(key, [e]);
    }
  }
  for (const [key, entries] of months) parts.set(key, JSON.stringify(entries));
  for (const set of doc.sets) {
    parts.set(setPart("layout", set.id), JSON.stringify(layoutPart(set)));
    parts.set(setPart("progress", set.id), JSON.stringify(progressPart(set)));
  }
  return parts;
}

function toSet(id: string, layout: LayoutPart, progress: ProgressPart): WoodpeckerSet {
  const { puzzles, covered, ...about } = layout;
  const { rows, ...state } = progress;
  const rowOf = new Map(rows.map((r) => [r[0], r]));
  const known = new Set(puzzles.map((p) => p.id));
  // Progress on a puzzle nobody can describe must not be dropped in silence.
  if (rows.some((r) => !known.has(r[0]))) throw new UnreadableData("progress without its puzzle");
  return {
    id, ...about, ...state,
    puzzles: puzzles.map((p) => withProgress(p, rowOf.get(p.id))),
    ...(covered && { covered: covered.map((c) => ({ at: c.at, puzzle: c.puzzle && withProgress(c.puzzle, undefined) })) }),
  };
}

/**
 * The set exactly as it would arrive on another device. Saved sets can differ
 * in ways that mean nothing, such as the order of fields or an empty review
 * date, and would then look changed.
 */
export function tidySet(set: WoodpeckerSet): WoodpeckerSet {
  return toSet(set.id, layoutPart(set), progressPart(set));
}

/** Throws UnreadableData unless every part is present and valid. */
export function fromParts(parts: Parts, now: number): SyncDoc {
  const read = <T>(key: PartKey): T => {
    let value: unknown = null;
    try { value = JSON.parse(parts.get(key) ?? "null"); } catch { /* fails the check below */ }
    if (!isValidPart(key, value, now)) throw new UnreadableData(key.split(":")[0]);
    return value as T;
  };
  const readLog = <N extends LogName>(name: N) =>
    [...parts.keys()].filter((key) => logOf(key) === name).sort().flatMap((key) => read<Array<Logs[N]>>(key));
  const meta = read<MetaPart>("meta");
  const sets: WoodpeckerSet[] = [];
  for (const key of parts.keys()) {
    const part = parseSetPart(key);
    if (part?.half !== "layout") continue;
    sets.push(toSet(part.setId, read<LayoutPart>(key), read<ProgressPart>(setPart("progress", part.setId))));
  }
  return {
    epoch: meta.epoch, deletedSets: meta.deletedSets, solved: meta.solved, level: meta.level, settings: meta.settings,
    sets: sets.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)),
    analysis: parts.has("analysis") ? read<StoredGameAnalysis>("analysis") : null,
    drills: readLog("drills"),
    moments: readLog("moments"),
  };
}

export function sameParts(a: Parts, b: Parts): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}
