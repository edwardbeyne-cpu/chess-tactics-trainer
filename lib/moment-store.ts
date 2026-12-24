/**
 * What is saved for "My Games", in two parts that never mix:
 *   ctt_moments      what the engine found. Can be worked out again.
 *   ctt_moment_log   every attempt, as one plain list. Can't, so it only grows.
 * Attempts name a moment by its game and move, so they still fit after the
 * games are checked again with a better method.
 */

import { validateFen } from "chess.js";
import type { GameResult } from "@/lib/game-analysis";
import type { Moment } from "@/lib/moments";

const RESULTS_KEY = "ctt_moments";
const LOG_KEY = "ctt_moment_log";

/** Bump when the method changes: the newest games are then checked again. */
export const MOMENTS_VERSION = 1;
/** About 1 kB each, and the training sets need the room too. */
const MAX_GAMES = 300;

export interface CheckedGame {
  /** The end of its Chess.com address, like "live/123456789". */
  id: string;
  /** The method it was checked with. */
  v: number;
  playedAt: number;
  opponent: string;
  opponentRating: number | null;
  color: "w" | "b";
  result: "won" | "lost" | "drawn";
  timeClass: string;
  moments: Moment[];
}

interface Results {
  version: 1;
  username: string;
  games: CheckedGame[];
}

/** time, moment id, 1 = solved without help, milliseconds. */
export type Attempt = [at: number, id: string, clean: 0 | 1, ms: number];

export const momentId = (game: Pick<CheckedGame, "id">, m: Pick<Moment, "ply">) => `${game.id}:${m.ply}`;
export const gameUrl = (game: Pick<CheckedGame, "id">) => `https://www.chess.com/game/${game.id}`;

// ── A game's own details ────────────────────────────────────────────────────

const header = (pgn: string, name: string) => new RegExp(`\\[${name} "([^"]*)"\\]`).exec(pgn)?.[1] ?? "";

export function gameId(game: Pick<GameResult, "pgn" | "url">): string {
  const link = game.url || header(game.pgn, "Link");
  return /\/game\/([^?#]+)/.exec(link)?.[1] ?? `${header(game.pgn, "UTCDate")}-${header(game.pgn, "UTCTime")}-${header(game.pgn, "White")}`;
}

export function describeGame(game: GameResult): Omit<CheckedGame, "moments" | "v"> {
  const h = (name: string) => header(game.pgn, name);
  const white = game.playerColor.toLowerCase().startsWith("w");
  const result = h("Result");
  const at = Date.parse(`${(h("EndDate") || h("UTCDate")).replaceAll(".", "-")}T${h("EndTime") || h("UTCTime") || "00:00:00"}Z`);
  const rating = Number(h(white ? "BlackElo" : "WhiteElo"));
  return {
    id: gameId(game),
    playedAt: Number.isFinite(at) ? at : 0,
    opponent: h(white ? "Black" : "White") || "Unknown",
    opponentRating: rating > 0 ? rating : null,
    color: white ? "w" : "b",
    result: result === "1/2-1/2" ? "drawn" : (result === "1-0") === white ? "won" : "lost",
    timeClass: game.timeClass ?? "",
  };
}

// ── Results ─────────────────────────────────────────────────────────────────

function read(key: string): unknown {
  if (typeof window === "undefined") return null;
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

const isMoves = (v: unknown): v is string[] => Array.isArray(v) && v.every((m) => typeof m === "string" && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m));

/** Anything the screens could trip over is left out. The next check brings it back. */
function isMoment(m: Moment): boolean {
  return !!m && Number.isInteger(m.ply) && typeof m.fen === "string" && validateFen(m.fen).ok && isMoves([m.played]) &&
    ["material", "theirs", "yours", "slip"].includes(m.kind) && Number.isFinite(m.before) && Number.isFinite(m.after) &&
    isMoves(m.good) && m.good.length > 0 && isMoves(m.best) && m.best.length > 0 && isMoves(m.reply) &&
    (m.punish === undefined || (isMoves(m.punish) && m.punish.length > 0 && m.reply.length > 0));
}

function isGame(g: CheckedGame): boolean {
  return !!g && typeof g.id === "string" && Number.isFinite(g.playedAt) && typeof g.opponent === "string" &&
    (g.opponentRating === null || Number.isFinite(g.opponentRating)) && ["w", "b"].includes(g.color) && ["won", "lost", "drawn"].includes(g.result) &&
    typeof g.timeClass === "string" && Array.isArray(g.moments) && g.moments.every(isMoment);
}

/** The checked games of this player, newest first. */
export function loadGames(username: string): CheckedGame[] {
  const saved = read(RESULTS_KEY) as Results | null;
  if (saved?.version !== 1 || !Array.isArray(saved.games) || saved.username !== username.toLowerCase()) return [];
  return saved.games.filter(isGame);
}

/**
 * Add one checked game, or replace it. Reads the saved list first, so a second
 * tab loses nothing. False when the browser refused to save it.
 */
export function saveGame(username: string, game: CheckedGame): boolean {
  const games = [game, ...loadGames(username).filter((g) => g.id !== game.id)].sort((a, b) => b.playedAt - a.playedAt);
  const practised = new Set(loadAttempts().map((a) => a[1]));
  // Old games go, but not the ones the player is working on.
  const kept = games.filter((g, i) => i < MAX_GAMES || g.moments.some((m) => practised.has(momentId(g, m))));
  return write(RESULTS_KEY, { version: 1, username: username.toLowerCase(), games: kept } satisfies Results);
}

// ── Attempts ────────────────────────────────────────────────────────────────

export function loadAttempts(): Attempt[] {
  const saved = read(LOG_KEY) as { version?: number; log?: Attempt[] } | null;
  if (saved?.version !== 1 || !Array.isArray(saved.log)) return [];
  return saved.log.filter((a) => Array.isArray(a) && Number.isFinite(a[0]) && typeof a[1] === "string" && (a[2] === 0 || a[2] === 1));
}

/** Add one attempt. False when the browser refused to save it. */
export function recordAttempt(id: string, clean: boolean, ms: number): boolean {
  const log = loadAttempts();
  const now = Date.now();
  const last = log.at(-1)?.[0] ?? 0;
  // The order counts, also after a small correction of the clock. A clock that was days ahead is ignored.
  const at = last - now < 86_400_000 ? Math.max(now, last + 1) : now;
  log.push([at, id, clean ? 1 : 0, Math.round(ms)]);
  return write(LOG_KEY, { version: 1, log });
}
