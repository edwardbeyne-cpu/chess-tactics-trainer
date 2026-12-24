/**
 * Drills: one type of tactic, over and over. Separate from the training sets,
 * which mix all types and bring puzzles back over weeks.
 *
 *   recommend()   which types to drill, from the player's games and sets
 *   drillStats()  rating and accuracy per type, from the drill log
 *   newRound() …  a round of 20, in which a missed puzzle returns until solved
 */

import { loadDrills, type DrillLog } from "@/lib/drill-log";
import type { MotifStat } from "@/lib/game-analysis";
import { applyFirstMove, type WoodpeckerStore } from "@/lib/woodpecker";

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
      { id: "pin", name: "Pin", what: "A piece can't move, because something more valuable stands behind it.", spot: "Look for enemy pieces lined up with their king or queen. Then attack the pinned piece again." },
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
      { id: "smotheredMate", name: "Smothered mate", what: "A knight mates a king surrounded by its own pieces.", spot: "Look for a king in the corner and a knight check on f7 or f2, often after a queen sacrifice next to the king." },
      { id: "doubleCheck", name: "Double check", what: "Two pieces give check at once, so the king has to move.", spot: "Look for a discovered check where the moving piece can give check too." },
      { id: "exposedKing", name: "Exposed king", what: "The king has lost its cover and can be chased.", spot: "Few pawns around the king? Look for checks that bring another piece into the attack." },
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
      { id: "kingsideAttack", name: "Kingside attack", what: "An attack on a king that castled short.", spot: "Look at the pawns in front of the king, h7 and g7 first, and count the pieces that can join in." },
      { id: "queensideAttack", name: "Queenside attack", what: "An attack on a king that castled long.", spot: "Look at a7, b7 and the open c-file, and count the pieces that can join in." },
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

/** What the game analysis calls it → the drill that trains it. Plain checks have no drill of their own. */
const FROM_GAMES: Record<string, string> = {
  "Fork": "fork", "Pin": "pin", "Skewer": "skewer", "Discovered Attacks": "discoveredAttack", "Discovered Checks": "discoveredCheck",
  "Winning Captures": "hangingPiece", "Checkmates": "mateIn2", "Back Rank Mates": "backRankMate", "Smothered Mates": "smotheredMate",
  "Promotion": "advancedPawn", "Quiet Moves": "quietMove",
};

// ── Puzzles ─────────────────────────────────────────────────────────────────

export interface DrillPuzzle {
  id: string;
  fen: string;
  moves: string[];
  rating: number;
  themes: string[];
}

export interface Collection {
  byId: Map<string, DrillPuzzle>;
  byType: Map<string, DrillPuzzle[]>;
}

export function indexPuzzles(lists: Record<string, DrillPuzzle[]>): Collection {
  const byId = new Map(Object.values(lists).flat().map((p) => [p.id, p]));
  const byType = new Map<string, DrillPuzzle[]>(DRILL_TYPES.map((t) => [t.id, []]));
  for (const p of byId.values()) for (const tag of p.themes) byType.get(tag)?.push(p);
  return { byId, byType };
}

let collection: Promise<Collection> | null = null;

/** About 3 MB, so only loaded when the drills are opened. */
export function loadCollection(): Promise<Collection> {
  collection ??= import("@/data/lichess-puzzles").then((m) => indexPuzzles(m.cachedPuzzlesByTheme));
  collection.catch(() => { collection = null; }); // offline: try again next time
  return collection;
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

export interface DrillStats {
  startRating: number;
  rating: number;
  /** First tries only: repeats inside a round are practice. */
  tried: number;
  clean: number;
  /** Clean first tries in the last 30 days. */
  cleanLately: number;
  /** The last 20 first tries. */
  recent: { tried: number; clean: number; medianMs: number | null };
  /** Missed the last time they came up, oldest first. */
  toRepeat: string[];
}

export function drillStats(drills: DrillLog, now = Date.now()): Map<string, DrillStats> {
  const out = new Map<string, DrillStats>();
  const work = new Map<string, { seen: Map<string, number>; open: Set<string>; tries: Array<{ clean: boolean; ms: number }> }>();
  for (const [at, type, id, rating, clean, ms] of [...drills.log].sort((a, b) => a[0] - b[0])) {
    const startRating = drills.start[type]?.[1] ?? rating;
    let s = out.get(type);
    let w = work.get(type);
    if (!s || !w) {
      s = { startRating, rating: startRating, tried: 0, clean: 0, cleanLately: 0, recent: { tried: 0, clean: 0, medianMs: null }, toRepeat: [] };
      w = { seen: new Map(), open: new Set(), tries: [] };
      out.set(type, s);
      work.set(type, w);
    }
    if (at - (w.seen.get(id) ?? -Infinity) > FORGOTTEN_AFTER_MS) {
      const k = s.tried < 10 ? 40 : s.tried < 30 ? 24 : 16;
      s.rating += k * (clean - 1 / (1 + 10 ** ((rating - s.rating) / 400)));
      s.tried++;
      s.clean += clean;
      if (clean && now - at < FORGOTTEN_AFTER_MS) s.cleanLately++;
      w.tries.push({ clean: clean === 1, ms });
    }
    w.seen.set(id, at);
    w.open.delete(id);
    if (!clean) w.open.add(id);
  }
  for (const [type, s] of out) {
    const { open, tries } = work.get(type)!;
    const recent = tries.slice(-RECENT);
    const times = recent.filter((t) => t.clean).map((t) => t.ms).sort((a, b) => a - b);
    s.rating = Math.round(s.rating);
    s.recent = { tried: recent.length, clean: times.length, medianMs: times.length ? times[Math.floor(times.length / 2)] : null };
    s.toRepeat = [...open];
  }
  return out;
}

// ── What to drill ───────────────────────────────────────────────────────────

export interface Tally { tried: number; missed: number }

export interface Evidence {
  /** Chances in the player's own games. */
  games: Tally | null;
  /** First tries in the training sets. */
  sets: Tally | null;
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
export function findings(motifs: MotifStat[], store: WoodpeckerStore, puzzles: Collection): Findings {
  const byType = new Map<string, Evidence>(DRILL_TYPES.map((t) => [t.id, { games: null, sets: null }]));
  const gamesAll = { tried: 0, missed: 0 };
  const setsAll = { tried: 0, missed: 0 };
  const add = (tally: Tally, tried: number, missed: number): Tally => { tally.tried += tried; tally.missed += missed; return tally; };

  for (const m of motifs) {
    add(gamesAll, m.found + m.missed, m.missed);
    const e = byType.get(FROM_GAMES[m.pattern] ?? "");
    if (e && m.found + m.missed > 0) e.games = add(e.games ?? { tried: 0, missed: 0 }, m.found + m.missed, m.missed);
  }
  for (const set of store.sets) {
    // Calculation puzzles are meant to be too hard, so a miss there says little.
    if (set.kind !== "speed") continue;
    for (const p of set.puzzles) {
      if (p.attempts === 0 || p.source !== "lichess") continue;
      const missed = (p.firstTry ?? p.solves === p.attempts) ? 0 : 1;
      add(setsAll, 1, missed);
      for (const tag of puzzles.byId.get(p.id)?.themes ?? [p.theme]) {
        const e = byType.get(tag);
        if (e) e.sets = add(e.sets ?? { tried: 0, missed: 0 }, 1, missed);
      }
    }
  }
  return { byType, gamesAll, setsAll };
}

/** The miss rate, pulled toward the player's average while there are few tries. */
const steadyRate = (t: Tally, all: Tally, weight: number) => (t.missed + weight * (all.missed / Math.max(1, all.tried))) / (t.tried + weight);

/**
 * The types to drill first. In games it counts what was missed most. In the
 * sets it counts what goes wrong more than the player's average, because there
 * the common tactics would always win. Types drilled lately make room.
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
    if (score === 0) continue;
    out.push({ type, games, sets, score: score * (1 - Math.min(0.8, (stats.get(type.id)?.cleanLately ?? 0) / 50)) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, max);
}

// ── A round ─────────────────────────────────────────────────────────────────

export const ROUND_SIZE = 20;
/** Misses from earlier rounds that open a new one. */
const CARRY_OVER = 5;
/** Other puzzles before a missed one returns: long enough to have to find it again. */
const REPEAT_AFTER = 3;
/** Then it waits for the next round instead. */
const MAX_TRIES = 4;
/** Aim for about three out of four right: hard enough to learn from, easy enough to repeat a lot. */
const EASIEST = 300;
const HARDEST = 50;

export interface Round {
  type: string;
  size: number;
  /** Earlier misses still to be served. */
  carry: string[];
  /** Puzzles done in this round, with the first result of each. */
  first: Array<{ id: string; clean: boolean; ms: number }>;
  /** Missed in this round. Each returns once `turn` has reached `from`. */
  again: Array<{ id: string; from: number; tries: number }>;
  turn: number;
  /** Skipped: not again in this round. */
  skipped: string[];
  ratingBefore: number;
}

export function newRound(type: string, stats: DrillStats | undefined, level: number, puzzles: Collection): Round {
  return {
    type, size: ROUND_SIZE, turn: 0, first: [], again: [], skipped: [],
    carry: (stats?.toRepeat ?? []).filter((id) => puzzles.byId.has(id)).slice(0, CARRY_OVER),
    ratingBefore: stats?.rating ?? level,
  };
}

/**
 * The next puzzle, or null when the round is over. `busy` are the puzzles of
 * the training sets: those are never used here.
 */
export function nextInRound(
  round: Round, puzzles: Collection, rating: number, busy: Set<string>, drills = loadDrills(), random = Math.random
): DrillPuzzle | null {
  const waiting = round.again.find((a) => a.from <= round.turn) ?? (round.first.length >= round.size ? round.again[0] : undefined);
  if (waiting) return puzzles.byId.get(waiting.id) ?? null;
  if (round.first.length >= round.size) return null;
  const carried = round.carry.find((id) => !round.first.some((f) => f.id === id) && !round.skipped.includes(id));
  if (carried) return puzzles.byId.get(carried) ?? null;

  const out = new Set([...round.first.map((f) => f.id), ...round.skipped, ...busy]);
  const free = (puzzles.byType.get(round.type) ?? []).filter((p) => !out.has(p.id));
  const lastAt = new Map(drills.log.map((e) => [e[2], e[0]]));
  const fresh = free.filter((p) => !lastAt.has(p.id));
  if (fresh.length > 0) return pickNear(fresh, rating, random);
  // Every puzzle of this type has been drilled: the longest ago comes first.
  const oldest = free.sort((a, b) => lastAt.get(a.id)! - lastAt.get(b.id)!).slice(0, Math.max(1, Math.ceil(free.length / 4)));
  return oldest.length > 0 ? pickNear(oldest, rating, random) : round.again.length > 0 ? puzzles.byId.get(round.again[0].id) ?? null : null;
}

/** A random one a little below the rating; if there is none, one of the closest. */
function pickNear(list: DrillPuzzle[], rating: number, random: () => number): DrillPuzzle {
  const near = list.filter((p) => p.rating >= rating - EASIEST && p.rating <= rating - HARDEST);
  const from = near.length > 0 ? near
    : [...list].sort((a, b) => Math.abs(a.rating - rating + HARDEST) - Math.abs(b.rating - rating + HARDEST)).slice(0, 5);
  return from[Math.floor(random() * from.length)];
}

export function afterResult(round: Round, id: string, clean: boolean, ms: number): Round {
  const turn = round.turn + 1;
  const before = round.again.find((a) => a.id === id);
  const tries = (before?.tries ?? 0) + 1;
  const again = round.again.filter((a) => a.id !== id);
  if (!clean && tries < MAX_TRIES) again.push({ id, from: turn + REPEAT_AFTER, tries });
  const first = round.first.some((f) => f.id === id) ? round.first : [...round.first, { id, clean, ms }];
  return { ...round, turn, again, first };
}

export function afterSkip(round: Round, id: string): Round {
  return { ...round, skipped: [...round.skipped, id], again: round.again.filter((a) => a.id !== id) };
}
