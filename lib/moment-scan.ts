/**
 * Finds the moments of one game with the engine, in two passes: a quick look
 * at every position, then a careful one at the moves that seemed to cost a lot.
 */

import { Chess } from "chess.js";
import { buildMoment, swings, winChance, withoutRepeats, NEARLY, type GameRecord, type Moment } from "@/lib/moments";
import type { AnalysisSnapshot } from "@/lib/stockfish-client";

/** One engine. Resolves to the best lines, best first. */
export type Analyse = (fen: string, depth: number, movetimeMs: number, lines: number) => Promise<AnalysisSnapshot[]>;

const QUICK = { depth: 12, ms: 1000 };
/** Doubtful moves get the careful look too. On 50 real games this kept 98 of 100. */
const QUICK_SLACK = 5;
const DEEP = { depth: 18, ms: 1500 };
const LINES = 5;
const REPLIES = 3;

/** Every engine takes the next job as soon as it is free. Ends when all of them are idle, also after an error. */
async function share<T>(engines: Analyse[], jobs: T[], work: (engine: Analyse, job: T) => Promise<void>): Promise<void> {
  let next = 0;
  const ended = await Promise.allSettled(engines.map(async (engine) => {
    while (next < jobs.length) await work(engine, jobs[next++]);
  }));
  const failed = ended.find((e) => e.status === "rejected");
  if (failed) throw failed.reason;
}

/** The win chance of the side to move when the game is over, which needs no engine. Otherwise null. */
export function overChance(fen: string): number | null {
  const c = new Chess(fen);
  return c.isCheckmate() ? 0 : c.isStalemate() || c.isInsufficientMaterial() ? 50 : null;
}

/** `onStep` gets the share of the work done, 0 to 1. */
export async function findMoments(game: GameRecord, engines: Analyse[], onStep?: (done: number) => void): Promise<Moment[]> {
  const fens = [...game.moves.map((m) => m.fen), game.end];
  const chance: number[] = [];
  let done = 0;
  await share(engines, fens.map((_, i) => i), async (engine, i) => {
    let own = overChance(fens[i]);
    if (own === null) {
      const [best] = await engine(fens[i], QUICK.depth, QUICK.ms, 1);
      if (!best) throw new Error("The chess engine gave no answer.");
      own = winChance(best);
    }
    chance[i] = own;
    onStep?.((++done / fens.length) / 2);
  });

  const mine = game.moves.flatMap((m, ply) =>
    m.choice && (ply % 2 === 0) === (game.color === "w") && swings(ply, chance[ply], 100 - chance[ply + 1], QUICK_SLACK) ? [ply] : []);
  const found: Moment[] = [];
  done = 0;
  await share(engines, mine, async (engine, ply) => {
    const over = overChance(fens[ply + 1]) !== null;
    const replies = over ? [] : await engine(fens[ply + 1], DEEP.depth, DEEP.ms, REPLIES);
    if (!over && !replies[0]) throw new Error("The chess engine gave no answer.");
    // The answer alone may already clear the move. That saves the slowest search.
    if (over || swings(ply, chance[ply], 100 - winChance(replies[0]), NEARLY)) {
      const moment = buildMoment(game, ply, await engine(fens[ply], DEEP.depth, DEEP.ms, LINES), replies);
      if (moment) found.push(moment);
    }
    onStep?.(0.5 + (++done / mine.length) / 2);
  });
  return withoutRepeats(found);
}
