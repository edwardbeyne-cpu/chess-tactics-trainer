/**
 * A whole line, worked out in the head: entering it while the board stays
 * still, and judging it against the puzzle. The engine is handed in as `look`,
 * so everything here can be tested without one.
 *
 * A line is a list of moves in UCI, both sides in turn, the player first.
 */

import { Chess, type Color, type PieceSymbol, type Square } from "chess.js";
import { overChance } from "@/lib/moment-scan";
import { after, inWords, NEARLY, winChance } from "@/lib/moments";

// ── Entering ────────────────────────────────────────────────────────────────

export const PIECE_NAME: Record<PieceSymbol, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
export const sideName = (color: Color) => (color === "w" ? "White" : "Black");

const play = (c: Chess, uci: string) => c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });

/** The position the player has reached in the head. */
export function reached(fen: string, line: string[]): Chess {
  const c = new Chess(fen);
  for (const uci of line) play(c, uci);
  return c;
}

/** The part of a saved line that can still be played. */
export function legalPart(fen: string, line: string[]): string[] {
  const c = new Chess(fen);
  const out: string[] = [];
  for (const uci of line) {
    try { out.push(play(c, uci).lan); } catch { break; }
  }
  return out;
}

/** Checkmate or stalemate: no move can follow. */
export const isOver = (fen: string, line: string[]) => reached(fen, line).moves().length === 0;

/** Why no piece can be taken from `square` now. Null when one can. */
export function cantPick(fen: string, line: string[], square: string): string | null {
  const now = reached(fen, line);
  if (isOver(fen, line)) return `Your line ends in ${now.isCheckmate() ? "checkmate" : "stalemate"}. There is nothing to add.`;
  const piece = now.get(square as Square);
  if (piece?.color === now.turn()) return null;
  // What the board still shows there is what the player means, if that side is to move.
  const shown = new Chess(fen).get(square as Square);
  if (shown && (!piece || shown.color === now.turn())) return `There is no ${PIECE_NAME[shown.type]} on ${square} any more in your line.`;
  if (!piece) return `There is nothing on ${square} in your line.`;
  return line.length % 2 === 1 ? `Now it's ${sideName(now.turn())}'s move. Enter the reply you expect.` : `Now it's your move, with ${sideName(now.turn())}.`;
}

/** The king goes to the rook: some players castle like that. */
function castling(now: Chess, from: string, to: string): string {
  const [king, rook] = [now.get(from as Square), now.get(to as Square)];
  if (king?.type !== "k" || rook?.type !== "r" || rook.color !== king.color || from[1] !== to[1]) return to;
  return `${to > from ? "g" : "c"}${from[1]}`;
}

export type Entered = { move: string } | { problem: string };

/** The move from one square to another at the end of the line, if it is legal there. A pawn becomes a queen unless asked otherwise. */
export function enterMove(fen: string, line: string[], from: string, to: string, promotion: string = "q"): Entered {
  const problem = cantPick(fen, line, from);
  if (problem) return { problem };
  const now = reached(fen, line);
  const target = castling(now, from, to);
  const move = now.moves({ square: from as Square, verbose: true }).find((m) => m.to === target && (!m.promotion || m.promotion === promotion));
  return move ? { move: move.lan } : { problem: `The ${PIECE_NAME[now.get(from as Square)!.type]} on ${from} can't go to ${to} in your line.` };
}

/** Whether a tap on `square` means another piece instead of the end of a move with the one on `from`. */
export function picksAnother(fen: string, line: string[], from: string, square: string): boolean {
  return "problem" in enterMove(fen, line, from, square) && cantPick(fen, line, square) === null;
}

/** A move the way players write it, "Nf3". */
export function enterTyped(fen: string, line: string[], text: string): Entered {
  try {
    return { move: reached(fen, line).move(text.trim().replace(/^\d+\.+\s*/, "")).lan };
  } catch {
    return { problem: "That move isn't possible in your line." };
  }
}

// ── Judging ─────────────────────────────────────────────────────────────────

/** The engine's best line in a position, from the side to move. */
export interface Look {
  score: number | null;
  mate: number | null;
  pv: string[];
  /** How far the engine got. */
  depth?: number;
}
/** Null when the engine can't say. `longer`: take twice the time, a player is about to be told off. */
export type LookUp = (fen: string, longer?: boolean) => Promise<Look | null>;

export interface Verdict {
  /**
   * right: to the end. more: right so far, but it goes on. wrong: `seen` is where it breaks.
   * unsure: there is no engine to check a reply that isn't the puzzle's.
   */
  is: "right" | "more" | "wrong" | "unsure";
  /** How many moves from the start are right. */
  seen: number;
  /** How many there are to see. */
  total: number;
  /** Every right move so far is the puzzle's own. */
  asPuzzle: boolean;
  /** The best play from where it breaks. */
  better: string[];
  /** When it breaks at a reply: what the player has after it, and after the best one. */
  replies?: { yours: Look; best: Look };
  /** It breaks at a move that leads back to a position from before. */
  repeats?: boolean;
}

/**
 * A clearly weaker reply gives away this much, in points of win chance and in
 * centipawns. More than NEARLY, because two searches can disagree a little and
 * nobody should be told off for a reply that is about as good.
 */
const WEAKER = 8;
/** On a slow phone the longer look isn't as deep, and two of them can differ by more. */
const WEAKER_IF_SHALLOW = 12;
const DEEP_ENOUGH = 20;
const WEAKER_CP = 150;
/** Longer mates are hard to see for a player, and the engine doesn't always find the shortest. */
const MATE_IN_SIGHT = 3;
/** A longer mate isn't named: there is often a shorter one, and nobody counts that far. */
const MATE_TO_NAME = 5;
/** So it counts like being this far ahead: won, but no more than other won positions. */
const FAR_MATE_CP = 1000;

const mates = (l: Look) => l.mate !== null && l.mate > 0;
const matesSoon = (l: Look) => mates(l) && l.mate! <= MATE_IN_SIGHT;
const centipawns = (l: Look) => (l.mate === null ? l.score ?? 0 : l.mate > 0 ? 10_000 : -10_000);

const plainly = (l: Look): Look =>
  l.mate !== null && Math.abs(l.mate) > MATE_TO_NAME ? { ...l, mate: null, score: Math.sign(l.mate) * FAR_MATE_CP } : l;

/**
 * Whether the opponent has a clearly better defense than the one the player
 * saw. Both from the player's side, who is to move. `delay`: how many moves the
 * best one only puts off the mate, see onlyDelays(). `short`: after a short look,
 * when a far mate can still turn out to be near, so it counts in full.
 */
export function weakerReply(yours: Look, best: Look, delay = 0, short = false): boolean {
  if (matesSoon(yours)) return !mates(best) || yours.mate! < best.mate! - delay;
  const [a, b] = short ? [yours, best] : [plainly(yours), plainly(best)];
  const shallow = !short && Math.min(yours.depth ?? DEEP_ENOUGH, best.depth ?? DEEP_ENOUGH) < DEEP_ENOUGH;
  return winChance(a) - winChance(b) >= (shallow ? WEAKER_IF_SHALLOW : WEAKER) && centipawns(a) - centipawns(b) >= WEAKER_CP;
}

/** As much of the engine's line as is worth showing: a mate that is near to the end, anything else up to a move of the player's. */
export function worthShowing(best: Look, playersMove: boolean): string[] {
  const n = best.mate === null ? 0 : Math.abs(best.mate);
  if (n > 0 && n <= MATE_TO_NAME) return best.pv.slice(0, best.mate! > 0 ? 2 * n - 1 : 2 * n);
  return best.pv.slice(0, playersMove ? 7 : 8);
}

/** A piece thrown in the way of a check, only to be taken there. It makes a mate longer and saves nothing. */
function onlyDelays(fen: string, reply: string, answer: string | undefined): boolean {
  const c = new Chess(fen);
  if (!c.inCheck() || answer?.slice(2, 4) !== reply.slice(2, 4)) return false;
  const m = play(c, reply);
  return m.piece !== "k" && !m.captured;
}

const WORTH: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function material(c: Chess, us: Color): number {
  return c.board().flat().reduce((sum, p) => sum + (p ? (p.color === us ? WORTH[p.type] : -WORTH[p.type]) : 0), 0);
}

/** What the side to move wins by taking on `square`, with both sides taking back only while it pays. */
function takes(c: Chess, square: string): number {
  const captures = c.moves({ verbose: true }).filter((m) => m.to === square && m.captured);
  if (captures.length === 0) return 0;
  const m = captures.reduce((a, b) => (WORTH[b.piece] < WORTH[a.piece] ? b : a));
  c.move(m);
  const net = WORTH[m.captured!] - takes(c, square);
  c.undo();
  return Math.max(0, net);
}

/** What the player has won since the start, right after a move of theirs. */
function won(start: Chess, now: Chess, us: Color, to: string): number {
  return material(now, us) - takes(now, to) - material(start, us);
}

/** The same position, whatever the move numbers. */
const position = (c: Chess) => c.fen().split(" ").slice(0, 4).join(" ");

/**
 * Goes through the line up to the first move that is wrong. The player's own
 * moves have to be the puzzle's, a checkmate, or nearly as good. A reply of the
 * opponent has to be the puzzle's or as good a defense.
 *
 * Away from the puzzle's line the end is reached with a checkmate, with as much
 * won as in the puzzle, or after as many moves of the player.
 */
export async function judgeLine(fen: string, solution: string[], line: string[], look: LookUp): Promise<Verdict> {
  const start = new Chess(fen);
  const us = start.turn();
  const c = new Chess(fen);
  const end = reached(fen, solution);
  const matesInTheEnd = end.isCheckmate();
  const prize = matesInTheEnd ? 0 : won(start, end, us, solution.at(-1)!.slice(2, 4));

  const see = async (at: string, longer = false): Promise<Look | null> => {
    const over = overChance(at);
    if (over === null) return look(at, longer);
    return over === 0 ? { score: null, mate: 0, pv: [] } : { score: 0, mate: null, pv: [] };
  };
  /** The player's win chance after a move of theirs. */
  const chanceAfter = async (at: string): Promise<number | null> => {
    const answer = await see(at);
    return answer && 100 - winChance(answer);
  };

  let left: number | null = null; // where the line left the puzzle's
  const seen = new Set([position(c)]);
  const verdict = (is: Verdict["is"], seen: number, better: string[] = []): Verdict => ({
    is, seen, better, asPuzzle: left === null || left >= seen,
    total: is === "right" ? seen : Math.max(solution.length, seen + 1),
  });

  for (let i = 0; i < line.length; i++) {
    const own = i % 2 === 0;
    const before = c.fen();
    const puzzles = left === null ? solution[i] : undefined;
    const to = play(c, line[i]).to;
    if (own && c.isCheckmate()) {
      if (line[i] !== puzzles) left ??= i;
      return verdict("right", i + 1);
    }
    // Still winning, says the engine, because the win is still there. But the player hasn't seen it.
    const repeats = seen.has(position(c));
    seen.add(position(c));

    if (line[i] !== puzzles) {
      left ??= i;
      const engine = puzzles ? null : await see(before);
      const best = puzzles ?? engine?.pv[0];
      const next = best ? after(before, best) : null;
      if (line[i] !== best) {
        const better = puzzles ? solution.slice(i) : engine ? worthShowing(engine, own) : [];
        if (own && repeats) return { ...verdict("wrong", i, better), repeats };
        if (own) {
          const yours = next ? await chanceAfter(c.fen()) : null;
          const top = next && yours !== null ? await chanceAfter(next) : null;
          // Without an engine the puzzle decides. Away from the puzzle there is nothing left to go by.
          if (yours === null || top === null) return puzzles ? verdict("wrong", i, better) : verdict(left % 2 === 0 ? "right" : "unsure", left % 2 === 0 ? i + 1 : left);
          if (yours < top - NEARLY) return verdict("wrong", i, better);
        } else {
          const compare = async (longer: boolean): Promise<Verdict["replies"] | null> => {
            const yours = next ? await see(c.fen(), longer) : null;
            const top = next && yours ? await see(next, longer) : null;
            if (!yours || !top) return null;
            // The puzzle's line is a longer look than the engine gets here.
            const mateIn = puzzles && matesInTheEnd ? Math.min(mates(top) ? top.mate! : Infinity, (solution.length - i) / 2) : top.mate;
            return { yours, best: { ...top, mate: mateIn } };
          };
          const delay = puzzles && onlyDelays(before, puzzles, solution[i + 1]) ? 1 : 0;
          let replies = await compare(false);
          // Far ahead, two short looks can differ by more than WEAKER. Only a mate that is near is certain.
          if (replies && !matesSoon(replies.yours) && weakerReply(replies.yours, replies.best, delay, true)) replies = await compare(true);
          if (!replies) return verdict(left % 2 === 0 ? "right" : "unsure", left % 2 === 0 ? i + 1 : left);
          // The engine can overlook what the puzzle is about. The best reply leaves the player at least as much as they have at the end of it.
          if (puzzles && !matesInTheEnd && !matesSoon(replies.yours) && weakerReply(replies.yours, replies.best, delay)) {
            const theirs = await see(end.fen());
            const has = theirs && plainly({ score: theirs.score === null ? null : -theirs.score, mate: theirs.mate === null ? null : -theirs.mate, pv: solution.slice(i + 1) });
            if (has && winChance(has) > winChance(replies.best)) replies.best = { ...has, depth: replies.best.depth };
          }
          if (weakerReply(replies.yours, replies.best, delay)) return { ...verdict("wrong", i, better), replies };
        }
      }
    }
    const atTheEnd = left === null ? i === solution.length - 1 : i >= solution.length - 1 || (prize > 0 && won(start, c, us, to) >= prize);
    if (own && atTheEnd) return verdict("right", i + 1);
  }
  return verdict("more", line.length);
}

/** Every position is looked at only once, also when the line is judged again with more moves. A longer look counts for both. */
export function remembering(look: LookUp): LookUp {
  const known = new Map<string, { is: Look; longer: boolean }>();
  return async (fen, longer = false) => {
    const saved = known.get(fen);
    if (saved && (saved.longer || !longer)) return saved.is;
    const found = await look(fen, longer);
    if (found) known.set(fen, { is: found, longer });
    return found;
  };
}

// ── Help ────────────────────────────────────────────────────────────────────

export interface Hint {
  /** The line up to the move that is hinted at. It can be one reply longer than what was entered. */
  before: string[];
  move: string;
  /** The move the player has there, when that is where the line breaks. */
  instead?: string;
}

/**
 * What a player who is stuck needs to see: the first move that is wrong, or
 * else their next one. "complete" when there is nothing left to find, null when
 * it takes an engine and there is none.
 */
export async function findHint(fen: string, solution: string[], line: string[], look: LookUp): Promise<Hint | "complete" | null> {
  const found = await judgeLine(fen, solution, line, look);
  if (found.is === "right") return "complete";
  if (found.is === "unsure") return null;
  if (found.is === "wrong") return found.better[0] ? { before: line.slice(0, found.seen), move: found.better[0], instead: line[found.seen] } : null;
  if (found.asPuzzle) {
    const next = line.length + (line.length % 2);
    return { before: solution.slice(0, next), move: solution[next] };
  }
  const best = (await look(reached(fen, line).fen()))?.pv ?? [];
  const [before, move] = line.length % 2 === 0 ? [line, best[0]] : [[...line, best[0]], best[1]];
  return move ? { before, move } : null;
}

/** Whether a hint still says something: not once its move is in the line, or after the player went back or another way. */
export function hintFits({ before, move, instead }: Hint, line: string[]): boolean {
  const needed = instead ? before.length : before.length - 1;
  return line.length >= needed && before.every((m, i) => i >= line.length || line[i] === m) && line[before.length] !== move;
}

/** The piece first, then the move. */
export function hintText(fen: string, { before, move, instead }: Hint, level: 1 | 2): string {
  const at = before.length;
  const from = move.slice(0, 2);
  const piece = `your ${PIECE_NAME[reached(fen, before).get(from as Square)!.type]} on ${from}`;
  const name = nameAt(fen, [...before, move], at);
  if (at === 0) return `It starts with ${level === 1 ? piece : name}.`;
  if (instead) {
    const again = `Look again at ${nameAt(fen, [...before, instead], at)}.`;
    if (at % 2 === 1) return `${again} ${level === 1 ? "There is a better defense" : `${name} is the better defense`}.`;
    return `${again} Better is ${level === 1 ? `a move with ${piece}` : name}.`;
  }
  return level === 1 ? `Your next move is with ${piece}.` : `After ${nameAt(fen, before, at - 1)} your next move is ${name}.`;
}

// ── Words ───────────────────────────────────────────────────────────────────

/** One move of a line with its number, "24...Kg8". */
export const nameAt = (fen: string, line: string[], i: number) => inWords(reached(fen, line.slice(0, i)).fen(), [line[i]]);

/** Why the reply that the player expected isn't the one to expect. `yours` and `best` are their names. */
export function aboutReply({ yours: after, best: strongest }: NonNullable<Verdict["replies"]>, yours: string, best: string): string {
  const chance = (l: Look) => `${Math.round(winChance(l))}%`;
  if (!mates(after)) return `After ${yours} your win chance is ${chance(after)}. After ${best} it is ${chance(strongest)}.`;
  if (after.mate! > MATE_TO_NAME) return `After ${yours} checkmate can't be stopped any more. After ${best} your win chance is ${chance(strongest)}.`;
  const allows = `${yours} allows checkmate${after.mate! > 1 ? ` in ${after.mate}` : ""}.`;
  if (!mates(strongest)) return `${allows} ${best} doesn't.`;
  return `${allows} After ${best} it takes ${strongest.mate! > MATE_TO_NAME ? "a lot longer" : `${strongest.mate} moves`}.`;
}

// ── A line that isn't finished ──────────────────────────────────────────────

export interface Draft {
  /** The puzzle. */
  id: string;
  line: string[];
  /** A hint was used: that still counts after a reload. */
  hint: boolean;
}

const DRAFT_KEY = "ctt_line_draft";
/** A tab can stay open for days. By then the puzzle deserves a fresh look. */
const DRAFT_MS = 12 * 3_600_000;

/** Kept for this tab only, so that a reload or a look at another page costs no thinking. */
export function saveDraft(draft: Draft | null): void {
  try {
    if (draft) sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, at: Date.now() }));
    else sessionStorage.removeItem(DRAFT_KEY);
  } catch { /* blocked: the line lives as long as the page */ }
}

export function loadDraft(id: string, fen: string): Draft | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "null") as Partial<Draft & { at: number }> | null;
    if (saved?.id !== id || !Array.isArray(saved.line) || !(Math.abs(Date.now() - (saved.at ?? 0)) < DRAFT_MS)) return null;
    return { id, line: legalPart(fen, saved.line.filter((m) => typeof m === "string")), hint: saved.hint === true };
  } catch {
    return null;
  }
}
