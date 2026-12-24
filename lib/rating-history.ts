/**
 * The player's Chess.com rating over time, rebuilt from their public games.
 *
 * Chess.com has no rating-history feed, but every rated game carries the
 * rating after it. The last game of each day is kept per time control. Months
 * that are over never change, so each is downloaded once and then remembered.
 */

export type TimeClass = "rapid" | "blitz" | "bullet";
export const TIME_CLASSES: TimeClass[] = ["rapid", "blitz", "bullet"];

/** [day number, rating after that day's last game] */
export type DayPoint = [day: number, value: number];
type MonthData = Record<TimeClass, DayPoint[]>;

interface Saved {
  username: string;
  months: Record<string, MonthData>; // "2026-08"
  /** When a month that was still running was last downloaded. */
  fetchedAt: Record<string, number>;
}

const KEY = "ctt_chesscom_history";
const RUNNING_MONTH_MS = 60 * 60 * 1000;
const DAY_MS = 86_400_000;

/** Whole days since 1970 for the local calendar date, free of time zones. */
export function dayNumber(time: number | Date): number {
  const d = new Date(time);
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
}

export function dayFromIso(iso: string): number {
  return Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);
}

export function formatDay(day: number, options: Intl.DateTimeFormatOptions): string {
  return new Date(day * DAY_MS).toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
}

export const monthOfDay = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 7);

function loadSaved(username: string): Saved {
  const empty: Saved = { username, months: {}, fetchedAt: {} };
  if (typeof window === "undefined") return empty;
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as Saved | null;
    return s?.username === username && s.months && s.fetchedAt ? s : empty;
  } catch {
    return empty;
  }
}

interface Game {
  end_time?: number;
  time_class?: string;
  rated?: boolean;
  rules?: string;
  white?: { username?: string; rating?: number };
  black?: { username?: string; rating?: number };
}

export function summarizeMonth(games: Game[], username: string): MonthData {
  const last: Record<TimeClass, Map<number, { at: number; rating: number }>> = {
    rapid: new Map(), blitz: new Map(), bullet: new Map(),
  };
  for (const g of games) {
    const byDay = last[g.time_class as TimeClass];
    const side = [g.white, g.black].find((s) => s?.username?.toLowerCase() === username);
    if (!byDay || !g.rated || g.rules !== "chess" || !g.end_time || typeof side?.rating !== "number") continue;
    const day = dayNumber(g.end_time * 1000);
    const seen = byDay.get(day);
    if (!seen || g.end_time >= seen.at) byDay.set(day, { at: g.end_time, rating: side.rating });
  }
  const points = (m: Map<number, { rating: number }>): DayPoint[] =>
    Array.from(m, ([day, v]): DayPoint => [day, v.rating]).sort((a, b) => a[0] - b[0]);
  return { rapid: points(last.rapid), blitz: points(last.blitz), bullet: points(last.bullet) };
}

export interface RatingHistory {
  points: Record<TimeClass, DayPoint[]>;
  /** False while some of the requested months are missing. */
  complete: boolean;
}

function assemble(saved: Saved, complete: boolean): RatingHistory {
  const months = Object.keys(saved.months).sort();
  const points = Object.fromEntries(
    TIME_CLASSES.map((c) => [c, months.flatMap((m) => saved.months[m][c] ?? []).sort((a, b) => a[0] - b[0])])
  ) as Record<TimeClass, DayPoint[]>;
  return { points, complete };
}

export function savedRatingHistory(username: string): RatingHistory {
  return assemble(loadSaved(username.toLowerCase()), false);
}

/**
 * Bring the history up to date from `fromMonth` ("2026-08"; "" for all of it).
 * Newest months come first and `onUpdate` runs after each, so the chart fills
 * in from today backwards. On a failure, whatever is known is returned.
 */
export async function updateRatingHistory(
  name: string,
  fromMonth: string,
  onUpdate: (h: RatingHistory) => void,
  signal?: AbortSignal
): Promise<RatingHistory> {
  const username = name.toLowerCase();
  const saved = loadSaved(username);
  const init: RequestInit = { headers: { Accept: "application/json" }, redirect: "follow", signal };
  const get = async <T,>(url: string): Promise<T> => {
    const res = await fetch(url, init);
    if (!res.ok) throw new Error(`Chess.com answered ${res.status}`);
    return (await res.json()) as T;
  };
  try {
    const { archives } = await get<{ archives: string[] }>(`https://api.chess.com/pub/player/${username}/games/archives`);
    const wanted = (archives ?? [])
      .map((url) => ({ url, month: url.split("/").slice(-2).join("-") }))
      .filter(({ month }) => /^\d{4}-\d{2}$/.test(month) && month >= fromMonth)
      .filter(({ month }) => {
        if (!saved.months[month]) return true;
        const at = saved.fetchedAt[month] ?? 0;
        const wasOver = new Date(at).toISOString().slice(0, 7) > month;
        return !wasOver && Date.now() - at > RUNNING_MONTH_MS;
      })
      .reverse();
    // One at a time: Chess.com asks for that and refuses bursts.
    for (const { url, month } of wanted) {
      const { games } = await get<{ games: Game[] }>(url);
      saved.months[month] = summarizeMonth(games ?? [], username);
      saved.fetchedAt[month] = Date.now();
      try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* full: it still shows now */ }
      onUpdate(assemble(saved, false));
    }
    return assemble(saved, true);
  } catch {
    return assemble(saved, false);
  }
}
