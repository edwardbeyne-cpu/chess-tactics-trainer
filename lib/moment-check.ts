/**
 * Judges a move that is not on a moment's list of good moves, before the
 * player is told it is wrong. The list only has the engine's first few.
 */

import { overChance } from "@/lib/moment-scan";
import { after, NEARLY, winChance } from "@/lib/moments";
import { StockfishClient, type AnalysisSnapshot } from "@/lib/stockfish-client";

const DEPTH = 18;
const MOVETIME_MS = 1500;
/** Longer than this and the player is better off with the list. */
const GIVE_UP_MS = 6000;
/** Two searches of the same position can differ this much. Within it, the best move is searched the same way to compare. */
const DOUBT = 12;

function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("The chess engine is too slow.")), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export class MoveCheck {
  private client: StockfishClient | null = null;
  private starting: Promise<void> | null = null;
  private ready = false;
  /** The player has waited in vain for the engine to start. Once is enough. */
  private waited = false;

  /** Start the engine early, so the first answer comes quickly. */
  warm(): void {
    if (this.starting) return;
    const client = new StockfishClient();
    this.client = client;
    this.starting = client.init().then(() => { if (this.client === client) this.ready = true; });
    this.starting.catch(() => { if (this.client === client) this.dispose(); });
  }

  /**
   * Whether `move` is nearly as good as `best`, which gives the side to move a
   * win chance of `chance`. False when the engine can't say: the list then decides.
   */
  async isGood(fen: string, move: string, best: string, chance: number): Promise<boolean> {
    return (await this.judge(fen, move, best, chance)) ?? false;
  }

  /**
   * The same, with room for `slack` points of win chance, and null when the
   * engine can't say. Without a known `chance` the best move is searched too.
   */
  async judge(fen: string, move: string, best: string, chance: number | null, slack = NEARLY): Promise<boolean | null> {
    if (!(await this.started())) return null;
    try {
      const own = await this.chanceAfter(fen, move);
      if (own >= (chance ?? 100) - slack) return true;
      return (chance === null || own >= chance - slack - DOUBT) && own >= (await this.chanceAfter(fen, best)) - slack;
    } catch {
      this.dispose(); // it hangs: the next move gets a new one
      return null;
    }
  }

  /** The best line in a position, from the side to move. Null when the engine can't say. */
  async look(fen: string): Promise<AnalysisSnapshot | null> {
    if (!(await this.started())) return null;
    try {
      return await this.search(fen);
    } catch {
      this.dispose();
      return null;
    }
  }

  /** Whether the engine runs. Waits for it, but only once. */
  private async started(): Promise<boolean> {
    this.warm();
    if (this.ready) return true;
    if (this.waited) return false;
    try {
      await within(GIVE_UP_MS, this.starting!);
      return true;
    } catch {
      this.waited = true; // it may still get there for a later move
      return false;
    }
  }

  dispose(): void {
    this.client?.dispose();
    this.client = null;
    this.starting = null;
    this.ready = false;
  }

  /** The mover's win chance once the move is played. */
  private async chanceAfter(fen: string, move: string): Promise<number> {
    const next = after(fen, move);
    if (!next) throw new Error("Nothing to judge.");
    return 100 - (overChance(next) ?? winChance(await this.search(next)));
  }

  private async search(fen: string): Promise<AnalysisSnapshot> {
    if (!this.client) throw new Error("The chess engine is not running.");
    const line = (await within(GIVE_UP_MS, this.client.analyzeFen(fen, DEPTH, MOVETIME_MS, 1))).get(1);
    if (!line) throw new Error("The chess engine gave no answer.");
    return line;
  }
}
