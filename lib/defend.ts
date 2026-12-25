/**
 * Defend: seeing what the opponent is up to, and not blundering. The positions
 * are Lichess puzzles one move earlier, seen from the side that went wrong.
 *
 *   loadPositions()   the positions of an exercise, from public/defend/
 *   newDefendRound()  a round of 10, nextPosition() the next one in it
 *   isRight()         judges a move, with the engine when it isn't on the list
 *
 * Results go into the drill log (lib/drill-log.ts) under the ids of the two
 * exercises. Ratings, accuracy and the Missed lists come out of drillStats().
 */

import { Chess } from "chess.js";
import { loadDrills, type DrillLog } from "@/lib/drill-log";
import { drillType, newRound, nextInRound, type DrillStats, type Round } from "@/lib/drills";
import { after, inWords, NEARLY } from "@/lib/moments";

// ── Exercises ───────────────────────────────────────────────────────────────

/** What is going on: a threat to stop, something to win, or nothing special. */
export type Kind = "threat" | "win" | "quiet";

export interface Exercise {
  /** Also the type in the drill log, so it must never change. */
  id: "defend" | "whatsGoingOn";
  name: string;
  what: string;
  /** How a round goes. */
  how: string;
  kinds: Kind[];
}

export const EXERCISES: Exercise[] = [
  {
    id: "defend", name: "Stop the threat", kinds: ["threat"],
    what: "Your opponent threatens something in every position. See it before it happens.",
    how: "First play the move your opponent is threatening. Then find a move that stops it.",
  },
  {
    id: "whatsGoingOn", name: "What's going on here?", kinds: ["threat", "win", "quiet"],
    what: "Sometimes there is a threat to stop, sometimes something to win, and sometimes nothing special. As in a real game, nobody tells you which.",
    how: "First say what is going on. Then play a move that fits.",
  },
];

export const exerciseOf = (id: string | null): Exercise | null => EXERCISES.find((e) => e.id === id) ?? null;

/** Seeing it from the other side is harder than solving the puzzle, so the ratings start below the puzzle level. */
export const startRating = (level: number) => level - 100;

// ── Positions ───────────────────────────────────────────────────────────────

/** The player is always the side to move. Moves are UCI. */
export interface Position {
  id: string;
  kind: Kind;
  fen: string;
  rating: number;
  /** The drill type of the tactic, if it has a name. */
  tag: string;
  /** What the opponent would do if the player passed, starting with the threat. Empty when there is none. */
  threat: string[];
  /** The moves known to be right, best first. */
  good: string[];
  /** How it goes on, starting with the best move. */
  best: string[];
  /** The win chance in percent with the best move, and when the threat is ignored. */
  chance: number | null;
  passed: number | null;
  /** What was played in the game this comes from, and how it was punished. */
  mistake: string | null;
  punish: string[];
}

export type Pool = Map<string, Position>;

/** The rows of public/defend/<kind>.json, made by scripts/build-defend.mjs. */
export interface Rows {
  threat: [id: string, fen: string, rating: number, tag: string, threat: string, good: string, best: string, chance: number, passed: number, mistake: string, punish: string];
  win: [id: string, fen: string, rating: number, tag: string, solution: string];
  quiet: [id: string, fen: string, rating: number, best: string, chance: number, mistake: string, punish: string];
}

const line = (text: string) => text.split(" ").filter(Boolean);

const READ: { [K in Kind]: (row: Rows[K]) => Position } = {
  threat: ([id, fen, rating, tag, threat, good, best, chance, passed, mistake, punish]) => ({
    id, kind: "threat", fen, rating, tag, threat: line(threat), good: line(good), best: [line(good)[0], ...line(best)], chance, passed, mistake, punish: line(punish),
  }),
  win: ([id, fen, rating, tag, solution]) => ({
    id, kind: "win", fen, rating, tag, threat: [], good: line(solution).slice(0, 1), best: line(solution), chance: null, passed: null, mistake: null, punish: [],
  }),
  quiet: ([id, fen, rating, best, chance, mistake, punish]) => ({
    id, kind: "quiet", fen, rating, tag: "", threat: [], good: line(best).slice(0, 1), best: line(best), chance, passed: null, mistake, punish: line(punish),
  }),
};

export const readRows = <K extends Kind>(kind: K, rows: Rows[K][]): Position[] => rows.map((row) => READ[kind](row));

/** The log only knows the id, so an id can stand for one position only. */
export function toPool(positions: Position[]): Pool {
  const pool: Pool = new Map();
  for (const p of positions) if (!pool.has(p.id)) pool.set(p.id, p);
  return pool;
}

const files = new Map<Kind, Promise<Position[]>>();

function loadFile(kind: Kind): Promise<Position[]> {
  const loading = files.get(kind) ?? fetch(`/defend/${kind}.json`).then(async (answer) => {
    if (!answer.ok) throw new Error(`defend positions: ${answer.status}`);
    return readRows(kind, await answer.json());
  });
  files.set(kind, loading);
  loading.catch(() => files.delete(kind)); // offline: try again next time
  return loading;
}

export async function loadPositions(exercise: Exercise): Promise<Pool> {
  return toPool((await Promise.all(exercise.kinds.map(loadFile))).flat());
}

/** The same position with the opponent to move, as if the player had passed. */
export function passTurn(fen: string): string {
  const [board, turn, castling, , , number] = fen.split(" ");
  return [board, turn === "w" ? "b" : "w", castling, "-", "0", turn === "w" ? number : Number(number) + 1].join(" ");
}

/**
 * Whether the board can show it and the question is fair. In check there is
 * always something to stop, which would give the answer away.
 */
export function isPlayable(p: Position): boolean {
  try {
    const c = new Chess(p.fen);
    return !c.inCheck() && !c.isGameOver() && p.good.length > 0 && after(p.fen, p.good[0]) !== null
      && (p.kind !== "threat" || after(passTurn(p.fen), p.threat[0]) !== null);
  } catch {
    return false;
  }
}

// ── A round ─────────────────────────────────────────────────────────────────

export const DEFEND_ROUND = 10;

export interface DefendRound extends Round {
  /** What the new positions of this round are, in order. */
  plan: Kind[];
}

function shuffled<T>(list: T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Half threats, a quarter wins, a quarter quiet, counting the ones that come back in this round. */
function plan(size: number, back: Kind[], random: () => number): Kind[] {
  const spare = random() < 0.5 ? "win" : "quiet"; // 10 can't be split in four
  const mix: Kind[] = [...Array<Kind>(Math.ceil(size / 2)).fill("threat"), ...Array<Kind>(Math.floor(size / 4)).fill("win"), ...Array<Kind>(Math.floor(size / 4)).fill("quiet"), spare].slice(0, size) as Kind[];
  for (const kind of back) {
    const i = mix.lastIndexOf(kind);
    if (i >= 0) mix.splice(i, 1);
  }
  return shuffled(mix, random).slice(0, size - back.length);
}

export function newDefendRound(exercise: Exercise, stats: DrillStats | undefined, level: number, pool: Pool, onlyMissed = false, random = Math.random): DefendRound {
  const round = newRound(exercise.id, stats, startRating(level), pool, onlyMissed, DEFEND_ROUND);
  const back = round.carry.map((id) => pool.get(id)!.kind);
  return { ...round, plan: exercise.kinds.length === 1 || onlyMissed ? [] : plan(round.size, back, random) };
}

/** The next position, or null when the round is over. `busy` are the puzzles of the training sets. */
export function nextPosition(round: DefendRound, pool: Pool, rating: number, busy: Set<string>, drills: DrillLog = loadDrills(), random = Math.random): Position | null {
  const gone = new Set([...round.first.map((f) => f.id), ...round.skipped]);
  const kind = round.plan[round.first.filter((f) => !f.earlier).length];
  if (kind && !round.carry.some((id) => !gone.has(id))) {
    const next = nextInRound(round, new Map([...pool].filter(([, p]) => p.kind === kind)), rating, busy, drills, random);
    if (next) return next;
  }
  return nextInRound(round, pool, rating, busy, drills, random);
}

// ── Judging ─────────────────────────────────────────────────────────────────

/** A move that costs less than this, in points of win chance, holds the position. */
export const HOLDS = 10;
/** A threat is a real one when it costs this much. */
const REAL_THREAT = 20;

export interface Question {
  /** With the side to move that the player moves for. */
  fen: string;
  /** Right without asking the engine, best first. */
  right: string[];
  /** The win chance of the side to move with the best of them, if it is known. */
  chance: number | null;
  /** How far below that a move can be and still be right. */
  slack: number;
}

/** What is the opponent threatening? Another threat counts too, if it does most of the damage. */
export function threatQuestion(p: Position): Question {
  const damage = p.chance! - p.passed!;
  return { fen: passTurn(p.fen), right: [p.threat[0]], chance: 100 - p.passed!, slack: Math.max(NEARLY, Math.min(damage / 3, damage - REAL_THREAT)) };
}

/** What do you play? */
export function moveQuestion(p: Position): Question {
  return { fen: p.fen, right: p.good, chance: p.chance, slack: p.kind === "win" ? NEARLY : HOLDS };
}

/**
 * Whether a move that is not on the list is right all the same. Without an
 * engine the list decides. Only quiet positions have no full list, so there the
 * answer is null: nobody is told off without proof.
 */
export async function isRight(
  judge: (fen: string, move: string, best: string, chance: number | null, slack: number) => Promise<boolean | null>, p: Position, q: Question, move: string
): Promise<boolean | null> {
  if (q.fen === p.fen && move === p.mistake) return false; // the game showed why
  return (await judge(q.fen, move, q.right[0], q.chance, q.slack)) ?? (p.kind === "quiet" ? null : false);
}

// ── Words ───────────────────────────────────────────────────────────────────

export const KIND_ANSWER: Record<Kind, string> = { win: "I can win something", threat: "I have to stop something", quiet: "Nothing special" };

/** Just the move, without its number. */
export const moveOnly = (fen: string, uci: string) => inWords(fen, [uci]).replace(/^\d+\.+\s*/, "");

/** The threat with its number, like "24...Nf3+". */
export const threatName = (p: Position) => inWords(passTurn(p.fen), p.threat.slice(0, 1));

export function headline(p: Position): string {
  return p.kind === "threat" ? `Your opponent threatened ${threatName(p)}` : p.kind === "win" ? "You could win something" : "Nothing special was going on";
}

/** After a wrong answer to "What's going on here?". */
export function wrongKind(p: Position, said: Kind): string {
  if (p.kind === "threat") return said === "win" ? "There was nothing to win, but a threat to stop." : "There was a threat to stop.";
  if (p.kind === "win") return said === "threat" ? "There was nothing to stop, but something to win." : "There was something to win.";
  return said === "win" ? "There was nothing to win here." : "There was no threat here.";
}

/** After a wrong move. `saw`: the first question was right. */
export function wrongMove(p: Position, move: string, saw: boolean): string {
  const name = moveOnly(p.fen, move);
  if (p.kind === "threat") return saw ? `You saw the threat, but ${name} doesn't stop it.` : `${name} doesn't stop it.`;
  if (p.kind === "win") return saw ? `You saw that you can win something, but not with ${name}.` : `${name} doesn't win it.`;
  return saw ? `You saw that nothing was going on, but ${name} gives something away.` : `${name} gives something away.`;
}

export function rightMove(p: Position, move: string): string {
  const name = moveOnly(p.fen, move);
  return p.kind === "threat" ? `${name} stops it.` : p.kind === "win" ? `${name} wins it.` : `${name} is fine.`;
}

const PIECE: Record<string, { name: string; worth: number }> = {
  q: { name: "a queen", worth: 9 }, r: { name: "a rook", worth: 5 }, b: { name: "a bishop", worth: 3 }, n: { name: "a knight", worth: 3 }, p: { name: "a pawn", worth: 1 },
};

/** What a line wins for the side that starts it, in words. Null when it stops before anything is won. */
export function prize(fen: string, moves: string[]): string | null {
  const c = new Chess(fen);
  const us = c.turn();
  const won: string[] = [];
  const paid: string[] = [];
  let last: { to: string; piece: string; color: string; captured?: string } | null = null;
  for (const uci of moves) {
    try {
      last = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    } catch {
      break;
    }
    if (last.captured) (last.color === us ? won : paid).push(last.captured);
    if (uci[4] && last.color === us) return "a new queen";
  }
  if (c.isCheckmate() && last?.color === us) return "checkmate";
  // The line stops with a capture that can be taken back.
  if (last?.captured && last.color === us && c.moves({ verbose: true }).some((m) => m.to === last!.to)) paid.push(last.piece);
  for (const piece of [...paid]) {
    const i = won.findIndex((w) => PIECE[w]?.worth === PIECE[piece]?.worth);
    if (i < 0) continue;
    won.splice(i, 1);
    paid.splice(paid.indexOf(piece), 1);
  }
  won.sort((a, b) => PIECE[b].worth - PIECE[a].worth);
  const name = (list: string[]) => list.map((x) => PIECE[x].name).join(" and ");
  const worth = (list: string[]) => list.reduce((sum, x) => sum + PIECE[x].worth, 0);
  if (worth(won) <= worth(paid)) return null;
  if (won.length > 2 || paid.length > 1 || (won.length === 2 && paid.length === 1)) return "material";
  return `${won.join("") === "pp" ? "two pawns" : name(won)}${paid.length > 0 ? ` for ${name(paid)}` : ""}`;
}

/** What the threat or the winning move does, in one or two sentences. Empty for a quiet position. */
export function meaning(p: Position): string {
  if (p.kind === "quiet") return "";
  const moves = p.kind === "threat" ? p.threat : p.best;
  const what = prize(p.kind === "threat" ? passTurn(p.fen) : p.fen, moves);
  const count = Math.ceil(moves.length / 2);
  const wins = what === null ? "It leads to a winning position." : what === "a new queen" ? "It gets a new queen."
    : what === "checkmate" ? `It ${count === 1 ? "is checkmate" : `leads to checkmate in ${count} moves`}.` : `It wins ${what}.`;
  // A mate explains itself, and not every mate on the back rank has the king shut in by its pawns.
  const lesson = what === "checkmate" && p.tag !== "smotheredMate" ? null : drillType(p.tag);
  return lesson ? `${wins} ${lesson.name}: ${lesson.what[0].toLowerCase()}${lesson.what.slice(1)}` : wins;
}

/** What happened in the game this comes from. `played`: what the player did here. */
export function realGame(p: Position, played?: string): string | null {
  const next = p.mistake && after(p.fen, p.mistake);
  if (!next || !p.punish[0]) return null;
  return `In the game this comes from, ${inWords(p.fen, [p.mistake!])} was played${played === p.mistake ? " too" : ""}, and it lost to ${inWords(next, p.punish.slice(0, 1))}.`;
}

// ── What the log says ───────────────────────────────────────────────────────

/**
 * First tries at each kind of position in "What's going on here?". The log only
 * says whether everything was right, so a move that failed counts as a miss
 * here even when the kind was recognized. Nothing extra is stored for this.
 */
export function byKind(drills: DrillLog, pool: Pool): Array<{ kind: Kind; tried: number; clean: number }> {
  const out = (["threat", "win", "quiet"] as const).map((kind) => ({ kind, tried: 0, clean: 0 }));
  const seen = new Set<string>();
  for (const [, type, id, , clean] of [...drills.log].sort((a, b) => a[0] - b[0])) {
    const count = type === "whatsGoingOn" && !seen.has(id) && out.find((o) => o.kind === pool.get(id)?.kind);
    if (!count) continue;
    seen.add(id);
    count.tried++;
    count.clean += clean;
  }
  return out;
}
