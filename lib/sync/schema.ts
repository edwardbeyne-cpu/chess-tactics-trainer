/**
 * What linked devices exchange, and a strict check of every piece of it.
 *
 * The server runs these checks before storing anything and the app runs them
 * again before believing anything it pulled, so this file must stay free of
 * browser and Node code.
 *
 * Every field is listed against its type. Adding a field to a puzzle or a set
 * without deciding how it syncs is a compile error here, because a device that
 * silently dropped it would lose progress.
 */

import type { DrillEntry } from "@/lib/drill-log";
import type { StoredGameAnalysis } from "@/lib/game-analysis";
import type { Attempt } from "@/lib/moment-log";
import type { TacticsRatingData } from "@/lib/storage";
import type { WoodpeckerPuzzle, WoodpeckerSet } from "@/lib/woodpecker";

export const SYNC_VERSION = 1;

/** Settings that follow the player. Values are the raw localStorage strings. */
export const SETTING_KEYS = [
  "ctt_custom_username",
  "ctt_daily_target",
  "ctt_puzzle_settings",
  "ctt_cct_mode",
  "ctt_board_theme",
  "ctt_piece_style",
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

/** A new one starts when the player keeps one device's progress over another's. */
export interface Epoch {
  at: number;
  id: string;
}

export interface Stamped {
  at: number;
  value: string;
}

/** Everything that is shared, as one value. lib/sync/merge.ts combines two of them. */
export interface SyncDoc {
  epoch: Epoch;
  sets: WoodpeckerSet[];
  deletedSets: Record<string, number>;
  /** Puzzles solved, by device and day. Each device only ever raises its own. */
  solved: Record<string, Record<string, number>>;
  level: TacticsRatingData | null;
  settings: Partial<Record<SettingKey, Stamped>>;
  analysis: StoredGameAnalysis | null;
  /** Every drill attempt of every device, in order. Entries are only ever added. */
  drills: DrillEntry[];
  /** The same for the moments of My Games. What the engine found there is not shared: each device can find it. */
  moments: Attempt[];
}

/** The lists that only grow, and what one entry of each is. */
export interface Logs { drills: DrillEntry; moments: Attempt }
export type LogName = keyof Logs;
export const LOG_NAMES: readonly LogName[] = ["drills", "moments"];

/**
 * On the wire a document is split into parts, so that solving one puzzle
 * uploads a few kilobytes and not the whole history: "meta", "analysis", and
 * for every set a "layout" (the puzzles) and a "progress" (what was done).
 * Attempts at drills and at moments travel by month, "drills:2026-12".
 */
export type PartKey = string;

export interface MetaPart {
  v: number;
  epoch: Epoch;
  deletedSets: Record<string, number>;
  solved: Record<string, Record<string, number>>;
  level: TacticsRatingData | null;
  settings: Partial<Record<SettingKey, Stamped>>;
}

export type FixedPuzzle = Pick<WoodpeckerPuzzle, "id" | "fen" | "solution" | "rating" | "theme" | "source" | "meta">;

export interface LayoutPart {
  kind: WoodpeckerSet["kind"];
  setNumber: number;
  createdAt: number;
  label?: string;
  targetRating: number;
  ratingFloor: number;
  ratingCeiling: number;
  tunedAt?: number;
  layoutAt?: number;
  puzzles: FixedPuzzle[];
  covered?: Array<{ at: number; puzzle: FixedPuzzle | null }>;
}

/** id, attempts, solves, bestTimeMs, lastAttemptAt, firstTry, firstTryAt, reviewStage, dueAt, editedAt, masteredAt */
export type ProgressRow = [
  string, number, number, number | null, number,
  boolean | null, number | null, number | null, number | null, number | null, number | null,
];

export interface ProgressPart {
  cursor: number;
  unlockedBlocks?: number;
  masteryRule?: WoodpeckerSet["masteryRule"];
  ruleAt?: number;
  completedAt: number | null;
  rows: ProgressRow[];
}

/** The fields of a set or puzzle that travel. Compared with the real types below. */
type Exact<A, B> = [Exclude<A, B>, Exclude<B, A>] extends [never, never] ? true : never;
type PuzzleFields = keyof FixedPuzzle
  | "attempts" | "solves" | "bestTimeMs" | "lastAttemptAt" | "firstTry" | "firstTryAt" | "reviewStage" | "dueAt" | "editedAt" | "masteredAt";
type SetFields = "id" | "puzzles" | keyof LayoutPart | Exclude<keyof ProgressPart, "rows">;
export const EVERY_FIELD_SYNCS: [Exact<keyof WoodpeckerPuzzle, PuzzleFields>, Exact<keyof WoodpeckerSet, SetFields>] = [true, true];

export const LIMITS = {
  sets: 400,
  puzzlesPerSet: 5000,
  /** One part, as JSON text. */
  partChars: 4_000_000,
  attemptsPerMonth: 50_000,
};

// ── Checks ──────────────────────────────────────────────────────────────────

type Check = (v: unknown) => boolean;

const num = (min: number, max: number): Check => (v) => typeof v === "number" && v >= min && v <= max;
const int = (min: number, max: number): Check => (v) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const text = (max: number, like?: RegExp): Check => (v) => typeof v === "string" && v.length <= max && (!like || like.test(v));
const oneOf = (...values: unknown[]): Check => (v) => values.includes(v);
const flag: Check = (v) => typeof v === "boolean";
const optional = (check: Check): Check => (v) => v === undefined || check(v);
const orNull = (check: Check): Check => (v) => v === null || check(v);
const list = (check: Check, max: number): Check => (v) => Array.isArray(v) && v.length <= max && v.every(check);

/** Shown as a link to the game: anything but another kind of address, like "javascript:". */
const webLink: Check = (v) =>
  text(500)(v) && !/[\u0000-\u001f]/.test(v as string) && (/^https?:/i.test(v as string) || !/^\s*[a-z][a-z\d+.-]*:/i.test(v as string));

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Every field known and valid, and none besides. */
const shape = <T>(fields: { [K in keyof Required<T>]: Check }): Check => (v) =>
  isObject(v) &&
  Object.keys(v).every((k) => Object.hasOwn(fields, k)) &&
  (Object.keys(fields) as Array<keyof T & string>).every((k) => fields[k](v[k]));

const dict = (key: RegExp, check: Check, max: number): Check => (v) =>
  isObject(v) && Object.keys(v).length <= max && Object.entries(v).every(([k, x]) => key.test(k) && check(x));

const SET_ID = /^[a-z]+_[\w-]{1,80}$/;
const DEVICE_ID = /^d_[\w-]{8,40}$/;
const DAY = /^\d{4}-\d\d-\d\d$/;
const FEN = /^[pnbrqkPNBRQK1-8/]{15,80} [wb] (-|[KQkq]{1,4}) (-|[a-h][1-8]) \d{1,4} \d{1,4}$/;
const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
/** The game and the move, "live/123456789:42". */
const MOMENT_ID = /^[\w./:-]+:\d{1,4}$/;

const DAY_MS = 86_400_000;

/** How far a device's clock may be off. Beyond some minutes, "the most recent attempt" would mean the wrong thing. */
export const CLOCK_TOLERANCE_MS = 10 * 60_000;
/**
 * The server takes nothing dated further ahead than this, a little more than
 * a clock may be off. Results from a clock that is hours ahead would beat every
 * later attempt until then. It also means that such a date was never shared,
 * so the device that has it is free to correct it: see fixFutureDates().
 */
export const MAX_AHEAD_MS = 15 * 60_000;

function checksAt(now: number, ahead: number) {
  const past = int(0, now + ahead);
  const soon = int(0, now + 400 * DAY_MS);
  const count = int(0, 1_000_000);
  // Solve times come from two clock readings, so a clock change can make them odd.
  const ms = num(-1e13, 1e13);
  const rating = num(0, 5000);

  const metaValue: Check = (v) => v === null || flag(v) || num(-1e9, 1e9)(v) || text(2000)(v) || list(text(200), 100)(v);
  const puzzleMeta = shape<NonNullable<WoodpeckerPuzzle["meta"]>>({
    youPlayed: optional(metaValue), best: optional(metaValue), drop: optional(metaValue),
    gameUrl: optional(orNull(webLink)), refutation: optional(metaValue),
    timeClass: optional(metaValue), moveNo: optional(metaValue),
  });
  const puzzle = shape<FixedPuzzle>({
    id: text(200, /\S/), fen: text(110, FEN), solution: list(text(5, UCI), 80), rating, theme: text(100),
    source: oneOf("lichess", "own-game"), meta: optional(puzzleMeta),
  });

  const layout = shape<LayoutPart>({
    kind: oneOf("speed", "calculation", "own"), setNumber: int(1, 10_000), createdAt: past, label: optional(text(300)),
    targetRating: num(-1000, 5000), ratingFloor: num(-1000, 5000), ratingCeiling: num(-1000, 5000),
    tunedAt: optional(past), layoutAt: optional(past),
    puzzles: list(puzzle, LIMITS.puzzlesPerSet),
    covered: optional(list(shape<{ at: number; puzzle: unknown }>({ at: int(0, LIMITS.puzzlesPerSet), puzzle: orNull(puzzle) }), LIMITS.puzzlesPerSet)),
  });

  const row = [text(200, /\S/), count, count, orNull(ms), past, orNull(flag), orNull(past), orNull(int(0, 100)), orNull(soon), orNull(past), orNull(past)];
  const progress = shape<ProgressPart>({
    cursor: int(0, LIMITS.puzzlesPerSet), unlockedBlocks: optional(int(1, 1000)),
    masteryRule: optional(oneOf("under10s", "anySolve")), ruleAt: optional(past), completedAt: orNull(past),
    rows: list((v) => Array.isArray(v) && v.length === row.length && row.every((check, i) => check(v[i])), LIMITS.puzzlesPerSet),
  });

  const level = shape<TacticsRatingData>({
    tacticsRating: rating, tacticsRatingStart: rating, totalPuzzlesRated: count, lastMilestoneAt: rating,
    updatedAt: optional(past),
    tacticsRatingHistory: list(shape<TacticsRatingData["tacticsRatingHistory"][number]>({ date: text(10, DAY), rating, at: optional(past) }), 400),
  });

  const settings: Check = (v) => isObject(v) && Object.entries(v).every(([k, x]) =>
    (SETTING_KEYS as readonly string[]).includes(k) &&
    shape<Stamped>({ at: past, value: text(4000) })(x) && isValidSetting(k as SettingKey, (x as Stamped).value));

  const meta = shape<MetaPart>({
    v: oneOf(SYNC_VERSION), epoch: shape<Epoch>({ at: past, id: text(40, /^[\w-]*$/) }),
    deletedSets: dict(SET_ID, past, 2000),
    solved: dict(DEVICE_ID, dict(DAY, count, 20_000), 200),
    level: orNull(level), settings,
  });

  const chance = { found: count, missed: count };
  const pattern = text(100);
  const words = (max: number) => optional(orNull(text(max)));
  const summary = shape<StoredGameAnalysis["strengths"][number]>({ pattern, count, share: num(0, 1000) });
  const analysis = shape<StoredGameAnalysis>({
    version: optional(int(0, 1000)), platform: oneOf("chesscom", "lichess"), username: text(60, /^[\w-]+$/),
    analyzedAt: (v) => typeof v === "string" && v.length < 40 && past(Date.parse(v)),
    gameCount: count, engineVerified: optional(flag), recommendation: text(2000), positionsChecked: optional(count),
    strengths: list(summary, 200), weaknesses: list(summary, 200),
    motifs: optional(list(shape<{ pattern: string; found: number; missed: number }>({ pattern, ...chance }), 200)),
    phases: optional(dict(/^(opening|middlegame|endgame)$/, shape<{ found: number; missed: number }>(chance), 3)),
    record: optional(shape<{ wins: number; losses: number; draws: number }>({ wins: count, losses: count, draws: count })),
    missedTactics: list(shape<StoredGameAnalysis["missedTactics"][number]>({
      pattern, fen: text(110, FEN), moveNumber: optional(count), bestLine: optional(list(text(5, UCI), 80)),
      evalGap: optional(orNull(num(-1e6, 1e6))), rating: optional(rating), engineVerified: optional(flag),
      playedSan: words(20), bestSan: words(20), gameUrl: optional(orNull(webLink)), timeClass: words(40),
    }), 2000),
  });

  const log = (fields: Check[], shortest = fields.length) => list(
    (v) => Array.isArray(v) && v.length >= shortest && v.length <= fields.length && fields.every((check, i) => check(v[i])), LIMITS.attemptsPerMonth,
  );
  const logs: Record<LogName, Check> = {
    drills: log([past, text(40, /^[A-Za-z\d]+$/), text(20, /^\w+$/), rating, oneOf(0, 1), ms, optional(rating)], 6),
    moments: log([past, text(120, MOMENT_ID), oneOf(0, 1), ms]),
  };

  return { meta, analysis, layout, progress, level, logs };
}

export function isValidLevel(level: unknown, now: number): boolean {
  return checksAt(now, DAY_MS).level(level);
}

function isValidSetting(key: SettingKey, value: string): boolean {
  if (key === "ctt_custom_username") return /^[\w-]{2,30}$/.test(value);
  if (key === "ctt_cct_mode") return ["off", "suggested", "enforced", "true", "false"].includes(value);
  if (key === "ctt_board_theme") return ["classic", "blue", "green", "dark", "purple"].includes(value);
  if (key === "ctt_piece_style") return ["standard", "neo", "alpha"].includes(value);
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { return false; }
  if (!isObject(parsed) || Object.keys(parsed).length > 40) return false;
  if (key === "ctt_daily_target") return int(1, 1000)(parsed.dailyGoal);
  return Object.values(parsed).every((v) => flag(v) || num(-1e6, 1e6)(v) || text(40)(v));
}

/** The entries that would be accepted. One damaged entry must not keep back the rest. */
export function validEntries<N extends LogName>(name: N, entries: Array<Logs[N]>, now: number): Array<Logs[N]> {
  const check = checksAt(now, DAY_MS).logs[name];
  return entries.filter((e) => check([e]) && e[0] > 0);
}

export function settingIsValid(key: SettingKey, value: string): boolean {
  return value.length <= 4000 && isValidSetting(key, value);
}

export const setPart = (half: "layout" | "progress", setId: string): PartKey => `${half}:${setId}`;

/** Splits "layout:speed_1_abc" into its halves; null for "meta", "analysis" and anything invalid. */
export function parseSetPart(key: string): { half: "layout" | "progress"; setId: string } | null {
  const at = key.indexOf(":");
  const half = key.slice(0, at);
  const setId = key.slice(at + 1);
  return (half === "layout" || half === "progress") && SET_ID.test(setId) ? { half, setId } : null;
}

/** The month in UTC, so that every device puts an attempt in the same part. */
export const logPart = (name: LogName, at: number): PartKey => `${name}:${new Date(at).toISOString().slice(0, 7)}`;
/** Which list a part like "drills:2026-12" belongs to; null for every other part. */
export function logOf(key: string): LogName | null {
  const [name, month, ...rest] = key.split(":");
  return rest.length === 0 && /^\d{4}-\d\d$/.test(month ?? "") && (LOG_NAMES as readonly string[]).includes(name) ? name as LogName : null;
}

export function isPartKey(key: string): boolean {
  return key === "meta" || key === "analysis" || logOf(key) !== null || parseSetPart(key) !== null;
}

/**
 * Is this a complete and plausible value for that part? Devices don't look
 * closely at dates: the server has done that, and its clock is the better one.
 */
export function isValidPart(key: string, value: unknown, now: number, ahead = DAY_MS): boolean {
  const checks = checksAt(now, ahead);
  if (key === "meta") return checks.meta(value);
  if (key === "analysis") return checks.analysis(value);
  const log = logOf(key);
  if (log) return checks.logs[log](value) && (value as Array<Logs[LogName]>).every((e) => logPart(log, e[0]) === key);
  const part = parseSetPart(key);
  if (!part) return false;
  if (part.half === "progress") {
    return checks.progress(value) && allDifferent((value as ProgressPart).rows.map((r) => r[0]));
  }
  return checks.layout(value) && allDifferent((value as LayoutPart).puzzles.map((p) => p.id));
}

function allDifferent(ids: string[]): boolean {
  return new Set(ids).size === ids.length;
}

/** Every set needs both halves, and nothing works without "meta". */
export function isCompletePartList(keys: Iterable<string>): boolean {
  const all = new Set(keys);
  if (!all.has("meta")) return false;
  let sets = 0;
  for (const key of all) {
    const part = parseSetPart(key);
    if (!part) continue;
    if (!all.has(setPart(part.half === "layout" ? "progress" : "layout", part.setId))) return false;
    sets++;
  }
  return sets / 2 <= LIMITS.sets;
}
