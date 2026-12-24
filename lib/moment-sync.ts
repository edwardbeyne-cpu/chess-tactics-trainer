/**
 * Fetches the player's newest games and looks for moments in the ones that
 * were not checked before, newest first. Every game is saved as soon as it is
 * done, so closing the page loses at most the one in progress.
 */

import { getAnalysisState } from "@/lib/analysis-runner";
import { fetchRecentGames, type GameResult } from "@/lib/game-analysis";
import { findMoments, type Analyse } from "@/lib/moment-scan";
import { describeGame, gameId, loadGames, MOMENTS_VERSION, saveGame } from "@/lib/moment-store";
import { readGame, type Moment } from "@/lib/moments";
import { getUsername } from "@/lib/profile";
import { beatMomentScan, checkIsRunning, claimMomentScan, endMomentScan, momentScanElsewhere } from "@/lib/scan-turn";
import { StockfishClient } from "@/lib/stockfish-client";

export type SyncState =
  | { phase: "idle" }
  | { phase: "fetching" }
  /** `game` of `games` new ones. `part` is how far that one is, 0 to 1. */
  | { phase: "checking"; game: number; games: number; part: number }
  /** The check that Training needs goes first. */
  | { phase: "aside"; games: number }
  | { phase: "elsewhere" }
  | { phase: "done"; games: number }
  | { phase: "empty" }
  | { phase: "offline" }
  | { phase: "failed" }
  /** The browser refused to save a game. */
  | { phase: "full" };

const HEARTBEAT_MS = 2000;
const PROGRESS_MS = 150;

let state: SyncState = { phase: "idle" };
let inflight: { username: string; promise: Promise<void> } | null = null;
const listeners = new Set<(s: SyncState) => void>();

function setState(next: SyncState): void {
  state = next;
  for (const l of listeners) l(next);
}

export const getSyncState = () => state;

export function subscribeSync(listener: (s: SyncState) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Two at most: the player may be practising at the same time. */
const engineCount = () => ((navigator.hardwareConcurrency || 2) >= 4 ? 2 : 1);

const gameCheckRuns = () => checkIsRunning() || ["fetching", "checking"].includes(getAnalysisState().phase);

/** Check for new games. Joins a run already in progress. */
export function startSync(username: string): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (inflight?.username === username) return inflight.promise;
  const previous = inflight?.promise;
  const promise = (async () => {
    await previous; // a different player's run stops by itself
    while (!(await claimMomentScan())) {
      setState({ phase: "elsewhere" });
      while (momentScanElsewhere()) await wait(1000);
    }
    await run(username);
  })()
    .catch((err) => {
      console.warn("[CTT] looking for moments failed", err);
      setState({ phase: "failed" });
    })
    .finally(() => { if (inflight?.promise === promise) inflight = null; });
  inflight = { username, promise };
  return promise;
}

async function run(username: string): Promise<void> {
  let working = 0; // engines thinking right now
  let busy = false; // what the other scan is told
  const tell = (now: boolean) => { if (busy !== now) { busy = now; beatMomentScan(busy); } };
  const heartbeat = setInterval(() => beatMomentScan(busy), HEARTBEAT_MS);
  // Or a reload would wait for this tab as if it were still there.
  window.addEventListener("pagehide", endMomentScan);
  const clients: StockfishClient[] = [];
  try {
    setState({ phase: "fetching" });
    let games: GameResult[];
    try {
      games = await fetchRecentGames(username);
    } catch {
      setState({ phase: "offline" });
      return;
    }
    if (games.length === 0) { setState({ phase: "empty" }); return; }

    const checked = new Map(loadGames(username).map((g) => [g.id, g.v]));
    const todo = games.filter((g) => checked.get(gameId(g)) !== MOMENTS_VERSION);
    if (todo.length === 0) { setState({ phase: "done", games: 0 }); return; }

    let at = 0;
    let shownAt = 0;
    const progress = (part: number) => {
      if (part > 0 && Date.now() - shownAt < PROGRESS_MS) return;
      shownAt = Date.now();
      setState({ phase: "checking", game: at + 1, games: todo.length, part });
    };
    const myTurn = async () => {
      while (gameCheckRuns()) {
        if (working === 0) tell(false);
        if (state.phase !== "aside") setState({ phase: "aside", games: todo.length - at });
        await wait(300);
      }
    };

    /** An engine that hangs is replaced once. If that fails too, the run ends. */
    const engine = (slot: number): Analyse => async (fen, depth, ms, lines) => {
      await myTurn();
      working++;
      tell(true);
      try {
        const ask = async () => [...(await clients[slot].analyzeFen(fen, depth, ms, lines)).entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
        try {
          return await ask();
        } catch {
          clients[slot].dispose();
          clients[slot] = new StockfishClient();
          return await ask();
        }
      } finally {
        working--;
      }
    };

    await myTurn();
    progress(0);
    const started = await Promise.allSettled(Array.from({ length: engineCount() }, async () => {
      const client = new StockfishClient();
      try { await client.init(); } catch (err) { client.dispose(); throw err; }
      clients.push(client);
    }));
    if (clients.length === 0) throw (started[0] as PromiseRejectedResult).reason;
    const engines = clients.map((_, slot) => engine(slot));

    let failedInARow = 0;
    for (; at < todo.length; at++) {
      progress(0);
      let moments: Moment[];
      try {
        moments = await findMoments(readGame(todo[at]), engines, progress);
        failedInARow = 0;
      } catch (err) {
        // One odd game must not keep the others from being checked. It gets another chance next time.
        if (++failedInARow > 1 || todo.length === 1) throw err;
        continue;
      }
      if (getUsername() !== username) { setState({ phase: "idle" }); return; } // disconnected meanwhile
      if (!saveGame(username, { ...describeGame(todo[at]), v: MOMENTS_VERSION, moments })) { setState({ phase: "full" }); return; }
    }
    setState({ phase: "done", games: todo.length });
  } finally {
    clearInterval(heartbeat);
    window.removeEventListener("pagehide", endMomentScan);
    for (const c of clients) c.dispose();
    endMomentScan();
  }
}
