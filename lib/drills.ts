/**
 * Drills: one type of tactic, over and over. Separate from the training sets,
 * which mix all types and bring puzzles back over weeks.
 *
 *   recommend()   which types to drill, from the player's games and sets
 *   drillStats()  rating and accuracy per type, from the drill log
 *   newRound() …  a round of 20
 *
 * A missed puzzle does not come back in the same round: that would only test a
 * fresh memory. It goes on the list of its type and can be tried again after 3
 * days. Practising or studying it in between starts the 3 days over.
 */

import { loadDrills, type DrillLog } from "@/lib/drill-log";
import type { MissedTactic, MotifStat } from "@/lib/game-analysis";
import { studiedAt } from "@/lib/study-log";
import { applyFirstMove, dayStart, MISSED_WAIT_DAYS, type WoodpeckerStore } from "@/lib/woodpecker";

// ── Types ───────────────────────────────────────────────────────────────────

export interface DrillType {
  /** Also the tag in the puzzle collection. */
  id: string;
  name: string;
  what: string;
  /** What to look for on the board. */
  spot: string;
}

export const DRILL_GROUPS: Array<{ name: string; types: DrillType[] }> = [
  {
    name: "Winning material",
    types: [
      { id: "fork", name: "Fork", what: "One piece attacks two targets at once, and only one can be saved.", spot: "Look for squares where a knight, queen or pawn would hit two loose pieces, or a piece and the king." },
      { id: "pin", name: "Pin", what: "A piece can't move, because something more valuable stands behind it.", spot: "Look for enemy pieces lined up with their king or queen. Attack the pinned piece again, or use a square it can no longer guard." },
      { id: "skewer", name: "Skewer", what: "A valuable piece is attacked and has to move, and the piece behind it falls.", spot: "Look for a king or queen with another piece behind it on the same line." },
      { id: "xRayAttack", name: "X-ray", what: "A piece attacks or defends through another piece.", spot: "Follow your rook, bishop and queen lines past the first piece. What stands behind it?" },
      { id: "discoveredAttack", name: "Discovered attack", what: "One piece moves away and uncovers an attack by the piece behind it.", spot: "Look for your own piece standing in front of your rook, bishop or queen. Where could it move with a threat of its own?" },
      { id: "discoveredCheck", name: "Discovered check", what: "The uncovered attack is a check, so the piece that moved can take almost anything.", spot: "Look for your own piece between your rook, bishop or queen and the enemy king." },
      { id: "hangingPiece", name: "Hanging piece", what: "A piece is undefended, or defended too few times, and can simply be taken.", spot: "Before anything else, count attackers and defenders of every enemy piece." },
      { id: "trappedPiece", name: "Trapped piece", what: "A piece has no safe square left, so it can be won.", spot: "Look for enemy pieces with few squares: bishops on the edge, knights in corners, a queen deep in your camp." },
    ],
  },
  {
    name: "Checkmates",
    types: [
      { id: "mateIn1", name: "Mate in 1", what: "Checkmate with one move.", spot: "Go through every check. For each one: can the king move, can it be blocked, can the piece be taken?" },
      { id: "mateIn2", name: "Mate in 2", what: "Checkmate in two moves.", spot: "Start with checks that leave only one answer, then look for the mate behind it." },
      { id: "mateIn3", name: "Mate in 3", what: "Checkmate in three moves.", spot: "Find the king's escape squares first. Forcing moves that take them away usually lead to mate." },
      { id: "backRankMate", name: "Back-rank mate", what: "A rook or queen mates a king shut in by its own pawns.", spot: "No air for the king? Look for a way to remove or lure away the piece guarding the back rank." },
      { id: "smotheredMate", name: "Smothered mate", what: "A knight mates a king surrounded by its own pieces.", spot: "Look for a king without a free square around it, and a knight that can give check. In the corner it often works after a queen sacrifice." },
      { id: "doubleCheck", name: "Double check", what: "Two pieces give check at once, so the king has to move.", spot: "Look for a discovered check where the moving piece can give check too." },
    ],
  },
  {
    name: "Breaking the defence",
    types: [
      { id: "capturingDefender", name: "Removing the defender", what: "The piece that guards something important is taken.", spot: "For every target ask what defends it, and whether you can take that defender." },
      { id: "deflection", name: "Deflection", what: "A defender is forced away from its job.", spot: "Look for a piece doing two jobs, then make it do one of them." },
      { id: "attraction", name: "Decoy", what: "A piece, often the king, is lured to a bad square.", spot: "Ask which square you wish the enemy king or queen stood on, then look for a sacrifice there." },
      { id: "interference", name: "Interference", what: "A move cuts the line between two enemy pieces.", spot: "Look for the square where the enemy's defending lines cross." },
      { id: "clearance", name: "Clearance", what: "A piece gets out of the way, so another can use its square or line.", spot: "See a great move that your own piece blocks? Move that piece with a threat." },
      { id: "intermezzo", name: "In-between move", what: "Instead of the expected recapture, a stronger threat comes first.", spot: "Before you take back, look for a check or a bigger threat." },
      { id: "sacrifice", name: "Sacrifice", what: "Material is given up for something worth more.", spot: "Look at captures and checks that seem to lose a piece. What happens after it is taken?" },
    ],
  },
  {
    name: "Attack, defence and pawns",
    types: [
      { id: "kingsideAttack", name: "Kingside attack", what: "An attack on a king that castled short.", spot: "Look at the g- and h-pawns in front of the king, and count the pieces that can join in." },
      { id: "queensideAttack", name: "Queenside attack", what: "An attack on a king that castled long.", spot: "Look at the a- and b-pawns and the open c-file, and count the pieces that can join in." },
      { id: "exposedKing", name: "Exposed king", what: "The king has lost its cover and can be chased.", spot: "Few pawns around the king? Go through the checks. Look for one that also wins a piece, or brings another piece into the attack." },
      { id: "advancedPawn", name: "Advanced pawn", what: "A pawn close to promotion decides the game.", spot: "Look for ways to clear or guard the promotion square." },
      { id: "quietMove", name: "Quiet move", what: "The best move is no check and no capture, but the threat can't be stopped.", spot: "Out of checks and captures? Look for a move that threatens mate or takes the last escape square." },
      { id: "defensiveMove", name: "Defence", what: "One precise move holds the position or keeps an advantage.", spot: "Name the threat first. Then look for the move that stops it and does something else too." },
      { id: "zugzwang", name: "Zugzwang", what: "Any move the opponent makes loses something.", spot: "Mostly in endgames: look for a waiting move that keeps everything covered." },
    ],
  },
];

export const DRILL_TYPES: DrillType[] = DRILL_GROUPS.flatMap((g) => g.types);

export function drillType(id: string | null): DrillType | null {
  return DRILL_TYPES.find((t) => t.id === id) ?? null;
}

/**
 * What the game analysis calls it → the drill that trains it. "Checks" and
 * "Quiet Moves" are left out: they mean that no tactic was recognised.
 */
const FROM_GAMES: Record<string, string> = {
  "Fork": "fork", "Pin": "pin", "Skewer": "skewer", "Discovered Attacks": "discoveredAttack", "Discovered Checks": "discoveredCheck",
  "Winning Captures": "hangingPiece", "Back Rank Mates": "backRankMate", "Smothered Mates": "smotheredMate", "Promotion": "advancedPawn",
};

/** Mates of every length share one label, so the drill is picked by the ones that were missed. */
function mateDrill(missed: MissedTactic[]): string {
  const moves = missed.filter((m) => m.pattern === "Checkmates").map((m) => Math.ceil((m.bestLine?.length ?? 3) / 2)).sort((a, b) => a - b);
  return `mateIn${Math.min(3, moves[Math.floor(moves.length / 2)] ?? 2)}`;
}

// ── Puzzles ─────────────────────────────────────────────────────────────────

export interface DrillPuzzle {
  id: string;
  fen: string;
  moves: string[];
  rating: number;
  themes: string[];
}

/** The puzzles of one type, by id. */
export type Pool = Map<string, DrillPuzzle>;

/** As stored in public/drills/<type>.json: id, position, moves, rating, tags. Made by scripts/update-puzzles.sh. */
export type DrillRow = [id: string, fen: string, moves: string, rating: number, tags: string];

export function toPool(rows: DrillRow[]): Pool {
  return new Map(rows.map(([id, fen, moves, rating, tags]) => [id, { id, fen, moves: moves.split(" "), rating, themes: tags.split(" ") }]));
}

const pools = new Map<string, Promise<Pool>>();

export function loadPool(type: string): Promise<Pool> {
  const loading = pools.get(type) ?? fetch(`/drills/${type}.json`).then(async (answer) => {
    if (!answer.ok) throw new Error(`drill puzzles: ${answer.status}`);
    return toPool((await answer.json()) as DrillRow[]);
  });
  pools.set(type, loading);
  loading.catch(() => pools.delete(type)); // offline: try again next time
  return loading;
}

/** Puzzle id → all its tags. The training sets only store one of them. */
export type Tags = Map<string, string[]>;

let tags: Promise<Tags> | null = null;

/** Reads the collection the training sets are made from: about 3 MB, so only when it is needed. */
export function loadTags(): Promise<Tags> {
  tags ??= import("@/data/lichess-puzzles").then((m) => new Map(Object.values(m.cachedPuzzlesByTheme).flat().map((p) => [p.id, p.themes])));
  tags.catch(() => { tags = null; });
  return tags;
}

/** The position to solve: after the opponent's move that starts the puzzle. */
export function toSolve(p: DrillPuzzle): { fen: string; solution: string[] } | null {
  return applyFirstMove(p.fen, p.moves);
}

// ── Results per type ────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;
/** After this long a puzzle is as good as new, so solving it again says something. */
const FORGOTTEN_AFTER_MS = 30 * DAY_MS;
const RECENT = 20;

export interface MissedDrill {
  id: string;
  rating: number;
  misses: number;
  /** The last try. */
  lastAt: number;
  /** When it can be tried again. */
  dueAt: number;
}

export interface DrillStats {
  startRating: number;
  rating: number;
  /** First tries only, and those after a month. */
  tried: number;
  clean: number;
  /** Every attempt in the last 30 days, repeats included. */
  lately: number;
  /** The last 20 first tries. */
  recent: { tried: number; clean: number; medianMs: number | null };
  /** Missed, and not yet solved after the wait: soonest first, then the most missed. */
  missed: MissedDrill[];
  /** Missed once, and solved after the wait. */
  gotBack: number;
}

export function drillStats(drills: DrillLog, now = Date.now(), studied = studiedAt()): Map<string, DrillStats> {
  const out = new Map<string, DrillStats>();
  const work = new Map<string, {
    seen: Map<string, number>; tries: Array<{ clean: boolean; ms: number }>;
    /** Every puzzle that was ever missed. The wait counts from `since`; null once it was solved after it. */
    missed: Map<string, { rating: number; misses: number; since: number | null }>;
  }>();
  for (const [at, type, id, rating, clean, ms, startRating = rating] of [...drills.log].sort((a, b) => a[0] - b[0])) {
    let s = out.get(type);
    let w = work.get(type);
    if (!s || !w) {
      s = { startRating, rating: startRating, tried: 0, clean: 0, lately: 0, recent: { tried: 0, clean: 0, medianMs: null }, missed: [], gotBack: 0 };
      w = { seen: new Map(), tries: [], missed: new Map() };
      out.set(type, s);
      work.set(type, w);
    }
    if (at - (w.seen.get(id) ?? -Infinity) > FORGOTTEN_AFTER_MS) {
      const k = s.tried < 10 ? 40 : s.tried < 30 ? 24 : 16;
      s.rating += k * (clean - 1 / (1 + 10 ** ((rating - s.rating) / 400)));
      s.tried++;
      s.clean += clean;
      w.tries.push({ clean: clean === 1, ms });
    }
    if (now - at < FORGOTTEN_AFTER_MS) s.lately++;
    w.seen.set(id, at);
    const m = w.missed.get(id);
    // Too soon: practice, right or wrong. Rounds used to repeat a missed puzzle at once.
    if (m && m.since !== null && at < dayStart(MISSED_WAIT_DAYS, m.since)) m.since = at;
    else if (!clean) w.missed.set(id, { rating, misses: (m?.misses ?? 0) + 1, since: at });
    else if (m) m.since = null;
  }
  for (const [type, s] of out) {
    const { missed, tries } = work.get(type)!;
    const recent = tries.slice(-RECENT);
    const times = recent.filter((t) => t.clean).map((t) => t.ms).sort((a, b) => a - b);
    s.rating = Math.round(s.rating);
    s.recent = { tried: recent.length, clean: times.length, medianMs: times.length ? times[Math.floor(times.length / 2)] : null };
    for (const [id, m] of missed) {
      if (m.since === null) s.gotBack++;
      else s.missed.push({ id, rating: m.rating, misses: m.misses, lastAt: m.since, dueAt: dayStart(MISSED_WAIT_DAYS, Math.max(m.since, studied.get(id) ?? 0)) });
    }
    s.missed.sort((a, b) => a.dueAt - b.dueAt || b.misses - a.misses);
  }
  return out;
}

// ── What to drill ───────────────────────────────────────────────────────────

export interface Tally { tried: number; missed: number }

export interface Evidence {
  /** Chances in the player's own games. `mates`: checkmates of any length, not only this one. */
  games: (Tally & { mates?: boolean }) | null;
  /** First tries in the training sets. */
  sets: Tally | null;
  /** Set when this type's drill rating is well below the average of the others. */
  drills?: { rating: number; others: number } | null;
}

export interface Recommendation extends Evidence {
  type: DrillType;
  score: number;
}

export interface Findings {
  byType: Map<string, Evidence>;
  gamesAll: Tally;
  setsAll: Tally;
}

/** What the games and the training sets say about each type. */
export function findings(games: { motifs?: MotifStat[]; missedTactics: MissedTactic[] } | null, store: WoodpeckerStore, tagsOf: Tags): Findings {
  const byType = new Map<string, Evidence>(DRILL_TYPES.map((t) => [t.id, { games: null, sets: null }]));
  const gamesAll = { tried: 0, missed: 0 };
  const setsAll = { tried: 0, missed: 0 };
  const add = (tally: Tally, tried: number, missed: number): Tally => { tally.tried += tried; tally.missed += missed; return tally; };

  for (const m of games?.motifs ?? []) {
    if (m.found + m.missed === 0) continue;
    add(gamesAll, m.found + m.missed, m.missed);
    const mates = m.pattern === "Checkmates";
    const e = byType.get(mates ? mateDrill(games!.missedTactics) : FROM_GAMES[m.pattern] ?? "");
    if (e) e.games = { tried: m.found + m.missed, missed: m.missed, ...(mates && { mates }) };
  }
  for (const set of store.sets) {
    // Calculation puzzles are meant to be too hard, so a miss there says little.
    if (set.kind !== "speed") continue;
    for (const p of set.puzzles) {
      if (p.attempts === 0 || p.source !== "lichess") continue;
      const missed = (p.firstTry ?? p.solves === p.attempts) ? 0 : 1;
      add(setsAll, 1, missed);
      for (const tag of tagsOf.get(p.id) ?? [p.theme]) {
        const e = byType.get(tag);
        if (e) e.sets = add(e.sets ?? { tried: 0, missed: 0 }, 1, missed);
      }
    }
  }
  return { byType, gamesAll, setsAll };
}

/** The miss rate, pulled toward the player's average while there are few tries. */
const steadyRate = (t: Tally, all: Tally, weight: number) => (t.missed + weight * (all.missed / Math.max(1, all.tried))) / (t.tried + weight);

/** Enough first tries for a drill rating to mean something, and a gap that is more than chance. */
const DRILLED_ENOUGH = 15;
const WELL_BELOW = 100;

/** Compares a type's drill rating with the other types that were drilled enough. */
function drillGap(id: string, stats: Map<string, DrillStats>): Evidence["drills"] {
  const own = stats.get(id);
  // The log also has the exercises of the Defend page (lib/defend.ts). Those are no drills.
  const others = [...stats].filter(([type, s]) => type !== id && drillType(type) && s.tried >= DRILLED_ENOUGH).map(([, s]) => s.rating);
  if (!own || own.tried < DRILLED_ENOUGH || others.length < 2) return null;
  const average = Math.round(others.reduce((a, b) => a + b, 0) / others.length);
  return average - own.rating >= WELL_BELOW ? { rating: own.rating, others: average } : null;
}

/**
 * The types to drill first. In games it counts what was missed most. In the
 * sets and drills it counts what goes worse than the player's average, because
 * there the common tactics would always win. Whatever was drilled lately makes
 * room for the next one.
 */
export function recommend(f: Findings, stats: Map<string, DrillStats>, max = 3): Recommendation[] {
  const out: Recommendation[] = [];
  for (const type of DRILL_TYPES) {
    const { games, sets } = f.byType.get(type.id)!;
    let score = 0;
    // The root keeps the count in charge; the rate only settles close calls.
    if (games && games.missed >= 2) score += games.missed * Math.sqrt(steadyRate(games, f.gamesAll, 3));
    if (sets && sets.tried >= 6) {
      const extra = sets.missed - sets.tried * (f.setsAll.missed / Math.max(1, f.setsAll.tried));
      if (extra >= 1) score += extra;
    }
    const drills = drillGap(type.id, stats);
    if (drills) score += (drills.others - drills.rating) / 50;
    if (score === 0) continue;
    out.push({ type, games, sets, drills, score: score / (1 + (stats.get(type.id)?.lately ?? 0) / ROUND_SIZE) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, max);
}

// ── A round ─────────────────────────────────────────────────────────────────

export const ROUND_SIZE = 20;
/** The part of a new round that can be missed puzzles whose wait is over. They come first. */
const CARRY_OVER = 1 / 4;
/** Aim for about three out of four right: hard enough to learn from, easy enough to repeat a lot. */
const BEST_FIT = [-300, -50] as const;
/** Still useful. Puzzles in here are repeated before the drill turns to ones that are far too easy or hard. */
const GOOD_FIT = [-400, 50] as const;

export interface Round {
  type: string;
  size: number;
  /** Missed earlier, and ready to be tried again. */
  carry: string[];
  /** Nothing but those. */
  onlyMissed: boolean;
  /** Puzzles done in this round, with the result of each. */
  first: Array<{ id: string; clean: boolean; ms: number; /** missed in an earlier round */ earlier?: boolean }>;
  /** Skipped: not again in this round. */
  skipped: string[];
  ratingBefore: number;
}

/** Missed puzzles that have waited long enough. */
export const readyMissed = (stats: DrillStats | undefined, now = Date.now()): MissedDrill[] => (stats?.missed ?? []).filter((m) => m.dueAt <= now);

/** What choosing the next one looks at. Any map of puzzles or positions with these works. */
interface Rated { id: string; rating: number }

export function newRound(type: string, stats: DrillStats | undefined, level: number, pool: Map<string, Rated>, onlyMissed = false, size = ROUND_SIZE): Round {
  const ready = readyMissed(stats).map((m) => m.id).filter((id) => pool.has(id));
  return {
    type, onlyMissed, first: [], skipped: [],
    size: onlyMissed ? ready.length : size,
    carry: onlyMissed ? ready : ready.slice(0, Math.ceil(size * CARRY_OVER)),
    ratingBefore: stats?.rating ?? level,
  };
}

/**
 * The next puzzle, or null when the round is over. `busy` are the puzzles of
 * the training sets: those are never used here. Among new ones that fit, one
 * with twice the `weight` comes up twice as often.
 */
export function nextInRound<P extends Rated>(
  round: Round, pool: Map<string, P>, rating: number, busy: Set<string>, drills = loadDrills(), random = Math.random, weight: (p: P) => number = () => 1
): P | null {
  if (round.first.length >= round.size) return null;
  const carried = round.carry.find((id) => !round.first.some((f) => f.id === id) && !round.skipped.includes(id));
  if (carried) return pool.get(carried) ?? null;
  if (round.onlyMissed) return null;

  const missed = drillStats(drills).get(round.type)?.missed ?? [];
  const out = new Set([...round.first.map((f) => f.id), ...round.skipped, ...missed.map((m) => m.id), ...busy]);
  const lastAt = new Map(drills.log.map((e) => [e[2], e[0]]));
  const free = [...pool.values()].filter((p) => !out.has(p.id));
  const within = ([from, to]: readonly [number, number]) => (p: P) => p.rating >= rating + from && p.rating <= rating + to;
  const fresh = free.filter((p) => !lastAt.has(p.id));
  const any = (list: P[]) => list[Math.floor(random() * list.length)];

  for (const fit of [BEST_FIT, GOOD_FIT]) {
    const list = fresh.filter(within(fit));
    let at = random() * list.reduce((sum, p) => sum + weight(p), 0);
    if (list.length > 0) return list.find((p) => (at -= weight(p)) < 0) ?? list.at(-1)!;
  }
  // All fitting ones were drilled: take them again, the longest ago first.
  const again = free.filter(within(GOOD_FIT)).sort((a, b) => lastAt.get(a.id)! - lastAt.get(b.id)!);
  if (again.length > 0) return any(again.slice(0, Math.ceil(again.length / 4)));
  const nearest = (fresh.length > 0 ? fresh : free).sort((a, b) => Math.abs(a.rating - rating) - Math.abs(b.rating - rating)).slice(0, 5);
  return nearest.length > 0 ? any(nearest) : null;
}

/** Puzzles that fit the rating, to warn when a type has only a few. */
export function fitting(pool: Pool, rating: number): number {
  return [...pool.values()].filter((p) => p.rating >= rating + GOOD_FIT[0] && p.rating <= rating + GOOD_FIT[1]).length;
}

export function afterResult<R extends Round>(round: R, id: string, clean: boolean, ms: number): R {
  if (round.first.some((f) => f.id === id)) return round;
  return { ...round, first: [...round.first, { id, clean, ms, ...(round.carry.includes(id) && { earlier: true }) }] };
}

export function afterSkip<R extends Round>(round: R, id: string): R {
  return { ...round, skipped: [...round.skipped, id] };
}
