/**
 * Who is training, and how strong they are.
 *
 * There is no account: the player types a Chess.com username and everything
 * is read from Chess.com's public data. `connectProfile` does the first-time
 * setup; `refreshProfile` keeps ratings (daily) and game analysis (weekly)
 * current on later visits.
 */

import { refreshAnalysisIfStale, startAnalysis } from "@/lib/analysis-runner";
import { everythingSaved, isAppKey } from "@/lib/backup";

const USERNAME_KEY = "ctt_custom_username";
const RATINGS_KEY = "ctt_platform_ratings_v2";
const RATINGS_STAMP = "ctt_platform_ratings_refreshed";
const AVATAR_KEY = "ctt_profile_avatar";
const RATING_KEY = "ctt_platform_rating";
const RATINGS_REFRESH_MS = 24 * 60 * 60 * 1000;

const DEFAULT_LEVEL = 1200;
const DEFAULT_DAILY_GOAL = 20;
const TACTICS_KEY = "ctt_tactics_rating";
/**
 * The puzzle level sits a little above the player's rapid rating. Blitz ratings
 * usually run lower than rapid, so they get more added.
 */
const RAPID_TO_LEVEL = 100;
const BLITZ_TO_LEVEL = 200;
/**
 * Only for players without rated games. Chess.com publishes just the highest
 * puzzle rating ever reached, which is far above what someone solves in seconds.
 */
const PEAK_TO_LEVEL = 400;

export interface PlatformRatings {
  bullet: number | null;
  blitz: number | null;
  rapid: number | null;
  main: "bullet" | "blitz" | "rapid";
}

interface ChessComStats {
  tactics?: { highest?: { rating?: number } };
  chess_bullet?: { last?: { rating?: number } };
  chess_blitz?: { last?: { rating?: number } };
  chess_rapid?: { last?: { rating?: number } };
}

interface ChessComPlayer {
  username?: string;
  avatar?: string;
}

export type ConnectResult =
  | { ok: true; username: string }
  | { ok: false; error: string };

export function getUsername(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(USERNAME_KEY)?.trim() || null;
  } catch {
    return null;
  }
}

export function getAvatar(): string | null {
  if (typeof window === "undefined") return null;
  try { return localStorage.getItem(AVATAR_KEY); } catch { return null; }
}

export function getRatings(): PlatformRatings | null {
  if (typeof window === "undefined") return null;
  try {
    return JSON.parse(localStorage.getItem(RATINGS_KEY) ?? "null") as PlatformRatings | null;
  } catch {
    return null;
  }
}

/** Accepts "Eddy0302", "@eddy0302" or a pasted profile link. */
export function normalizeUsername(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, "");
  const last = trimmed.includes("/") ? trimmed.slice(trimmed.lastIndexOf("/") + 1) : trimmed;
  return last.replace(/^@/, "").toLowerCase();
}

export interface GameLevel {
  level: number;
  /** The rating it comes from, to tell the player. */
  from: "rapid" | "blitz";
  rating: number;
}

const clampLevel = (n: number) => Math.max(800, Math.min(2400, Math.round(n)));

/** The puzzle level that fits these game ratings. The better of the two counts: the other may be barely played. */
export function levelFromGames(ratings: Partial<PlatformRatings> | null): GameLevel | null {
  const options = ([["rapid", RAPID_TO_LEVEL], ["blitz", BLITZ_TO_LEVEL]] as const).flatMap(([from, extra]) => {
    const rating = ratings?.[from];
    return typeof rating === "number" && rating > 0 ? [{ level: clampLevel(rating + extra), from, rating }] : [];
  });
  return options.sort((a, b) => b.level - a.level)[0] ?? null;
}

export function estimateLevel(stats: ChessComStats | null): number {
  const games = levelFromGames({ rapid: stats?.chess_rapid?.last?.rating, blitz: stats?.chess_blitz?.last?.rating });
  if (games) return games.level;
  const peak = stats?.tactics?.highest?.rating;
  return typeof peak === "number" && peak > 0 ? clampLevel(peak - PEAK_TO_LEVEL) : DEFAULT_LEVEL;
}

/**
 * Start the puzzle rating at `level`, unless puzzles were already rated from
 * another start. Older versions could save a username without any rating, or
 * with a guess of 800 that had nothing to do with the player.
 */
function seedLevel(level: number): void {
  try {
    const saved = JSON.parse(localStorage.getItem(TACTICS_KEY) ?? "null") as { tacticsRating?: number; totalPuzzlesRated?: number } | null;
    if (saved?.totalPuzzlesRated || saved?.tacticsRating === level) return;
  } catch { /* unreadable: start over */ }
  localStorage.setItem(TACTICS_KEY, JSON.stringify({
    tacticsRating: level,
    tacticsRatingStart: level,
    tacticsRatingHistory: [],
    totalPuzzlesRated: 0,
    lastMilestoneAt: level,
  }));
}

/** null = unreachable, "missing" = Chess.com says there is no such player. */
async function fetchJson<T>(path: string): Promise<T | "missing" | null> {
  try {
    const res = await fetch(`https://api.chess.com/pub/player/${path}`, {
      headers: { Accept: "application/json" },
      redirect: "follow",
    });
    if (res.status === 404 || res.status === 410) return "missing";
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function saveRatings(stats: ChessComStats): void {
  const bullet = stats.chess_bullet?.last?.rating ?? null;
  const blitz = stats.chess_blitz?.last?.rating ?? null;
  const rapid = stats.chess_rapid?.last?.rating ?? null;
  const ratings: PlatformRatings = {
    bullet, blitz, rapid,
    main: rapid ? "rapid" : blitz ? "blitz" : "bullet",
  };
  const main = ratings[ratings.main];
  if (main !== null) localStorage.setItem(RATING_KEY, String(main));
  localStorage.setItem(RATINGS_KEY, JSON.stringify(ratings));
  localStorage.setItem(RATINGS_STAMP, String(Date.now()));
}

/** Ratings read from newer games than the ones saved here. */
export function saveLatestRatings(latest: Partial<Record<"rapid" | "blitz" | "bullet", number>>): void {
  const saved = getRatings();
  if (!saved) return;
  try { localStorage.setItem(RATINGS_KEY, JSON.stringify({ ...saved, ...latest })); } catch { /* quota */ }
}

/** What the app expects to find once it knows the player. Keeps a level that was trained for, and the goal. */
function savePlayer(username: string, level: number): void {
  localStorage.setItem(USERNAME_KEY, username);
  localStorage.setItem("ctt_custom_platform", "chesscom");
  localStorage.setItem("ctt_calibration_rating", String(level));
  localStorage.setItem("ctt_calibration_complete", "true");
  localStorage.setItem("ctt_sub_tier", "2");
  localStorage.setItem("subscription_status", "active");
  seedLevel(level);
  if (!localStorage.getItem("ctt_daily_target")) {
    localStorage.setItem("ctt_daily_target", JSON.stringify({ dailyGoal: DEFAULT_DAILY_GOAL }));
  }
}

/** Set up a player who arrived with the data of a linked device, without asking Chess.com. */
export function adoptPlayer(username: string, level: number): void {
  if (getUsername()?.toLowerCase() === username.toLowerCase()) return;
  // Fetched again for the right player by refreshProfile.
  for (const key of [AVATAR_KEY, RATINGS_KEY, RATINGS_STAMP, RATING_KEY]) localStorage.removeItem(key);
  savePlayer(username, level);
}

/** First-time setup. Nothing is saved unless Chess.com confirms the player. */
export async function connectProfile(input: string): Promise<ConnectResult> {
  const username = normalizeUsername(input);
  if (!/^[a-z0-9_-]{2,30}$/.test(username)) {
    return { ok: false, error: "That doesn't look like a Chess.com username." };
  }
  const [player, stats] = await Promise.all([
    fetchJson<ChessComPlayer>(username),
    fetchJson<ChessComStats>(`${username}/stats`),
  ]);
  if (player === "missing") {
    return { ok: false, error: `Chess.com has no player called "${username}". Check the spelling.` };
  }
  if (player === null || stats === null) {
    return { ok: false, error: "Couldn't reach Chess.com. Check your connection and try again." };
  }

  const level = estimateLevel(stats === "missing" ? null : stats);
  try {
    savePlayer(username, level);
    if (player.avatar) localStorage.setItem(AVATAR_KEY, player.avatar);
    else localStorage.removeItem(AVATAR_KEY);
    if (stats !== "missing") saveRatings(stats);
  } catch {
    return { ok: false, error: "This browser is blocking saved data, so progress couldn't be kept." };
  }
  void startAnalysis(username);
  return { ok: true, username };
}

/** Forget this player, everything trained in this browser, and the link to other devices. */
export function disconnectProfile(): void {
  for (const key of Object.keys(everythingSaved()).filter(isAppKey)) localStorage.removeItem(key);
}

/** Background refresh on later visits. Never throws. */
export function refreshProfile(): void {
  const username = getUsername();
  if (!username) return;
  const known = levelFromGames(getRatings());
  try { if (known) seedLevel(known.level); } catch { /* quota */ }
  const stamp = Number(localStorage.getItem(RATINGS_STAMP) ?? 0);
  if (Date.now() - stamp > RATINGS_REFRESH_MS) {
    void fetchJson<ChessComStats>(`${username}/stats`).then((stats) => {
      try {
        if (!stats || stats === "missing") return;
        saveRatings(stats);
        seedLevel(estimateLevel(stats));
      } catch { /* quota */ }
    });
  }
  if (!getAvatar()) {
    void fetchJson<ChessComPlayer>(username).then((player) => {
      try {
        if (player && player !== "missing" && player.avatar) localStorage.setItem(AVATAR_KEY, player.avatar);
      } catch { /* quota */ }
    });
  }
  refreshAnalysisIfStale(username);
}
