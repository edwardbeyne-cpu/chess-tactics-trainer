/**
 * When a moment comes back, and what goes into a session. All of it is worked
 * out from the attempts (lib/moment-log.ts), so nothing else is saved.
 *
 * Solved without help, a moment returns after 1, 3, 7 and 21 days and is then
 * mastered. A missed one waits 3 days before a solve counts again, like the
 * puzzles in the sets: trying it earlier is practice, and starts the 3 days over.
 */

import type { Attempt } from "@/lib/moment-log";
import { momentId, type CheckedGame } from "@/lib/moment-store";
import { drop, type Kind, type Moment } from "@/lib/moments";
import { MISSED_WAIT_DAYS, REVIEW_DAYS } from "@/lib/woodpecker";

export interface Item {
  id: string;
  game: CheckedGame;
  moment: Moment;
}

export const itemsOf = (games: CheckedGame[]): Item[] =>
  games.flatMap((game) => game.moments.map((moment) => ({ id: momentId(game, moment), game, moment })));

// ── Schedule ────────────────────────────────────────────────────────────────

export interface Standing {
  /** The review it is waiting for, as an index into REVIEW_DAYS. */
  stage: number;
  /** How often it was missed, not counting tries before the wait was over. */
  misses: number;
  /** Missed, and not solved after the wait since. */
  missed: boolean;
  /** The last try before the wait was over, which is practice. null when there was none since the miss. */
  practicedAt: number | null;
  /** When it is back. null once mastered. */
  dueAt: number | null;
  lastAt: number;
}

/** Local midnight, `days` after the day of `at`. Date maths keeps clock changes right. */
function dayAfter(at: number, days: number): number {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}

export function standings(log: Attempt[]): Map<string, Standing> {
  const out = new Map<string, Standing>();
  for (const [at, id, clean] of [...log].sort((a, b) => a[0] - b[0])) {
    const s = out.get(id) ?? { stage: -1, misses: 0, missed: false, practicedAt: null, dueAt: at, lastAt: at };
    out.set(id, s);
    const early = s.missed && at < s.dueAt!;
    s.lastAt = at;
    if (early || !clean) {
      if (!early) { s.missed = true; s.misses++; }
      s.practicedAt = early ? at : null;
      s.stage = REVIEW_DAYS.indexOf(MISSED_WAIT_DAYS);
      s.dueAt = dayAfter(at, MISSED_WAIT_DAYS);
      continue;
    }
    // Solving it again before it is due is fine, but proves nothing new.
    if (s.dueAt === null || at < s.dueAt) continue;
    s.stage++;
    s.missed = false;
    s.practicedAt = null;
    s.dueAt = s.stage < REVIEW_DAYS.length ? dayAfter(at, REVIEW_DAYS[s.stage]) : null;
  }
  return out;
}

export type State = "new" | "due" | "waiting" | "mastered";

export function stateOf(s: Standing | undefined, now = Date.now()): State {
  if (!s) return "new";
  if (s.dueAt === null) return "mastered";
  return s.dueAt <= now ? "due" : "waiting";
}

export function daysUntil(at: number, now = Date.now()): number {
  return Math.max(0, Math.round((dayAfter(at, 0) - dayAfter(now, 0)) / 86_400_000));
}

// ── Counts ──────────────────────────────────────────────────────────────────

export interface KindCount {
  kind: Kind;
  count: number;
  /** Win chance in percent, on average. */
  before: number;
  after: number;
  /** All the points of win chance lost this way. */
  lost: number;
}

export const KINDS: Kind[] = ["material", "theirs", "yours", "slip"];

/** The kinds the player's games show, the most costly first. Slips are always last. */
export function countKinds(items: Item[]): KindCount[] {
  return KINDS.flatMap((kind) => {
    const of = items.filter((i) => i.moment.kind === kind).map((i) => i.moment);
    if (of.length === 0) return [];
    const mean = (pick: (m: Moment) => number) => Math.round(of.reduce((n, m) => n + pick(m), 0) / of.length);
    return [{ kind, count: of.length, before: mean((m) => m.before), after: mean((m) => m.after), lost: of.reduce((n, m) => n + drop(m), 0) }];
  }).sort((a, b) => Number(a.kind === "slip") - Number(b.kind === "slip") || b.lost - a.lost);
}

// ── A session ───────────────────────────────────────────────────────────────

export const SESSION_SIZE = 10;

/** What is due, longest overdue first, then new ones, the biggest swings first and slips last. */
export function pickSession(items: Item[], log: Attempt[], now = Date.now(), size = SESSION_SIZE): string[] {
  const standing = standings(log);
  const due = items.filter((i) => stateOf(standing.get(i.id), now) === "due")
    .sort((a, b) => standing.get(a.id)!.dueAt! - standing.get(b.id)!.dueAt!);
  const fresh = items.filter((i) => !standing.has(i.id))
    .sort((a, b) => Number(a.moment.kind === "slip") - Number(b.moment.kind === "slip") || drop(b.moment) - drop(a.moment));
  return [...due, ...fresh].slice(0, size).map((i) => i.id);
}

export interface Session {
  size: number;
  /** Still to be served. */
  queue: string[];
  /** The result of each. */
  first: Array<{ id: string; clean: boolean }>;
}

export const newSession = (ids: string[]): Session => ({ size: ids.length, queue: ids, first: [] });

/** The next moment, or null when the session is over. */
export function nextInSession(s: Session): string | null {
  return s.queue[0] ?? null;
}

export function afterAttempt(s: Session, id: string, clean: boolean): Session {
  return { ...s, first: [...s.first, { id, clean }], queue: s.queue.filter((q) => q !== id) };
}
