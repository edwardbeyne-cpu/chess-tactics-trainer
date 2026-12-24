// lib/game-analysis.ts
// Checks the player's recent games with Stockfish: which tactical chances came
// up, which were taken, and puzzles built from the ones that were missed.

import { Chess, type Square } from "chess.js";

type Platform = "chesscom" | "lichess";
type GameResult = {
  pgn: string;
  playerColor: string;
  url?: string;
  timeClass?: string;
};

export interface PatternSummary {
  pattern: string;
  count: number;
  share: number;
}

export interface MissedTactic {
  pattern: string;
  fen: string;
  moveNumber?: number;
  /** Engine-verified fields (present when Stockfish confirmed the miss). */
  bestLine?: string[];
  evalGap?: number;
  rating?: number;
  engineVerified?: boolean;
  /** What happened in the game, for the "In your game" note after a puzzle. */
  playedSan?: string;
  bestSan?: string;
  gameUrl?: string;
  timeClass?: string;
}

export type GamePhase = "opening" | "middlegame" | "endgame";

/** How often a chance came up, and how often the player took it. */
export interface ChanceStat {
  found: number;
  missed: number;
}

export interface MotifStat extends ChanceStat {
  pattern: string;
}

/** Bump when the method changes, so stored results are recomputed. */
export const ANALYSIS_VERSION = 3;

export interface StoredGameAnalysis {
  version?: number;
  missedTactics: MissedTactic[];
  strengths: PatternSummary[];
  weaknesses: PatternSummary[];
  recommendation: string;
  platform: Platform;
  username: string;
  analyzedAt: string;
  gameCount: number;
  /** True when the miss list was verified by Stockfish rather than heuristics. */
  engineVerified?: boolean;
  /** v2: every tactical chance, found or missed. */
  motifs?: MotifStat[];
  phases?: Record<GamePhase, ChanceStat>;
  positionsChecked?: number;
  record?: { wins: number; losses: number; draws: number };
}

function parsePgnMoves(pgn: string): string[] {
  // Strip PGN headers (lines starting with [)
  const headerless = pgn.replace(/\[[^\]]*\]\s*/g, "");
  const cleaned = headerless
    .replace(/\{[^}]*\}/g, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/\$\d+/g, "")
    .replace(/\d+\.{1,3}/g, "")
    .replace(/1-0|0-1|1\/2-1\/2|\*/g, "")
    .trim();
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  const uci: string[] = [];
  const c = new Chess();
  for (const tok of tokens) {
    try {
      const m = c.move(tok);
      if (m) uci.push(m.from + m.to + (m.promotion ?? ""));
    } catch {
      // Skip unrecognized tokens but don't break — try the next one
      continue;
    }
  }
  return uci;
}

const PIECE_VALUES: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

// Get the values of opponent pieces that the piece at `square` can capture.
// Uses side-flip trick: temporarily switches the active color so we can query
// the piece's attacks from its current owner's perspective.
function getAttackedPieceValues(fen: string, square: string): number[] {
  try {
    const parts = fen.split(" ");
    // Flip active side so the piece at `square` belongs to the side to move
    parts[1] = parts[1] === "w" ? "b" : "w";
    parts[2] = "-"; // clear castling rights to avoid illegal-state errors
    parts[3] = "-"; // clear en passant
    const flippedFen = parts.join(" ");
    const c = new Chess(flippedFen);
    // Exclude king captures: in this deliberately illegal flipped position
    // chess.js DOES generate them, and counting the king here double-counts
    // checks (callers count the king separately via attackers()) — that bug
    // made every checking move classify as a "fork".
    return c.moves({ square: square as Square, verbose: true })
      .filter((m) => m.captured && m.captured !== "k")
      .map((m) => PIECE_VALUES[m.captured!] ?? 0);
  } catch {
    return [];
  }
}

// chess.js board(): board[0] = rank 8, board[7] = rank 1; file 0 = a, file 7 = h
function boardPieceAt(
  board: ReturnType<Chess["board"]>,
  file: number,
  rank: number
) {
  return board[7 - rank]?.[file] ?? null;
}

// Detect whether a pin opportunity exists in this position.
// A pin is when one of our sliding pieces (bishop/rook/queen) is on a ray that
// passes through exactly one opponent piece before hitting the opponent's king.
function hasPinOpportunity(fen: string): boolean {
  try {
    const c = new Chess(fen);
    const board = c.board();
    const sideToMove = fen.split(" ")[1] as "w" | "b";
    const opponentColor = sideToMove === "w" ? "b" : "w";

    // Find the opponent king
    let kingFile = -1;
    let kingRank = -1;
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = boardPieceAt(board, f, r);
        if (p && p.type === "k" && p.color === opponentColor) {
          kingFile = f;
          kingRank = r;
        }
      }
    }
    if (kingFile === -1) return false;

    // Walk each of the 8 rays outward from the king
    const rays: [number, number][] = [
      [1, 0], [-1, 0], [0, 1], [0, -1],
      [1, 1], [1, -1], [-1, 1], [-1, -1],
    ];

    for (const [df, dr] of rays) {
      const isDiagonal = df !== 0 && dr !== 0;
      let f = kingFile + df;
      let r = kingRank + dr;
      let opponentPiecesOnRay = 0;

      while (f >= 0 && f < 8 && r >= 0 && r < 8) {
        const p = boardPieceAt(board, f, r);
        if (p) {
          if (p.color === opponentColor) {
            opponentPiecesOnRay++;
            if (opponentPiecesOnRay > 1) break; // two opponent pieces: no pin
          } else {
            // Our piece — check if it can pin
            if (opponentPiecesOnRay === 1) {
              const canPin = isDiagonal
                ? p.type === "b" || p.type === "q"
                : p.type === "r" || p.type === "q";
              if (canPin) return true;
            }
            break;
          }
        }
        f += df;
        r += dr;
      }
    }
  } catch { /* ignore */ }
  return false;
}

// Detect whether a skewer opportunity exists in this position.
// A skewer is when our sliding piece attacks a high-value opponent piece (rook/queen/king)
// with another opponent piece behind it on the same ray.
function hasSkewerOpportunity(fen: string): boolean {
  try {
    const c = new Chess(fen);
    const board = c.board();
    const moves = c.moves({ verbose: true });

    for (const m of moves) {
      if (!["b", "r", "q"].includes(m.piece)) continue;
      if (!m.captured) continue;
      const capturedVal = PIECE_VALUES[m.captured] ?? 0;
      if (capturedVal < 5) continue; // skewer targets rook, queen, or king

      const toFile = m.to.charCodeAt(0) - "a".charCodeAt(0);
      const toRank = parseInt(m.to[1]) - 1;
      const fromFile = m.from.charCodeAt(0) - "a".charCodeAt(0);
      const fromRank = parseInt(m.from[1]) - 1;
      const stepFile = Math.sign(toFile - fromFile);
      const stepRank = Math.sign(toRank - fromRank);

      // Look beyond the captured piece along the same ray
      let f = toFile + stepFile;
      let r = toRank + stepRank;
      while (f >= 0 && f < 8 && r >= 0 && r < 8) {
        const p = boardPieceAt(board, f, r);
        if (p) {
          if (p.color !== m.color) return true; // opponent piece behind: skewer!
          break; // our own piece blocks
        }
        f += stepFile;
        r += stepRank;
      }
    }
  } catch { /* ignore */ }
  return false;
}

type TacticLabel = "fork" | "discovered attack" | "winning capture" | "pin" | "skewer";

// FAST tactic scanner — optimized for browser performance.
// Focuses on captures and checks — the moves most likely to be tactical.
function findAvailableTactics(fen: string): Map<TacticLabel, string[]> {
  const found = new Map<TacticLabel, string[]>();

  const addMove = (label: TacticLabel, uci: string) => {
    const arr = found.get(label) ?? [];
    arr.push(uci);
    found.set(label, arr);
  };

  try {
    const c = new Chess(fen);
    const allMoves = c.moves({ verbose: true });

    // Pre-filter to only tactical candidate moves: captures, knight moves, checks
    // This avoids cloning the board for quiet non-knight moves
    const candidates = allMoves.filter(
      (m) => m.captured || m.piece === "n" || m.piece === "q"
    );

    for (const m of candidates) {
      const moveUci = m.from + m.to + (m.promotion ?? "");

      // Winning capture: piece captures something worth more
      // PxN, PxB, PxR, PxQ, NxR, NxQ, BxR, BxQ, RxQ
      if (m.captured) {
        const capturedVal = PIECE_VALUES[m.captured] ?? 0;
        const attackerVal = PIECE_VALUES[m.piece] ?? 0;
        if (capturedVal > attackerVal) {
          addMove("winning capture", moveUci);
        }
      }

      // Fork detection: piece moves and attacks 2+ enemy pieces worth 3+
      // Only check knights and queens (most common fork pieces, worth the clone cost)
      if (m.piece === "n" || m.piece === "q") {
        const clone = new Chess(fen);
        clone.move(m);
        const attacked = getAttackedPieceValues(clone.fen(), m.to);
        const significantTargets = attacked.filter((v) => v >= 3);
        if (significantTargets.length >= 2) {
          // Extra filter: at least one target must be rook or queen
          if (attacked.some((v) => v >= 5)) {
            addMove("fork", moveUci);
          }
        }

        // Check + attack = discovered attack pattern
        if (clone.inCheck() && attacked.some((v) => v >= 3)) {
          addMove("discovered attack", moveUci);
        }
      }
    }
  } catch { /* ignore malformed positions */ }

  return found;
}

// ── Position collection ─────────────────────────────────────────────────────

interface ScanPosition {
  game: number;
  fen: string;
  playedUci: string;
  playedSan: string;
  moveNumber: number;
  /** Square the opponent just captured on: retaking there is routine. */
  recaptureSquare: string | null;
}

// Cooperative yield that is NOT subject to background-tab timer throttling.
// setTimeout(0) in a backgrounded Chrome tab can be clamped to once per
// MINUTE, which made a 6-second scan appear to hang forever. MessageChannel
// posts a macrotask that fires immediately regardless of tab visibility.
function yieldToEventLoop(): Promise<void> {
  if (typeof MessageChannel === "undefined") {
    return new Promise((r) => setTimeout(r, 0));
  }
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      resolve();
    };
    ch.port2.postMessage(null);
  });
}

const SKIP_OPENING_PLIES = 12;

/** Every position where the player had a choice to make, after the opening. */
async function collectPlayerPositions(games: GameResult[]): Promise<ScanPosition[]> {
  const out: ScanPosition[] = [];
  for (let g = 0; g < games.length; g++) {
    await yieldToEventLoop();
    const me = games[g].playerColor.toLowerCase().startsWith("w") ? "w" : "b";
    const c = new Chess();
    let recaptureSquare: string | null = null;
    const moves = parsePgnMoves(games[g].pgn);
    for (let i = 0; i < moves.length; i++) {
      const uci = moves[i];
      const fen = c.fen();
      const isPlayer = c.turn() === me;
      const hasChoice = isPlayer && i >= SKIP_OPENING_PLIES && c.moves().length > 1;
      let mv: ReturnType<Chess["move"]>;
      try {
        mv = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
      } catch {
        break;
      }
      if (hasChoice) {
        out.push({
          game: g, fen, playedUci: uci, playedSan: mv.san,
          moveNumber: Math.floor(i / 2) + 1, recaptureSquare,
        });
      }
      recaptureSquare = mv.captured ? mv.to : null;
    }
  }
  return out;
}

function phaseOf(fen: string, moveNumber: number): GamePhase {
  const pieces = fen.split(" ")[0].replace(/[^nbrqNBRQ]/g, "").length;
  if (pieces <= 6) return "endgame";
  return moveNumber <= 12 ? "opening" : "middlegame";
}

function sanOf(fen: string, uci: string): string | undefined {
  try {
    return new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined }).san;
  } catch {
    return undefined;
  }
}

// ── Motif classification of an engine line ──────────────────────────────────

function isSmotheredMate(mated: Chess): boolean {
  // Mated king has every adjacent square occupied by its own pieces.
  const board = mated.board();
  const color = mated.turn();
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const p = boardPieceAt(board, f, r);
      if (p && p.type === "k" && p.color === color) {
        for (let df = -1; df <= 1; df++) {
          for (let dr = -1; dr <= 1; dr++) {
            if (df === 0 && dr === 0) continue;
            const nf = f + df, nr = r + dr;
            if (nf < 0 || nf > 7 || nr < 0 || nr > 7) continue;
            const adj = boardPieceAt(board, nf, nr);
            if (!adj || adj.color !== color) return false;
          }
        }
        return true;
      }
    }
  }
  return false;
}

/** Shut in by its own pieces on its first rank, and mated along that rank. */
function isBackRankMate(mated: Chess, matingSquare: string): boolean {
  const color = mated.turn();
  const king = mated.findPiece({ type: "k", color })[0];
  const [home, front] = color === "w" ? ["1", "2"] : ["8", "7"];
  if (king?.[1] !== home || matingSquare[1] !== home) return false;
  const file = king.charCodeAt(0);
  return [file - 1, file, file + 1].some((f) => mated.get(`${String.fromCharCode(f)}${front}` as Square)?.color === color);
}

// Walk a ray from `square`; returns the first two pieces encountered in order.
function piecesOnRay(c: Chess, square: string, df: number, dr: number) {
  const board = c.board();
  const out: Array<{ type: string; color: string }> = [];
  let f = square.charCodeAt(0) - 97 + df;
  let r = parseInt(square[1]) - 1 + dr;
  while (f >= 0 && f < 8 && r >= 0 && r < 8) {
    const p = boardPieceAt(board, f, r);
    if (p) {
      out.push(p);
      if (out.length >= 2) break;
    }
    f += df;
    r += dr;
  }
  return out;
}

const SLIDER_RAYS: Record<string, [number, number][]> = {
  b: [[1, 1], [1, -1], [-1, 1], [-1, -1]],
  r: [[1, 0], [-1, 0], [0, 1], [0, -1]],
  q: [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]],
};

// After our slider lands on `to`: pin = first opp piece then opp king behind;
// skewer = first opp piece (value ≥5 incl. king) with a lesser opp piece behind.
function sliderCreatesPinOrSkewer(afterFen: string, to: string, sliderType: string, ourColor: string): "pin" | "skewer" | null {
  if (!SLIDER_RAYS[sliderType]) return null;
  try {
    const c = new Chess(afterFen);
    for (const [df, dr] of SLIDER_RAYS[sliderType]) {
      const ray = piecesOnRay(c, to, df, dr);
      if (ray.length < 2) continue;
      const [front, back] = ray;
      if (front.color === ourColor || back.color === ourColor) continue;
      if (back.type === "k") return "pin";
      const frontVal = PIECE_VALUES[front.type] ?? 0;
      const backVal = PIECE_VALUES[back.type] ?? 0;
      if (frontVal >= 5 && backVal < frontVal) return "skewer";
    }
  } catch { /* ignore */ }
  return null;
}

// Does one of our sliders (not the moved piece) attack through the vacated
// square at an opponent rook/queen/king? → discovered attack/check.
function detectDiscovered(afterFen: string, vacated: string, movedTo: string, ourColor: string): "check" | "attack" | null {
  try {
    const c = new Chess(afterFen);
    const board = c.board();
    const vf = vacated.charCodeAt(0) - 97;
    const vr = parseInt(vacated[1]) - 1;

    for (const [df, dr] of SLIDER_RAYS.q) {
      // Walk backwards from the vacated square to find one of our sliders
      let f = vf - df, r = vr - dr;
      let slider: { type: string; color: string } | null = null;
      while (f >= 0 && f < 8 && r >= 0 && r < 8) {
        const p = boardPieceAt(board, f, r);
        if (p) {
          const isOurs = p.color === ourColor;
          const coversDir = (df !== 0 && dr !== 0)
            ? (p.type === "b" || p.type === "q")
            : (p.type === "r" || p.type === "q");
          if (isOurs && coversDir) slider = p;
          break;
        }
        f -= df; r -= dr;
      }
      if (!slider) continue;

      // Walk forwards from the vacated square to the first piece
      f = vf + df; r = vr + dr;
      while (f >= 0 && f < 8 && r >= 0 && r < 8) {
        const p = boardPieceAt(board, f, r);
        if (p) {
          if (p.color !== ourColor) {
            if (p.type === "k") return "check";
            if ((PIECE_VALUES[p.type] ?? 0) >= 5) return "attack";
          }
          break;
        }
        f += df; r += dr;
      }
    }
  } catch { /* ignore */ }
  return null;
}

/**
 * Classify the tactical motif of an engine best line, returning a display
 * label. Falls back to the kind of move (capture, check, promotion, quiet)
 * when no specific motif is recognized.
 */
export function classifyMotif(fen: string, pv: string[], mate: number | null): string {
  try {
    const c = new Chess(fen);
    const first = pv[0];
    const from = first.slice(0, 2);
    const to = first.slice(2, 4);
    const firstMove = c.move({ from, to, promotion: first.length === 5 ? first[4] : undefined });
    if (!firstMove) return "Winning Captures";
    const ourColor = firstMove.color;
    const afterFen = c.fen();

    // ── Mate motifs: play the PV out and inspect the mating pattern ──
    if (mate !== null && mate > 0) {
      const cm = new Chess(fen);
      let lastMove: ReturnType<Chess["move"]> | null = null;
      try {
        for (const uci of pv) {
          lastMove = cm.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length === 5 ? uci[4] : undefined });
        }
      } catch { /* partial PV — fall through */ }
      if (cm.isCheckmate() && lastMove) {
        if (lastMove.piece === "n" && isSmotheredMate(cm)) return "Smothered Mates";
        if ((lastMove.piece === "r" || lastMove.piece === "q") && isBackRankMate(cm, lastMove.to)) return "Back Rank Mates";
        return "Checkmates";
      }
    }

    // ── Fork: moved piece attacks 2+ valuable targets (check counts as one) ──
    const attackedVals = getAttackedPieceValues(afterFen, to);
    const givesCheck = c.inCheck();
    // Does the moved piece itself attack the enemy king? (chess.js never
    // generates king captures, so getAttackedPieceValues can't tell us.)
    const oppColor = ourColor === "w" ? "b" : "w";
    const kingSquares = c.findPiece({ type: "k", color: oppColor });
    const movedAttacksKing =
      kingSquares.length > 0 &&
      c.attackers(kingSquares[0], ourColor).includes(to as Square);
    const bigTargets = attackedVals.filter((v) => v >= 3).length + (movedAttacksKing ? 1 : 0);
    if (bigTargets >= 2) return "Fork";

    // ── Discovered check / attack ──
    if (givesCheck && !movedAttacksKing) return "Discovered Checks";
    const disc = detectDiscovered(afterFen, from, to, ourColor);
    if (disc === "attack") return "Discovered Attacks";

    // ── Pin / skewer created by the moved slider ──
    if (["b", "r", "q"].includes(firstMove.piece)) {
      const ps = sliderCreatesPinOrSkewer(afterFen, to, firstMove.piece, ourColor);
      if (ps === "pin") return "Pin";
      if (ps === "skewer") return "Skewer";
    }

    if (firstMove.captured) return "Winning Captures";
    if (givesCheck) return "Checks";
    return firstMove.promotion ? "Promotion" : "Quiet Moves";
  } catch {
    return "Winning Captures";
  }
}

// ── Engine scan ─────────────────────────────────────────────────────────────

const SCAN_DEPTH = 13;
const SCAN_MOVETIME_MS = 1500;
/** The best move must beat the second best by this much to count as a chance. */
const MIN_GAP_CP = 150;
/** Already this far ahead without the tactic: missing it teaches nothing. */
const ALREADY_WINNING_CP = 500;
const MAX_SOLUTION_PLIES = 5;

type ProgressFn = (done: number, total: number) => void;

function engineCount(): number {
  const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 2 : 2;
  return Math.max(1, Math.min(4, Math.floor(cores / 2)));
}

interface ScanResult {
  missed: MissedTactic[];
  motifs: MotifStat[];
  phases: Record<GamePhase, ChanceStat>;
  positionsChecked: number;
}

/**
 * Check every one of the player's moves with Stockfish. A "chance" is a
 * position where one move was clearly best; it was found if the player chose
 * it and missed otherwise. Counting both is what makes a real miss rate (and
 * real strengths) possible.
 *
 * Earlier versions guessed at interesting positions first and only checked
 * 120 of them. On 50 real games that kept 4 misses out of 37.
 */
async function scanGames(games: GameResult[], onProgress?: ProgressFn): Promise<ScanResult> {
  const engine = await import("@/lib/stockfish-client");
  const { scoreToCentipawns, estimateRating } = engine;
  const positions = await collectPlayerPositions(games);

  const motifs = new Map<string, MotifStat>();
  const phases: ScanResult["phases"] = {
    opening: { found: 0, missed: 0 },
    middlegame: { found: 0, missed: 0 },
    endgame: { found: 0, missed: 0 },
  };
  const missed: Array<{ order: number; tactic: MissedTactic }> = [];
  let next = 0;
  let done = 0;
  let checked = 0;

  type Client = InstanceType<typeof engine.StockfishClient>;

  const chanceAt = async (client: Client, fen: string) => {
    const snaps = await client.analyzeFen(fen, SCAN_DEPTH, SCAN_MOVETIME_MS);
    const best = snaps.get(1);
    const bestCp = scoreToCentipawns(best);
    const secondCp = scoreToCentipawns(snaps.get(2));
    if (!best?.pv.length || bestCp === null) return null;
    const gap = secondCp === null ? null : bestCp - secondCp;
    return { best, bestCp, secondCp, gap };
  };

  /** Extend past the first move only while the follow-up is also forced. */
  const buildLine = async (client: Client, fen: string, firstMove: string): Promise<string[]> => {
    const line = [firstMove];
    const c = new Chess(fen);
    const play = (uci: string) =>
      c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
    try {
      play(firstMove);
      while (line.length + 2 <= MAX_SOLUTION_PLIES && !c.isGameOver()) {
        const reply = (await chanceAt(client, c.fen()))?.best.pv[0];
        if (!reply) break;
        play(reply);
        if (c.isGameOver()) break;
        const follow = await chanceAt(client, c.fen());
        if (!follow || follow.gap === null || follow.gap < MIN_GAP_CP || follow.bestCp < -50) break;
        line.push(reply, follow.best.pv[0]);
        play(follow.best.pv[0]);
      }
    } catch { /* keep the part that worked */ }
    return line;
  };

  const work = async () => {
    let client = new engine.StockfishClient();
    try {
      await client.init();
      while (next < positions.length) {
        const order = next++;
        const pos = positions[order];
        try {
          const r = await chanceAt(client, pos.fen);
          checked++;
          const isChance = r !== null && r.gap !== null && r.gap >= MIN_GAP_CP &&
            r.bestCp >= -50 && (r.secondCp ?? 0) < ALREADY_WINNING_CP;
          if (r && isChance && r.best.pv[0].slice(2, 4) !== pos.recaptureSquare) {
            const bestUci = r.best.pv[0];
            const pattern = classifyMotif(pos.fen, r.best.pv, r.best.mate);
            const stat = motifs.get(pattern) ?? { pattern, found: 0, missed: 0 };
            motifs.set(pattern, stat);
            const phase = phases[phaseOf(pos.fen, pos.moveNumber)];
            if (bestUci === pos.playedUci) {
              stat.found++;
              phase.found++;
            } else {
              stat.missed++;
              phase.missed++;
              const bestLine = await buildLine(client, pos.fen, bestUci);
              const game = games[pos.game];
              missed.push({
                order,
                tactic: {
                  pattern,
                  fen: pos.fen,
                  moveNumber: pos.moveNumber,
                  bestLine,
                  evalGap: Math.round(Math.min(r.gap ?? 0, 100000)),
                  rating: estimateRating(r.bestCp, r.gap ?? 0, r.best.depth, bestLine.length),
                  engineVerified: true,
                  playedSan: pos.playedSan,
                  bestSan: sanOf(pos.fen, bestUci),
                  gameUrl: game.url,
                  timeClass: game.timeClass,
                },
              });
            }
          }
        } catch (err) {
          // A hung engine must not end the scan: replace it and carry on.
          console.warn("[CTT] engine restarted during scan", err);
          client.dispose();
          client = new engine.StockfishClient();
          await client.init();
        }
        done++;
        if (done % 10 === 0 || done === positions.length) onProgress?.(done, positions.length);
      }
    } catch (err) {
      // This engine couldn't start (slow download, little memory). The others
      // take over its share; it only matters if none of them is left.
      console.warn("[CTT] one engine dropped out of the scan", err);
    } finally {
      client.dispose();
    }
  };

  onProgress?.(0, positions.length);
  await Promise.all(Array.from({ length: engineCount() }, work));
  if (next < positions.length || (positions.length > 0 && checked === 0)) {
    throw new Error("The chess engine could not check the games.");
  }

  return {
    // Games arrive newest first, so this keeps the most recent misses on top.
    missed: missed.sort((a, b) => a.order - b.order).map((m) => m.tactic),
    motifs: Array.from(motifs.values()).sort((a, b) => b.missed - a.missed || a.found - b.found),
    phases,
    positionsChecked: checked,
  };
}

/** Needs a few chances before "good at this" means anything. */
const MIN_CHANCES_FOR_STRENGTH = 5;

export function summarizeMotifs(motifs: MotifStat[]): {
  strengths: PatternSummary[];
  weaknesses: PatternSummary[];
  recommendation: string;
} {
  const totalMissed = motifs.reduce((n, m) => n + m.missed, 0);
  const isStrength = (m: MotifStat) =>
    m.found + m.missed >= MIN_CHANCES_FOR_STRENGTH && m.found / (m.found + m.missed) >= 0.7;
  const weaknesses = motifs
    .filter((m) => m.missed > 0 && !isStrength(m))
    .sort((a, b) => b.missed - a.missed || a.found - b.found)
    .slice(0, 3)
    .map((m) => ({ pattern: m.pattern, count: m.missed, share: m.missed / totalMissed }));
  const strengths = motifs
    .filter(isStrength)
    .sort((a, b) => b.found / (b.found + b.missed) - a.found / (a.found + a.missed))
    .slice(0, 3)
    .map((m) => ({ pattern: m.pattern, count: m.found, share: m.found / (m.found + m.missed) }));
  const top = motifs.find((m) => m.pattern === weaknesses[0]?.pattern);
  const recommendation = top
    ? `${top.pattern}: you missed ${top.missed} of ${top.missed + top.found} chances. Your set leans toward these.`
    : "No missed tactics in these games.";
  return { strengths, weaknesses, recommendation };
}

function gameRecord(games: GameResult[]): { wins: number; losses: number; draws: number } {
  const record = { wins: 0, losses: 0, draws: 0 };
  for (const g of games) {
    const result = /\[Result "([^"]+)"\]/.exec(g.pgn)?.[1];
    const white = g.playerColor.toLowerCase().startsWith("w");
    if (result === "1/2-1/2") record.draws++;
    else if (result === "1-0") record[white ? "wins" : "losses"]++;
    else if (result === "0-1") record[white ? "losses" : "wins"]++;
  }
  return record;
}

export async function fetchRecentGames(
  username: string,
  platform: Platform = "chesscom"
): Promise<GameResult[]> {
  if (platform === "chesscom") {
    const archivesRes = await fetch(
      `https://api.chess.com/pub/player/${username.toLowerCase()}/games/archives`,
      { headers: { Accept: "application/json" }, redirect: "follow" }
    );
    if (!archivesRes.ok) throw new Error(`Chess.com answered ${archivesRes.status}`);
    const { archives } = (await archivesRes.json()) as { archives: string[] };
    if (!archives?.length) return [];

    const reversed = [...archives].reverse();
    const allGames: GameResult[] = [];
    let failedMonths = 0;

    for (const archive of reversed) {
      if (allGames.length >= 50) break;
      const res = await fetch(archive, {
        headers: { Accept: "application/json" }, redirect: "follow",
      });
      if (!res.ok) { failedMonths++; continue; }
      const { games } = (await res.json()) as {
        games: Array<{
          pgn: string;
          url?: string;
          rules?: string;
          time_class?: string;
          white: { username: string };
          black: { username: string };
        }>;
      };
      if (!games?.length) continue;

      for (const g of [...games].reverse()) {
        // Variants and games from a set-up position would be replayed from the
        // wrong start, giving positions that never happened.
        if (!g.pgn || /\[FEN "/.test(g.pgn) || (g.rules && g.rules !== "chess")) continue;
        allGames.push({
          pgn: g.pgn,
          url: g.url,
          timeClass: g.time_class,
          playerColor:
            g.white.username.toLowerCase() === username.toLowerCase()
              ? "white"
              : "black",
        });
        if (allGames.length >= 50) break;
      }
    }

    // Half a download would replace a good result with a misleading one.
    if (allGames.length < 50 && failedMonths > 0) throw new Error("Chess.com did not return all the games");
    return allGames;
  }

  // Lichess
  const res = await fetch(
    `https://lichess.org/api/games/user/${username}?max=50&pgnInJson=true&clocks=false&evals=false&opening=false`,
    { headers: { Accept: "application/x-ndjson" } }
  );
  if (!res.ok) return [];
  const text = await res.text();
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        const game = JSON.parse(line);
        const pgn = game.pgn || "";
        const whiteName =
          game.players?.white?.user?.name?.toLowerCase() || "";
        return {
          pgn,
          playerColor:
            whiteName === username.toLowerCase() ? "white" : "black",
        };
      } catch {
        return null;
      }
    })
    .filter((x): x is GameResult => x !== null && Boolean(x.pgn));
}

// ── Threat Detection puzzle builder ──────────────────────────────────────────
//
// Walks the opponent's turns in each game. When the opponent had a fork/pin/skewer
// AND actually played it, record the position BEFORE their move as a defensive puzzle.
// This gives real "your opponent just played a tactic — defend it" positions from your games.

export const THREAT_DETECTION_GAMES_KEY = "ctt_threat_detection_game_puzzles";

export interface GameThreatPuzzle {
  id: string;
  fen: string;           // position before opponent's threatening move (where player must defend)
  defenderFen: string;   // position after opponent's move (what player sees)
  attackerMove: string;  // UCI of the opponent's threatening move
  threatType: string;    // "fork" | "pin" | "skewer"
  orientation: "white" | "black";  // player's perspective
  acceptableDefenseMoves: string[];  // moves[next] from the game = what was actually played
  rating?: number;
  source: string;        // "chesscom:username"
}

const THREAT_PATTERNS = ["fork", "pin", "skewer"] as const;
type ThreatPattern = (typeof THREAT_PATTERNS)[number];

function detectOpponentThreat(fen: string): { pattern: ThreatPattern; moves: string[] } | null {
  const tactics = findAvailableTactics(fen);
  for (const pattern of THREAT_PATTERNS) {
    if (tactics.has(pattern as TacticLabel)) {
      return { pattern: pattern as ThreatPattern, moves: tactics.get(pattern as TacticLabel)! };
    }
  }
  // Also check pin and skewer via their dedicated functions (findAvailableTactics misses some)
  if (hasPinOpportunity(fen)) return { pattern: "pin", moves: [] };
  if (hasSkewerOpportunity(fen)) return { pattern: "skewer", moves: [] };
  return null;
}

export async function buildThreatDetectionPuzzlesFromGames(
  games: Array<{ pgn: string; playerColor: string }>,
  source: string
): Promise<GameThreatPuzzle[]> {
  const results: GameThreatPuzzle[] = [];
  let puzzleIdx = 0;

  for (const { pgn, playerColor } of games) {
    // Yield between games — same responsiveness concern as candidate collection.
    await yieldToEventLoop();
    const moves = parsePgnMoves(pgn);
    const isWhite = playerColor.toLowerCase().startsWith("w");
    const c = new Chess();
    let moveNum = 0;

    for (let i = 0; i < moves.length - 1; i++) {
      const uci = moves[i];
      moveNum++;
      const fenBeforeMove = c.fen();

      let moved;
      try {
        moved = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length === 5 ? uci[4] : undefined });
      } catch { break; }

      if (moveNum <= 12) continue; // skip opening

      const wasOpponentTurn = isWhite
        ? fenBeforeMove.split(" ")[1] === "b"
        : fenBeforeMove.split(" ")[1] === "w";

      if (!wasOpponentTurn) continue;

      // Check if opponent had a fork/pin/skewer AND the move they played is one of those threats
      const threat = detectOpponentThreat(fenBeforeMove);
      if (!threat) continue;

      // The move they played must be the threatening move (not just any move)
      // If findAvailableTactics gave us specific moves, verify the played move is one of them
      if (threat.moves.length > 0) {
        const normalize = (u: string) => u.replace(/undefined$/, "").toLowerCase();
        const playedNorm = normalize(uci);
        if (!threat.moves.some((m) => normalize(m) === playedNorm)) continue;
      }

      // The defending player's next move is what was actually played
      const nextMove = moves[i + 1];
      if (!nextMove) continue;

      const defenderFen = c.fen();
      const defenderSide = defenderFen.split(" ")[1];

      // Validate the defensive move is legal and purely defensive (quiet move)
      try {
        const defTest = new Chess(defenderFen);
        const defResult = defTest.move({
          from: nextMove.slice(0, 2),
          to: nextMove.slice(2, 4),
          promotion: nextMove.length === 5 ? nextMove[4] : undefined,
        });
        if (!defResult) continue;
        // Accept any legal move — it came from a real game, so it's a real defensive response
        // (unlike the Lichess inversion approach, we don't need to filter captures/checks)
      } catch { continue; }

      const orientation: "white" | "black" = isWhite ? "white" : "black";

      results.push({
        id: `threat-game-${puzzleIdx++}`,
        fen: fenBeforeMove,
        defenderFen,
        attackerMove: uci,
        threatType: threat.pattern,
        orientation,
        acceptableDefenseMoves: [nextMove],
        source,
      });

      if (results.length >= 200) break;
    }
    if (results.length >= 200) break;
  }

  console.log(`[CTT] Built ${results.length} threat detection puzzles from games`);
  return results;
}

export type AnalysisProgress =
  | { phase: "fetching" }
  | { phase: "checking"; done: number; total: number };

/** Written while a run is alive, so other tabs can tell running from crashed. */
export const ANALYSIS_HEARTBEAT_KEY = "ctt_analysis_heartbeat";

export async function runGameAnalysis(
  username: string,
  platform: Platform = "chesscom",
  onProgress?: (p: AnalysisProgress) => void
): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const debugLines: string[] = [];
  const dbg = (msg: string) => {
    debugLines.push(msg);
    console.log(msg);
    try { localStorage.setItem("ctt_analysis_debug", JSON.stringify(debugLines)); } catch { /* quota */ }
  };
  const beat = () => {
    try { localStorage.setItem(ANALYSIS_HEARTBEAT_KEY, String(Date.now())); } catch { /* quota */ }
  };
  const heartbeat = setInterval(beat, 2000);
  try {
    beat();
    localStorage.setItem("ctt_analysis_status", "running");
    onProgress?.({ phase: "fetching" });
    dbg(`[CTT] Starting game analysis v${ANALYSIS_VERSION} on ${platform}`);

    const games = await fetchRecentGames(username, platform);
    dbg(`[CTT] Fetched ${games.length} games`);
    if (games.length === 0) {
      localStorage.setItem("ctt_analysis_status", "empty");
      return false;
    }

    const scan = await scanGames(games, (done, total) => onProgress?.({ phase: "checking", done, total }));
    const missed = scan.missed;
    dbg(`[CTT] Checked ${scan.positionsChecked} positions: ${missed.length} missed chances`);

    const payload: StoredGameAnalysis = {
      version: ANALYSIS_VERSION,
      missedTactics: missed,
      ...summarizeMotifs(scan.motifs),
      motifs: scan.motifs,
      phases: scan.phases,
      positionsChecked: scan.positionsChecked,
      record: gameRecord(games),
      platform,
      username,
      analyzedAt: new Date().toISOString(),
      gameCount: games.length,
      engineVerified: true,
    };

    // NOTE: do NOT write ctt_custom_analysis here — that key belongs to
    // CustomPuzzles and uses a different schema (StoredAnalysis).
    localStorage.setItem("ctt_game_analysis", JSON.stringify(payload));

    // Auto-build own-game puzzles from the verified misses so the daily
    // training blend (generateMasterySet) and Custom Puzzles work with zero
    // manual steps. ctt_custom_queue is a string[] of puzzle ids (the old
    // code wrote objects here, which its consumer couldn't read).
    try {
      const { buildPuzzleFromVerifiedMiss } = await import("@/lib/custom-puzzle-generator");
      const generated = missed
        .map((m, i) => buildPuzzleFromVerifiedMiss(m, i))
        .filter((p): p is NonNullable<typeof p> => p !== null);
      // An existing Custom Puzzles drill keeps its puzzles until it is rebuilt there.
      if (generated.length > 0 && !localStorage.getItem("ctt_custom_mastery_set")) {
        localStorage.setItem("ctt_custom_puzzles_generated", JSON.stringify(generated));
        localStorage.setItem("ctt_custom_queue", JSON.stringify(generated.map((p) => p.id)));
        dbg(`[CTT] Auto-built ${generated.length} own-game puzzles from verified misses`);
      }
    } catch (autoErr) {
      // non-fatal — Custom Puzzles can still build on demand
      dbg(`[CTT] Auto-build of own-game puzzles failed: ${autoErr instanceof Error ? autoErr.message : autoErr}`);
    }

    // Last on purpose: "done" means the own-game puzzles are ready too, which
    // is what building Set 1 waits for.
    localStorage.setItem("ctt_analysis_status", "done");
    return true;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    dbg(`[CTT] Game analysis FAILED: ${errMsg}`);
    try { localStorage.setItem("ctt_analysis_status", "error"); } catch { /* quota */ }
    return false;
  } finally {
    clearInterval(heartbeat);
    try { localStorage.removeItem(ANALYSIS_HEARTBEAT_KEY); } catch { /* ignore */ }
  }
}
