// Shared Stockfish WASM client.
// Used by lib/game-analysis.ts (miss verification) and
// lib/custom-puzzle-generator.ts (puzzle building) so both run the same engine,
// and by the study panel (LiveEngine).

export interface AnalysisSnapshot {
  depth: number;
  multipv: number;
  score: number | null;
  mate: number | null;
  pv: string[];
}

const STOCKFISH_PUBLIC_PATH = '/stockfish/stockfish-18-lite-single.js';

export function scoreToCentipawns(snapshot: AnalysisSnapshot | undefined): number | null {
  if (!snapshot) return null;
  if (typeof snapshot.mate === 'number') {
    const sign = snapshot.mate > 0 ? 1 : -1;
    return sign * (100000 - Math.min(Math.abs(snapshot.mate), 1000));
  }
  return snapshot.score;
}

/**
 * Trim an engine PV to a playable puzzle solution: at most `maxPlies`, and
 * always ODD length so the line ends on the solver's own move. TacticBoard
 * treats solution[0], [2], ... as player moves and auto-plays odd indices —
 * an even-length line would end on an opponent reply and never complete.
 */
export function pvToSolution(pv: string[], maxPlies = 4): string[] {
  const moves = pv.slice(0, maxPlies);
  if (moves.length % 2 === 0 && moves.length > 0) moves.pop();
  return moves;
}

/** Heuristic puzzle-rating estimate from engine output. */
export function estimateRating(best: number | null, gap: number, depth: number, moveCount: number): number {
  const bestMagnitude = Math.min(Math.abs(best ?? 0), 600);
  const depthBonus = Math.max(0, depth - 12) * 18;
  const gapBonus = Math.min(300, Math.round(gap / 8));
  const moveBonus = Math.max(0, moveCount - 2) * 35;
  const rating = 1350 + Math.round(bestMagnitude / 12) + depthBonus + gapBonus + moveBonus;
  return Math.max(900, Math.min(2800, rating));
}

function parseInfoLine(line: string): (AnalysisSnapshot & { unfinished: boolean }) | null {
  if (!line.startsWith('info ')) return null;
  const depthMatch = line.match(/\bdepth\s+(\d+)/);
  const multipvMatch = line.match(/\bmultipv\s+(\d+)/);
  const cpMatch = line.match(/\bscore\s+cp\s+(-?\d+)/);
  const mateMatch = line.match(/\bscore\s+mate\s+(-?\d+)/);
  const pvMatch = line.match(/\bpv\s+(.+)$/);
  if (!depthMatch || !multipvMatch || !pvMatch) return null;

  return {
    depth: Number(depthMatch[1]),
    multipv: Number(multipvMatch[1]),
    score: cpMatch ? Number(cpMatch[1]) : null,
    mate: mateMatch ? Number(mateMatch[1]) : null,
    pv: pvMatch[1].trim().split(/\s+/).filter(Boolean),
    unfinished: /\b(?:lower|upper)bound\b/.test(line),
  };
}

/**
 * What the engine says about one position, a line for each rank.
 *
 * When its time runs out in the middle of a depth, the last line of a rank can
 * be one it was still working on: marked as a bound, and cut after a move or
 * two. Its rank and score are the newest there are, so they count. The moves
 * come from the last finished line that starts the same way. Dropping the cut
 * line instead would lose its move whenever it had just changed rank.
 */
class EngineLines {
  private ranks = new Map<number, AnalysisSnapshot>();
  private finished = new Map<string, string[]>();

  read(text: string): void {
    const info = parseInfoLine(text);
    if (!info || info.depth < 8 || !info.pv.length) return;
    const { unfinished, ...line } = info;
    if (!unfinished) this.finished.set(line.pv[0], line.pv);
    const known = this.finished.get(line.pv[0]);
    if (known && known.length > line.pv.length) line.pv = known;
    const existing = this.ranks.get(line.multipv);
    if (!existing || line.depth >= existing.depth) this.ranks.set(line.multipv, line);
  }

  /** The lines so far. Starts over for the next position. */
  take(): Map<number, AnalysisSnapshot> {
    const lines = this.ranks;
    this.ranks = new Map();
    this.finished = new Map();
    return lines;
  }
}

export class StockfishClient {
  private worker: Worker | null = null;
  private ready = false;
  private pendingResolve: ((value: Map<number, AnalysisSnapshot>) => void) | null = null;
  private pendingReject: ((reason?: unknown) => void) | null = null;
  private lines = new EngineLines();
  private lastReadyTimer: number | null = null;

  async init() {
    if (this.worker) return;
    if (typeof window === 'undefined' || typeof Worker === 'undefined') {
      throw new Error('Stockfish requires a browser with Web Worker support.');
    }

    this.worker = new Worker(STOCKFISH_PUBLIC_PATH);
    this.worker.onmessage = (event: MessageEvent<string>) => {
      const line = String(event.data || '').trim();
      if (!line) return;
      if (line === 'uciok') {
        this.worker?.postMessage('isready');
        return;
      }
      if (line === 'readyok') {
        // Just flip the flag — the init poll tick (every 50ms) sees it and
        // resolves. The original code also cleared the scheduled tick here,
        // which orphaned the init promise forever: readyok almost always
        // arrives while a tick is pending, so init would hang and callers'
        // outer timeouts fired instead ("Stockfish generation timed out").
        this.ready = true;
        return;
      }
      this.lines.read(line);
      if (line.startsWith('bestmove')) {
        const resolve = this.pendingResolve;
        this.pendingResolve = null;
        this.pendingReject = null;
        resolve?.(this.lines.take());
      }
    };
    this.worker.onerror = (event) => {
      const reject = this.pendingReject;
      this.pendingResolve = null;
      this.pendingReject = null;
      reject?.(event.message || 'Stockfish worker failed');
    };

    this.worker.postMessage('uci');
    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        if (this.ready) {
          resolve();
          return;
        }
        if (Date.now() - started > 15000) {
          reject(new Error('Stockfish failed to initialize.'));
          return;
        }
        this.lastReadyTimer = window.setTimeout(tick, 50);
      };
      tick();
    });

    this.worker.postMessage('setoption name Threads value 1');
    this.worker.postMessage('setoption name Hash value 16');
  }

  /**
   * Analyze a position. `movetimeMs` bounds wall-clock per position (the
   * search stops at depth OR movetime, whichever comes first) — essential
   * when verifying a batch of a hundred positions in the background.
   * `lines` is how many of the best moves to work out.
   */
  async analyzeFen(fen: string, depth = 18, movetimeMs?: number, lines = 2): Promise<Map<number, AnalysisSnapshot>> {
    await this.init();
    if (!this.worker) throw new Error('Stockfish worker unavailable');
    this.lines.take();
    this.worker.postMessage('ucinewgame');
    this.worker.postMessage(`position fen ${fen}`);
    this.worker.postMessage(`setoption name MultiPV value ${lines}`);

    return new Promise<Map<number, AnalysisSnapshot>>((resolve, reject) => {
      const hardStop = movetimeMs ? movetimeMs + 5000 : 20000;
      let giveUp: number | undefined;
      const softTimer = window.setTimeout(() => {
        this.worker?.postMessage('stop');
        // An engine that ignores "stop" is hung. Fail the call so the caller
        // can replace the client instead of waiting forever.
        giveUp = window.setTimeout(() => {
          this.pendingResolve = null;
          this.pendingReject = null;
          reject(new Error('Stockfish stopped responding.'));
        }, 3000);
      }, hardStop);
      const clear = () => {
        window.clearTimeout(softTimer);
        window.clearTimeout(giveUp);
      };
      this.pendingResolve = (value) => { clear(); resolve(value); };
      this.pendingReject = (reason) => { clear(); reject(reason); };
      const goCmd = movetimeMs ? `go depth ${depth} movetime ${movetimeMs}` : `go depth ${depth}`;
      this.worker?.postMessage(goCmd);
    });
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
    this.pendingResolve = null;
    this.pendingReject = null;
    this.lines.take();
  }
}

// ── Live analysis (study panel) ─────────────────────────────────────────────

export interface LiveLine {
  multipv: number;
  depth: number;
  score: number | null; // centipawns, side to move
  mate: number | null;  // moves to mate, side to move
  pv: string[];
}

/**
 * Streaming engine for the study panel: call `analyze` every time the position
 * changes and only lines for the latest position are reported. A running
 * search is stopped first, and its leftover output is dropped until the engine
 * confirms with "bestmove" — otherwise the old position's score would flash up
 * against the new board.
 */
export class LiveEngine {
  private worker: Worker | null = null;
  private ready = false;
  private searching = false;
  private stale = false;
  private queued: string | null = null;
  private lines = new Map<number, LiveLine>();
  private failTimer: number | null = null;

  constructor(
    private readonly handlers: {
      onLines: (fen: string, lines: LiveLine[]) => void;
      onDone: (fen: string) => void;
      onError: (message: string) => void;
    },
    private readonly depth = 20,
    private readonly multipv = 3
  ) {}

  private current = '';

  analyze(fen: string): void {
    this.queued = fen;
    if (!this.worker) {
      this.start();
      return;
    }
    if (!this.ready) return;
    if (this.searching) {
      this.stale = true;
      this.worker.postMessage('stop');
      return;
    }
    this.startQueued();
  }

  dispose(): void {
    if (this.failTimer !== null) window.clearTimeout(this.failTimer);
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
    this.searching = false;
    this.queued = null;
  }

  private start(): void {
    try {
      this.worker = new Worker(STOCKFISH_PUBLIC_PATH);
    } catch {
      this.handlers.onError('The chess engine could not start in this browser.');
      return;
    }
    this.failTimer = window.setTimeout(() => {
      if (!this.ready) this.handlers.onError('The chess engine is taking too long to start.');
    }, 20000);
    this.worker.onerror = () => this.handlers.onError('The chess engine stopped unexpectedly.');
    this.worker.onmessage = (event: MessageEvent<string>) => this.onLine(String(event.data || '').trim());
    this.worker.postMessage('uci');
  }

  private onLine(line: string): void {
    if (line === 'uciok') {
      this.worker?.postMessage(`setoption name MultiPV value ${this.multipv}`);
      this.worker?.postMessage('setoption name Hash value 32');
      this.worker?.postMessage('isready');
      return;
    }
    if (line === 'readyok') {
      this.ready = true;
      if (this.failTimer !== null) window.clearTimeout(this.failTimer);
      this.startQueued();
      return;
    }
    if (line.startsWith('bestmove')) {
      this.searching = false;
      const wasStale = this.stale;
      this.stale = false;
      if (!wasStale) this.handlers.onDone(this.current);
      this.startQueued();
      return;
    }
    if (this.stale) return;
    const info = parseInfoLine(line);
    if (!info || info.depth < 6 || info.pv.length === 0) return;
    this.lines.set(info.multipv, info);
    this.handlers.onLines(
      this.current,
      Array.from(this.lines.values()).sort((a, b) => a.multipv - b.multipv)
    );
  }

  private startQueued(): void {
    if (!this.worker || this.queued === null) return;
    this.current = this.queued;
    this.queued = null;
    this.lines.clear();
    this.searching = true;
    this.worker.postMessage(`position fen ${this.current}`);
    this.worker.postMessage(`go depth ${this.depth}`);
  }
}
