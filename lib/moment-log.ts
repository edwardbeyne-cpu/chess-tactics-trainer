/**
 * Every attempt at a moment from "My Games", as one plain list. When a moment
 * is due and whether it is mastered are worked out from it (see
 * lib/moment-practice.ts). It cannot be worked out again, so it only grows.
 *
 * Attempts name a moment by its game and move, so they still fit after the
 * games are checked again with a better method, or on another device.
 */

export const MOMENT_LOG_KEY = "ctt_moment_log";

/**
 * time, moment id, 1 = solved without help, milliseconds. Entries never change,
 * so the lists of two devices can simply be put together.
 */
export type Attempt = [at: number, id: string, clean: 0 | 1, ms: number];

export function loadAttempts(): Attempt[] {
  if (typeof window === "undefined") return [];
  try {
    const saved = JSON.parse(localStorage.getItem(MOMENT_LOG_KEY) ?? "null") as { version?: number; log?: Attempt[] } | null;
    if (saved?.version !== 1 || !Array.isArray(saved.log)) return [];
    return saved.log.filter((a) => Array.isArray(a) && Number.isFinite(a[0]) && typeof a[1] === "string" && (a[2] === 0 || a[2] === 1));
  } catch {
    return [];
  }
}

/**
 * Add one attempt. Reads the saved list first, so a second tab loses nothing.
 * False when the browser refused to save it.
 */
export function recordAttempt(id: string, clean: boolean, ms: number): boolean {
  const log = loadAttempts();
  const now = Date.now();
  const last = log.at(-1)?.[0] ?? 0;
  // The order counts, also after a small correction of the clock. A clock that was days ahead is ignored.
  const at = last - now < 86_400_000 ? Math.max(now, last + 1) : now;
  log.push([at, id, clean ? 1 : 0, Math.round(ms)]);
  try {
    localStorage.setItem(MOMENT_LOG_KEY, JSON.stringify({ version: 1, log }));
    return true;
  } catch {
    return false;
  }
}
