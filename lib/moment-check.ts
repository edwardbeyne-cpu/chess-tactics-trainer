/**
 * Judges a move that is not on a moment's list of good moves, before the
 * player is told it is wrong. The list only has the engine's first few.
 */

import { overChance } from "@/lib/moment-scan";
import { after, NEARLY, winChance } from "@/lib/moments";
import { StockfishClient, type AnalysisSnapshot } from "@/lib/stockfish-client";

interface Effort { depth: number; ms: number }
const NORMAL: Effort = { depth: 18, ms: 1500 };
/** For a second look, before the player is told that something is wrong. */
const LONGER: Effort = { depth: 22, ms: 3000 };
/** Longer than this and the player is better off with the list. */
const GIVE_UP_MS = 6000;
/** Two searches of the same position can differ this much. Within it, the best move is searched the same way to compare. */
const DOUBT = 12;

function within<T>(ms: number, ...work: Array<Promise<T>>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("The chess engine is too slow.")), ms); });
  return Promise.race([...work, late]).finally(() => clearTimeout(timer));
}

export class MoveCheck {
  private client: StockfishClient | null = null;
  private starting: Promise<void> | null = null;
  private ready = false;
  /** The player has waited in vain for the engine to start. Once is enough. */
  private waited = false;
  /** Rejects when the engine is let go, so that nobody waits for its answer. */
  private gone: Promise<never> | null = null;
  private letGo = () => {};
  /** The question before this one. */
  private last: Promise<unknown> = Promise.resolve();

  /** Start the engine early, so the first answer comes quickly. */
  warm(): void {
    if (this.starting) return;
    const client = new StockfishClient();
    this.client = client;
    this.gone = new Promise<never>((_, reject) => { this.letGo = () => reject(new Error("The chess engine was stopped.")); });
    this.gone.catch(() => {});
    this.starting = client.init().then(() => { if (this.client === client) this.ready = true; });
    this.starting.catch(() => this.drop(client));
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
  judge(fen: string, move: string, best: string, chance: number | null, slack = NEARLY): Promise<boolean | null> {
    return this.ask(async () => {
      const own = await this.chanceAfter(fen, move);
      if (own >= (chance ?? 100) - slack) return true;
      return (chance === null || own >= chance - slack - DOUBT) && own >= (await this.chanceAfter(fen, best)) - slack;
    });
  }

  /** The best line in a position, from the side to move. Null when the engine can't say. */
  look(fen: string, longer = false): Promise<AnalysisSnapshot | null> {
    return this.ask(() => this.search(fen, longer ? LONGER : NORMAL));
  }

  /**
   * One question at a time: a search that starts during another one would get
   * the answer of that one. Null when the engine doesn't run, or hangs.
   */
  private ask<T>(work: () => Promise<T>): Promise<T | null> {
    const answer = this.last.then(async () => {
      if (!(await this.started())) return null;
      const client = this.client;
      try {
        return await work();
      } catch {
        this.drop(client); // the next question gets a new one
        return null;
      }
    });
    this.last = answer;
    return answer;
  }

  /** Whether the engine runs. Waits for it, but only once. */
  private async started(): Promise<boolean> {
    this.warm();
    if (this.ready) return true;
    if (this.waited) return false;
    const client = this.client;
    try {
      await within(GIVE_UP_MS, this.starting!, this.gone!);
      return true;
    } catch {
      if (this.client === client) this.waited = true; // it may still get there for a later move
      return false;
    }
  }

  dispose(): void {
    this.client?.dispose();
    this.client = null;
    this.starting = null;
    this.ready = false;
    this.letGo();
  }

  /** Lets this engine go, unless another one has taken its place. */
  private drop(client: StockfishClient | null): void {
    if (this.client === client) this.dispose();
  }

  /** The mover's win chance once the move is played. */
  private async chanceAfter(fen: string, move: string): Promise<number> {
    const next = after(fen, move);
    if (!next) throw new Error("Nothing to judge.");
    return 100 - (overChance(next) ?? winChance(await this.search(next, NORMAL)));
  }

  private async search(fen: string, { depth, ms }: Effort): Promise<AnalysisSnapshot> {
    if (!this.client) throw new Error("The chess engine is not running.");
    const line = (await within(GIVE_UP_MS, this.client.analyzeFen(fen, depth, ms, 1), this.gone!)).get(1);
    if (!line) throw new Error("The chess engine gave no answer.");
    return line;
  }
}
