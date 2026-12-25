/** Why a wrong move fails: what it cost, and how the opponent answers it. */

import { overChance } from "@/lib/moment-scan";
import { after, winChance } from "@/lib/moments";
import type { AnalysisSnapshot } from "@/lib/stockfish-client";

export interface Why {
  /** The player's win chance in percent, with the best move and with the move played. */
  before: number;
  after: number;
  /** How it goes on after the wrong move, UCI. Empty when that ended the game. */
  reply: string[];
  /** One sentence, when there is something plain to say. */
  what: string | null;
}

const REPLY_MOVES = 6;
/** Closer than this, and "wrong" needs some explaining. */
const CLOSE = 5;

type Search = (fen: string, depth: number, movetimeMs: number, lines: number) => Promise<Map<number, AnalysisSnapshot>>;

/**
 * `fen` is the position before the wrong move. Null when the engine has no
 * answer. `known` is the win chance with the best move, when that was worked out before.
 */
export async function whyWrong(search: Search, fen: string, move: string, known?: number): Promise<Why | null> {
  const next = after(fen, move);
  if (!next) return null;
  const best = known === undefined ? (await search(fen, 18, 1000, 1)).get(1) : { score: null, mate: null };
  if (!best) return null;
  const over = overChance(next);
  const answer = over === null ? (await search(next, 18, 1500, 1)).get(1) : undefined;
  if (over === null && !answer) return null;
  const left = Math.round(100 - (over ?? winChance(answer!)));
  const had = Math.max(left, Math.round(known ?? winChance(best))); // two searches can disagree a little
  const mates = (n: number | null | undefined) => n !== null && n !== undefined && n > 0;
  return {
    before: had, after: left, reply: answer?.pv.slice(0, REPLY_MOVES) ?? [],
    what: over !== null ? "It ended the game in a draw."
      : mates(best.mate) && !(answer!.mate !== null && answer!.mate < 0) ? (best.mate === 1 ? "You had checkmate." : `You had checkmate in ${best.mate}.`)
      : mates(answer!.mate) ? (answer!.mate === 1 ? "It allowed checkmate." : `It allowed checkmate in ${answer!.mate}.`)
      : had - left < CLOSE ? "That move is nearly as good. The puzzle asks for the strongest one."
      : null,
  };
}
