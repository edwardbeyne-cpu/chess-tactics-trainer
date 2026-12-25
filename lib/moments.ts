/**
 * Moments: the player's own moves that swung a game. Everything here is plain
 * chess logic on engine output, so it can be tested without an engine. The
 * engine work itself is in lib/moment-scan.ts.
 */

import { Chess, type Color, type Move, type Square } from "chess.js";
import { classifyMotif, type GameResult } from "@/lib/game-analysis";
import type { AnalysisSnapshot } from "@/lib/stockfish-client";

// ── Types ───────────────────────────────────────────────────────────────────

/** material: lost to a plain capture. theirs: walked into a tactic. yours: had a tactic, didn't play it. slip: none of these. */
export type Kind = "material" | "theirs" | "yours" | "slip";

export interface Moment {
  /** Which move of the game, counted from 0. With the game's id it names the moment, whatever later analyses find. */
  ply: number;
  /** Before the mistake. */
  fen: string;
  played: string;
  kind: Kind;
  /** As classifyMotif names it. */
  motif?: string;
  /** The player's win chance in percent, before and after the move. */
  before: number;
  after: number;
  /** The best move and those nearly as good, best first. */
  good: string[];
  /** The line that starts with the best move. */
  best: string[];
  /** How the move is punished, starting with the opponent's reply. */
  reply: string[];
  /** The replies that count as right, when finding one is a fair question. */
  punish?: string[];
  /** Seconds left on the clock, when that was under ten. */
  clock?: number;
}

type Score = Pick<AnalysisSnapshot, "score" | "mate" | "pv">;

// ── Rules ───────────────────────────────────────────────────────────────────

export const MIN_DROP = 15;
/** The first moves are mostly memory, so only a big mistake counts there. */
export const THEORY_MOVES = 6;
export const MIN_DROP_IN_THEORY = 25;
/** Still winning after the move, or already lost before it: it changed nothing. */
const STILL_WON = 85;
const ALREADY_LOST = 10;
/** A move this close to the best one is right too. */
export const NEARLY = 5;
/** The best reply has to stand out this much before the player is asked for it. */
const STANDS_OUT = 10;
export const SHORT_OF_TIME_S = 10;
/** A longer mate is not something to blame a player for missing. */
const MATE_IN_SIGHT = 5;
/** Four moves by each side: what a line wins later than that is not the point of it. */
const LINE_PLIES = 8;
const STORED_PLIES = 7;

/** Win chance in percent for the side to move, as Lichess works it out. */
export function winChance(s: Pick<Score, "score" | "mate">): number {
  if (s.mate !== null) return s.mate > 0 ? 100 : 0;
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * (s.score ?? 0))) - 1);
}

/** Whether a move that took the win chance from `before` to `after` is a moment. `slack` lets the quick pass keep doubtful ones. */
export function swings(ply: number, before: number, after: number, slack = 0): boolean {
  if (after > STILL_WON + slack || before < ALREADY_LOST - slack) return false;
  const theory = Math.floor(ply / 2) < THEORY_MOVES;
  return before - after >= (theory ? MIN_DROP_IN_THEORY : MIN_DROP) - slack;
}

// ── Reading a game ──────────────────────────────────────────────────────────

export interface GameMove {
  uci: string;
  /** The position before the move. */
  fen: string;
  /** False when the move was forced. */
  choice: boolean;
  /** Seconds the player had left when this move was up, if the game says so. */
  clock: number | null;
}

export interface GameRecord {
  color: Color;
  moves: GameMove[];
  /** The position the game ended in. */
  end: string;
}

const clockSeconds = (text: string) => text.split(":").reduce((total, part) => total * 60 + Number(part), 0);

/** The moves with their clocks. Stops at the first thing that isn't a legal move. */
export function readGame(game: Pick<GameResult, "pgn" | "playerColor">): GameRecord {
  const text = game.pgn.replace(/^\s*\[[^\n]*\]\s*$/gm, "");
  const c = new Chess();
  const moves: GameMove[] = [];
  const left: Record<Color, number | null> = { w: null, b: null };
  for (const [token] of text.matchAll(/\{[^}]*\}|[^\s{}]+/g)) {
    if (token.startsWith("{")) {
      const clk = /\[%clk ([\d:.]+)\]/.exec(token)?.[1];
      if (clk && moves.length > 0) left[c.turn() === "w" ? "b" : "w"] = clockSeconds(clk);
      continue;
    }
    if (/^\d+\.*$|^\$\d+$/.test(token)) continue;
    const fen = c.fen();
    const choice = c.moves().length > 1;
    const clock = left[c.turn()];
    try {
      const m = c.move(token.replace(/^\d+\.+/, ""));
      moves.push({ uci: m.lan, fen, choice, clock });
    } catch {
      break;
    }
  }
  return { color: game.playerColor.toLowerCase().startsWith("w") ? "w" : "b", moves, end: c.fen() };
}

// ── What a line wins ────────────────────────────────────────────────────────

const WORTH: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function material(c: Chess, color: Color): number {
  let sum = 0;
  for (const row of c.board()) for (const p of row) if (p) sum += p.color === color ? WORTH[p.type] : -WORTH[p.type];
  return sum;
}

function play(c: Chess, uci: string): Move | null {
  try {
    return c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
  } catch {
    return null;
  }
}

/** The capture on `square` that risks the least. */
function cheapest(c: Chess, square: string): Move | null {
  const captures = c.moves({ verbose: true }).filter((m) => m.to === square && m.captured);
  return captures.length === 0 ? null : captures.reduce((a, b) => (WORTH[b.piece] < WORTH[a.piece] ? b : a));
}

/** What the side to move nets by taking on `square`, with both sides taking back only while it pays. */
export function takes(c: Chess, square: string): number {
  const m = cheapest(c, square);
  if (!m) return 0;
  c.move(m);
  const net = WORTH[m.captured!] - takes(c, square);
  c.undo();
  return Math.max(0, net);
}

/** The capture on `square` that the side to move would play, or null when taking there doesn't pay. */
export const takeBack = (c: Chess, square: string): Move | null => (takes(c, square) > 0 ? cheapest(c, square) : null);

interface Followed {
  moves: Move[];
  /** Material for `color` at the end, once a capture in progress has settled. */
  end: number;
}

function follow(fen: string, line: string[], color: Color): Followed {
  const c = new Chess(fen);
  const moves: Move[] = [];
  for (const uci of line.slice(0, LINE_PLIES)) {
    const m = play(c, uci);
    if (!m) break;
    moves.push(m);
  }
  const last = moves.at(-1);
  const net = last?.captured ? takes(c, last.to) : 0;
  return { moves, end: material(c, color) + (c.turn() === color ? net : -net) };
}

// ── Naming the tactic ───────────────────────────────────────────────────────

/** Patterns a player would call a tactic. Plain captures, checks and quiet moves are not. */
const TACTICS = new Set(["Fork", "Pin", "Skewer", "Discovered Attacks", "Discovered Checks"]);
const MATES = new Set(["Checkmates", "Back Rank Mates", "Smothered Mates"]);

const RAYS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

const enemies = (c: Chess, us: Color) => c.board().flat().filter((p) => p !== null && p.color !== us && p.type !== "k");

/** Enemy pieces standing behind the first piece on the lines of the rook, bishop or queen on `square`. */
function behind(c: Chess, square: Square): Square[] {
  const piece = c.get(square);
  if (!piece || !"brq".includes(piece.type)) return [];
  const out: Square[] = [];
  for (const [df, dr] of RAYS) {
    const straight = df === 0 || dr === 0;
    if ((piece.type === "b" && straight) || (piece.type === "r" && !straight)) continue;
    let met = 0;
    for (let f = square.charCodeAt(0) + df, r = Number(square[1]) + dr; f >= 97 && f <= 104 && r >= 1 && r <= 8; f += df, r += dr) {
      const at = `${String.fromCharCode(f)}${r}` as Square;
      const p = c.get(at);
      if (!p) continue;
      if (p.color === piece.color) break;
      if (++met === 2) { out.push(at); break; }
    }
  }
  return out;
}

/** Enemy pieces that are attacked because of the move just made. */
function newTargets(before: Chess, after: Chess, m: Move): Set<Square> {
  const out = new Set<Square>(behind(after, m.to));
  for (const p of enemies(after, m.color)) {
    const known = before.attackers(p!.square, m.color);
    if (after.attackers(p!.square, m.color).some((a) => !known.includes(a))) out.add(p!.square);
  }
  return out;
}

/** Whether the line goes on to take a piece (not a pawn) that move `m` attacked, in the way that pattern does. */
function delivers(label: string, targets: Set<Square>, m: Move, rest: Move[]): boolean {
  let piece = m.to; // follow the piece that made the threat
  for (const r of rest) {
    if (r.color !== m.color) {
      if (r.to === piece && (label === "Fork" || label === "Skewer")) return false; // it was taken
      continue;
    }
    // A pinned or uncovered piece may fall to any piece, a forked one to the forker.
    if (r.captured && r.captured !== "p" && targets.has(r.to) && (r.from === piece || (label !== "Fork" && label !== "Skewer"))) return true;
    if (r.from === piece) piece = r.to;
  }
  return false;
}

/** The classifier calls any queen or rook mate of a king on its first rank "back rank". Players mean a check along that rank. */
function alongBackRank(fen: string, line: string[]): boolean {
  const c = new Chess(fen);
  let last: Move | null = null;
  for (const uci of line) last = play(c, uci) ?? last;
  return last !== null && last.to[1] === c.findPiece({ type: "k", color: c.turn() })[0]?.[1];
}

/**
 * The tactic that makes a line work, or null. The classifier only looks at one
 * move, so its answer counts only when the line goes on to win a piece that
 * way. Later moves get a look too: many tactics start with a check.
 */
export function tacticIn(fen: string, line: string[], mateIn: number | null): string | null {
  const c = new Chess(fen);
  const us = c.turn();
  const moves = line.slice(0, LINE_PLIES);
  let promotes = false;
  for (let i = 0; i < moves.length; i += 2) {
    const label = classifyMotif(c.fen(), line.slice(i), mateIn);
    if (MATES.has(label)) return label === "Back Rank Mates" && !alongBackRank(c.fen(), line.slice(i)) ? "Checkmates" : label;
    const before = new Chess(c.fen());
    const m = play(c, moves[i]);
    if (!m) break;
    promotes ||= !!m.promotion;
    if (TACTICS.has(label) && delivers(label, newTargets(before, c, m), m, follow(c.fen(), moves.slice(i + 1), us).moves)) return label;
    if (!moves[i + 1] || !play(c, moves[i + 1])) break;
  }
  return promotes ? "Promotion" : null;
}

// ── Which kind ──────────────────────────────────────────────────────────────

/** What a move wins at once by capturing. */
function plainCapture(fen: string, uci: string): number {
  const c = new Chess(fen);
  const m = play(c, uci);
  return m?.captured ? WORTH[m.captured] - takes(c, m.to) : 0;
}

const mateSoon = (s: Score) => s.mate !== null && s.mate > 0 && s.mate <= MATE_IN_SIGHT;
/** More than any capture. */
const MATE_WORTH = 100;

export interface Explanation { kind: Kind; motif?: string }

/**
 * What went wrong. `lines` is the engine's view before the move, best first,
 * `reply` its view after it from the opponent's side. `takenOn` is where the
 * opponent had just captured: taking back there wins nothing, it evens things out.
 */
export function explain(fen: string, played: string, lines: Score[], reply: Score, takenOn: { square: Square; worth: number } | null): Explanation {
  const best = lines[0];
  const c = new Chess(fen);
  const us = c.turn();
  const start = material(c, us) + (takenOn ? Math.min(takenOn.worth, takes(c, takenOn.square)) : 0);
  const right = follow(fen, best.pv, us).end;
  const wrong = follow(fen, [played, ...reply.pv], us).end;
  const grabbed = play(c, played)?.captured;
  const after = c.fen();
  const taken = reply.pv[0] ? plainCapture(after, reply.pv[0]) : 0;
  if (reply.pv[0]) play(c, reply.pv[0]);
  const back = reply.pv[1] ? plainCapture(c.fen(), reply.pv[1]) : 0;

  // What the opponent wins by force, and what the better move would have won.
  const lost = mateSoon(reply) ? MATE_WORTH : start - wrong;
  const missed = mateSoon(best) ? MATE_WORTH : right - start;
  const lostAtOnce = taken - back - (grabbed ? WORTH[grabbed] : 0) >= 2;

  const theirs = (): Explanation | null => {
    if (mateSoon(reply)) return { kind: "theirs", motif: tacticIn(after, reply.pv, reply.mate) ?? "Checkmates" };
    if (lostAtOnce || (lost >= 2 && taken >= Math.max(2, lost - 1))) return { kind: "material" };
    const motif = lost >= 1 && lost + missed >= 1 ? tacticIn(after, reply.pv, reply.mate) : null;
    if (motif) return { kind: "theirs", motif };
    return lost >= 1 && lost + missed >= 2 ? { kind: "material" } : null;
  };
  const yours = (): Explanation | null => {
    if (mateSoon(best)) return { kind: "yours", motif: tacticIn(fen, best.pv, best.mate) ?? "Checkmates" };
    // With several moves as good as this one there was no chance to miss. Taking on the same square with the wrong
    // piece is no missed chance either, unless nothing was lost and the right piece would have won clearly more.
    const sameCapture = grabbed && played.slice(2, 4) === best.pv[0].slice(2, 4) && (lost >= 1 || right - wrong < 2);
    if (missed < 1 || sameCapture || winChance(best) - winChance(lines.at(-1)!) < STANDS_OUT) return null;
    const plain = plainCapture(fen, best.pv[0]) >= Math.max(1, missed - 1);
    const motif = plain ? "Winning Captures" : tacticIn(fen, best.pv, best.mate);
    return motif ? { kind: "yours", motif } : { kind: "yours" };
  };

  // Often a bit of both. If an ordinary move was much better too, the move played was the problem. If not, the chance was.
  const ordinary = winChance(lines[2] ?? lines[1] ?? best);
  const harm = ordinary - (100 - winChance(reply));
  const close = Math.max(lost, missed) <= 3 * Math.min(lost, missed);
  const blameMove = close ? harm >= Math.min(MIN_DROP, winChance(best) - ordinary) : lost >= missed;
  return (blameMove ? theirs() ?? yours() : yours() ?? theirs()) ?? { kind: "slip" };
}

// ── Putting a moment together ───────────────────────────────────────────────

/** Replies that count as right, or undefined when there is no clear answer to ask for. */
function clearReplies(replies: Score[]): string[] | undefined {
  if (replies.length === 0) return undefined;
  const top = winChance(replies[0]);
  const good = replies.filter((r) => winChance(r) >= top - NEARLY);
  const next = replies[good.length];
  return good.length <= 2 && next && winChance(next) <= top - STANDS_OUT ? good.map((r) => r.pv[0]) : undefined;
}

/**
 * The moment at `ply`, or null when the deep search does not confirm it.
 * `all` are the best moves before it, `replies` the best answers after it,
 * both best first and from the mover's side.
 */
export function buildMoment(game: GameRecord, ply: number, all: Score[], replies: Score[]): Moment | null {
  const move = game.moves[ply];
  // The search after the move looks further, so it decides what that move was worth, even if this one liked it.
  const lines = all.filter((l) => l.pv[0] !== move.uci);
  // No reply at all: mate wins the game, stalemate throws it away.
  const answer = replies[0] ?? { score: 0, mate: null, pv: [] };
  if (!lines[0] || (!replies[0] && new Chess(game.moves[ply + 1]?.fen ?? game.end).isCheckmate())) return null;
  const before = winChance(lines[0]);
  const after = 100 - winChance(answer);
  if (!swings(ply, before, after)) return null;

  const prev = game.moves[ply - 1];
  const captured = prev && play(new Chess(prev.fen), prev.uci);
  const takenOn = captured?.captured ? { square: captured.to, worth: WORTH[captured.captured] } : null;
  const why = explain(move.fen, move.uci, lines, answer, takenOn);
  const punish = why.kind === "material" || why.kind === "theirs" ? clearReplies(replies) : undefined;
  return {
    ply, fen: move.fen, played: move.uci, ...why,
    before: Math.round(before), after: Math.round(after),
    good: lines.filter((l) => winChance(l) >= before - NEARLY).map((l) => l.pv[0]),
    best: lines[0].pv.slice(0, STORED_PLIES),
    reply: answer.pv.slice(0, STORED_PLIES),
    ...(punish && { punish }),
    ...(move.clock !== null && move.clock < SHORT_OF_TIME_S && { clock: Math.floor(move.clock) }),
  };
}

export const drop = (m: Pick<Moment, "before" | "after">) => m.before - m.after;

/**
 * The same chance missed, or the same threat overlooked, move after move is one
 * lesson. The most costly of them stays.
 */
export function withoutRepeats(moments: Moment[]): Moment[] {
  const out: Moment[] = [];
  let last: Moment | undefined; // also when it was dropped: a run can be longer than two
  for (const m of [...moments].sort((a, b) => a.ply - b.ply)) {
    const same = last && m.ply - last.ply === 2 && (m.best[0] === last.best[0] || m.reply[0] === last.reply[0]);
    if (!same) out.push(m);
    else if (drop(m) > drop(out.at(-1)!)) out[out.length - 1] = m;
    last = m;
  }
  return out;
}

/** Moves as players write them: "22. Bxa3 Qxa3+ 23. Kc2", or "22...Qxa3+ 23. Kc2" when Black starts. */
export function inWords(fen: string, line: string[]): string {
  const c = new Chess(fen);
  const out: string[] = [];
  for (const uci of line) {
    const number = c.moveNumber();
    const white = c.turn() === "w";
    const m = play(c, uci);
    if (!m) break;
    out.push(`${white ? `${number}. ` : out.length === 0 ? `${number}...` : ""}${m.san}`);
  }
  return out.join(" ");
}

/** The position after a move, or null if the move isn't legal there. */
export function after(fen: string, uci: string): string | null {
  const c = new Chess(fen);
  return play(c, uci) ? c.fen() : null;
}
