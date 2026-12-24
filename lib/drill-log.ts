/**
 * Everything ever drilled, as one plain list. Ratings, accuracy and what to
 * repeat are all worked out from it (see lib/drills.ts), so there is nothing
 * else to keep in step. Kept apart from the training sets on purpose.
 */

const KEY = "ctt_drills";

/** time, drill type, puzzle id, puzzle rating, 1 = solved without help, milliseconds. Short, because there will be thousands. */
export type DrillEntry = [at: number, type: string, id: string, rating: number, clean: 0 | 1, ms: number];

export interface DrillLog {
  version: 1;
  /** When each type was first drilled, and the rating it started from. */
  start: Record<string, [at: number, rating: number]>;
  log: DrillEntry[];
}

export function loadDrills(): DrillLog {
  const empty: DrillLog = { version: 1, start: {}, log: [] };
  if (typeof window === "undefined") return empty;
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as DrillLog | null;
    return saved?.version === 1 && Array.isArray(saved.log) && saved.start ? saved : empty;
  } catch {
    return empty;
  }
}

/**
 * Add one attempt. Reads the saved list first, so a second tab loses nothing.
 * False when the browser refused to save it.
 */
export function recordDrill(entry: { type: string; id: string; rating: number; clean: boolean; ms: number; level: number }): boolean {
  const drills = loadDrills();
  const last = drills.log.at(-1)?.[0] ?? 0;
  const at = Math.max(Date.now(), last + 1); // the order counts, even after the clock was set back
  drills.start[entry.type] ??= [at, entry.level];
  drills.log.push([at, entry.type, entry.id, entry.rating, entry.clean ? 1 : 0, Math.round(entry.ms)]);
  try {
    localStorage.setItem(KEY, JSON.stringify(drills));
    return true;
  } catch {
    return false;
  }
}

/** Puzzles that were drilled are no longer new, so the training sets leave them out. */
export function drilledIds(): Set<string> {
  return new Set(loadDrills().log.map((e) => e[2]));
}
