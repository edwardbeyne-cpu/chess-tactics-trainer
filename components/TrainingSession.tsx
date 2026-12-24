"use client";

/**
 * Sprint 36 - Mastery Set Training System
 * 100-puzzle sets; each puzzle needs 3 correct solves under 10s (non-consecutive) to master.
 * Mix of tactic puzzles (~80%) and blunder-resistance positions (~20%).
 */

import { useState, useEffect, useRef, useCallback } from "react";
import { Chess } from "chess.js";
import ChessBoard from "@/components/ChessBoard";
import { TacticBoard, type TacticBoardProps } from "@/components/TacticBoard";
import StockfishAnalysis from "@/components/StockfishAnalysis";
import { loadPuzzleSettings, savePuzzleSettings, type PuzzleSettings } from "@/components/PuzzleSettingsModal";
import { cachedPuzzlesByTheme, type LichessCachedPuzzle } from "@/data/lichess-puzzles";
import { defaultFSRSState, inferFSRSFromLegacy, pickFromFeed } from "@/lib/fsrs";
import { computeScaffoldingArrows } from "@/lib/scaffolding";
import {
  getAllPatternStats,
  getMasteryProgress,
  saveMasteryProgress,
  getCurrentMasterySet,
  getMasteredCount,
  isSetComplete,
  recordMasteryAttempt,
  incrementDailySession,
  getDailySessionCompleted,
  recordActivityToday,
  getStreakData,
  getDailyTargetSettings,
  getCCTMode,
  saveCCTMode,
  getCCTNudgeCount,
  incrementCCTNudgeCount,
  getCCTSessionCount,
  incrementCCTSessionCount,
  recordPatternSolveTime,
  incrementPatternMasteryTotal,
  getTacticsRatingData,
  updateTacticsRating,
  type CCTMode,
  type MasteryPuzzle,
  type MasterySet,
  type MasteryProgress,
} from "@/lib/storage";

// ── Constants ──────────────────────────────────────────────────────────────

export { TacticBoard, type TacticBoardProps };

export const MASTERY_TIME_LIMIT_MS = 10000; // 10 seconds

// Persist puzzle IDs already shown today so a page reload / sign-in flow / any
// remount doesn't reset the de-dup tracker and re-serve the same puzzle.
const SEEN_TODAY_KEY = "ctt_training_seen_today";

function todayDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function loadSeenToday(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = localStorage.getItem(SEEN_TODAY_KEY);
    if (!raw) return new Set();
    const data = JSON.parse(raw) as { date?: string; ids?: string[] };
    if (data.date !== todayDateKey()) return new Set();
    return new Set(data.ids ?? []);
  } catch {
    return new Set();
  }
}

function saveSeenToday(ids: Set<string>): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(
      SEEN_TODAY_KEY,
      JSON.stringify({ date: todayDateKey(), ids: Array.from(ids) })
    );
  } catch {
    /* ignore */
  }
}

// ── Helpers ────────────────────────────────────────────────────────────────

function shuffleArray<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function applyFirstMove(fen: string, moves: string[]): { fen: string; solution: string[] } {
  if (!moves || moves.length < 2) return { fen, solution: moves };
  try {
    const chess = new Chess(fen);
    const opp = moves[0];
    chess.move({ from: opp.slice(0, 2), to: opp.slice(2, 4), promotion: opp[4] || undefined });
    return { fen: chess.fen(), solution: moves.slice(1) };
  } catch {
    return { fen, solution: moves };
  }
}

function uciToSan(fen: string, uci: string): string | null {
  try {
    const chess = new Chess(fen);
    const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
    return move?.san ?? null;
  } catch {
    return null;
  }
}

function applyUci(fen: string, uci: string): string | null {
  try {
    const chess = new Chess(fen);
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
    return chess.fen();
  } catch {
    return null;
  }
}

function getRandomLegalMove(fen: string, excludeUcis: string[]): string | null {
  try {
    const chess = new Chess(fen);
    const moves = chess.moves({ verbose: true });
    const candidates = moves.filter((m) => {
      const uci = `${m.from}${m.to}${m.promotion ?? ""}`;
      return !excludeUcis.includes(uci) && !excludeUcis.includes(`${m.from}${m.to}`);
    });
    if (candidates.length === 0) return null;
    const pick = candidates[Math.floor(Math.random() * candidates.length)];
    return `${pick.from}${pick.to}${pick.promotion ?? ""}`;
  } catch {
    return null;
  }
}

// ── Blunder Position Builder ────────────────────────────────────────────────

interface BlunderData {
  fen: string;
  choices: string[];
  choiceSquares?: string[];  // destination squares for visual board selection
  correctChoiceIndex: number;
  blunderExplanation: string;
  patternTag: string;
}

const BLUNDER_EXPLANATIONS: Record<string, string[]> = {
  fork: ["Taking that piece walks into a knight fork - you'd lose material", "Capturing there allows a fork on the next move"],
  pin: ["That move abandons the pinned piece - the opponent takes for free", "Moving that way walks into an absolute pin"],
  skewer: ["That move allows a skewer - your king runs, opponent takes the piece behind", "Retreating there sets up a skewer"],
  backRankMate: ["That greedy capture removes the back rank defender - checkmate follows", "Moving that piece exposes a back rank mate"],
  deflection: ["That move deflects your defender - leaving a key square unprotected"],
  overloading: ["That move overloads your piece - it can't defend two targets at once"],
  default: [
    "That greedy capture walks into a tactic - always check your opponent's responses",
    "Taking the material is tempting but creates a losing position",
    "The greedy capture ignores your opponent's tactical threat",
  ],
};

function getBlunderExplanation(themes: string[]): string {
  for (const t of themes) {
    const arr = BLUNDER_EXPLANATIONS[t];
    if (arr?.length) return arr[Math.floor(Math.random() * arr.length)];
  }
  const d = BLUNDER_EXPLANATIONS.default;
  return d[Math.floor(Math.random() * d.length)];
}

function buildBlunderData(raw: LichessCachedPuzzle): BlunderData | null {
  if (raw.moves.length < 2) return null;
  const afterOppFen = applyUci(raw.fen, raw.moves[0]);
  if (!afterOppFen) return null;

  const safeMove = raw.moves[1];
  const safeSan = uciToSan(afterOppFen, safeMove);
  if (!safeSan) return null;

  // Find a greedy blunder (capture != safe move)
  let blunderMove: string | null = null;
  try {
    const chess = new Chess(afterOppFen);
    const allMoves = chess.moves({ verbose: true });
    const captures = allMoves.filter((m) => {
      const uci = `${m.from}${m.to}`;
      return m.captured && uci !== safeMove.slice(0, 4);
    });
    if (captures.length > 0) {
      const pick = captures[Math.floor(Math.random() * captures.length)];
      blunderMove = `${pick.from}${pick.to}${pick.promotion ?? ""}`;
    }
  } catch { /* skip */ }
  if (!blunderMove) return null;

  const blunderSan = uciToSan(afterOppFen, blunderMove);
  if (!blunderSan) return null;

  const neutralMove = getRandomLegalMove(afterOppFen, [safeMove, blunderMove]);
  if (!neutralMove) return null;
  const neutralSan = uciToSan(afterOppFen, neutralMove);
  if (!neutralSan) return null;

  const rawChoices = shuffleArray([
    { san: safeSan, isSafe: true, toSquare: safeMove.slice(2, 4) },
    { san: blunderSan, isSafe: false, toSquare: blunderMove.slice(2, 4) },
    { san: neutralSan, isSafe: false, toSquare: neutralMove.slice(2, 4) },
  ]);

  const NOISE_TAGS = new Set(["short", "long", "middlegame", "endgame", "opening", "master",
    "masterVsMaster", "advantage", "crushing", "equality", "mate", "mateIn1", "mateIn2",
    "mateIn3", "mateIn4", "mateIn5", "sacrifice"]);

  return {
    fen: afterOppFen,
    choices: rawChoices.map((c) => c.san),
    choiceSquares: rawChoices.map((c) => c.toSquare),
    correctChoiceIndex: rawChoices.findIndex((c) => c.isSafe),
    blunderExplanation: getBlunderExplanation(raw.themes),
    patternTag: raw.themes.find((t) => !NOISE_TAGS.has(t)) ?? "tactics",
  };
}

// ── Set Generation ─────────────────────────────────────────────────────────

function computeBlunderRatio(): number {
  try {
    // Check calibration rating - high-rated players get fewer blunders
    const calibRaw = localStorage.getItem("ctt_calibration_rating");
    if (calibRaw) {
      const calib = parseInt(calibRaw, 10);
      if (!isNaN(calib) && calib >= 2000) return 0.1;
    }
    // Check custom blunder rate from Chess.com analysis
    const customRaw = localStorage.getItem("ctt_custom_analysis");
    if (customRaw) {
      const custom = JSON.parse(customRaw) as { blunderRate?: number };
      if (typeof custom.blunderRate === "number" && custom.blunderRate > 30) return 0.3;
    }
  } catch { /* ignore */ }
  return 0.2;
}

export function generateMasterySet(setNumber: number, carriedPuzzles: MasteryPuzzle[] = []): MasterySet {
  const calibRaw = localStorage.getItem("ctt_calibration_rating");
  const calibrationRating = calibRaw ? Math.max(400, parseInt(calibRaw, 10) || 800) : 800;
  // Difficulty tracks the LIVE tactics rating (updated on every training
  // solve), not a frozen calibration + blind per-set escalator. Sets draw
  // from [rating-200, rating+100] and are ordered ascending, so each session
  // starts ~200 below your level and ramps up.
  const liveRating = getTacticsRatingData().tacticsRating;
  const targetELO = liveRating > 400 ? liveRating : calibrationRating;
  // Lower-biased rating band: the session starts at ~target-200 and tops out
  // slightly above target. Puzzles are sorted ascending in pickNextPuzzleIdx
  // so the difficulty ramps up through the day. Fallback widens on the LOW
  // side only — it must never exceed RATING_CEILING (this is what let
  // 2300+ puzzles into 2000-rated sessions before).
  const RATING_FLOOR = targetELO - 200;
  const RATING_CEILING = targetELO + 100;
  const RATING_FALLBACK_FLOOR = Math.max(600, targetELO - 350);
  // Blunder puzzles removed from training set - standalone feature only
  const blunderCount = 0;
  const SET_SIZE = Math.min(30, Math.max(5, getDailyTargetSettings().dailyGoal));
  const newTacticCount = Math.max(0, SET_SIZE - carriedPuzzles.length);

  const usedIds = new Set<string>();
  // Mark carried puzzle IDs as used so new puzzles don't duplicate them
  for (const p of carriedPuzzles) {
    usedIds.add(p.id.replace(/^(tactic|blunder)_/, ""));
  }
  const puzzles: MasteryPuzzle[] = [];

  // ── Own-game puzzles first ──────────────────────────────────────────────
  // Engine-verified positions from the user's own games where they missed a
  // tactic. These ARE the "train what you miss" core — take up to 30% of the
  // set. Their fen already has the player to move and moves[0] is the
  // player's move (no applyFirstMove needed).
  const ownGameTarget = Math.round(newTacticCount * 0.3);
  try {
    const generatedRaw = localStorage.getItem("ctt_custom_puzzles_generated");
    if (generatedRaw && ownGameTarget > 0) {
      const generated = JSON.parse(generatedRaw) as Array<{
        id: string; fen: string; moves: string[]; rating?: number; pattern?: string;
      }>;
      const eligible = shuffleArray(
        (generated ?? []).filter(
          (p) => p && Array.isArray(p.moves) && p.moves.length > 0 && p.fen && !usedIds.has(p.id)
        )
      );
      for (const p of eligible) {
        if (puzzles.length >= ownGameTarget) break;
        // Defensive parity trim: solutions must end on the player's move
        // (odd length) or TacticBoard can never reach its completion check.
        const solution = p.moves.length % 2 === 0 ? p.moves.slice(0, -1) : p.moves;
        if (solution.length === 0) continue;
        puzzles.push({
          id: `tactic_${p.id}`,
          type: "tactic",
          puzzleData: {
            fen: p.fen,
            solution,
            rating: p.rating ?? 1500,
            theme: (p.pattern ?? "custom").toLowerCase(),
          },
          masteryHits: 0,
          lastSolvedAt: [],
          lastMasteryHitCounter: 0,
          attempts: 0,
          correctAttempts: 0,
          avgSolveTime: 0,
          lastAttemptAt: 0,
        });
        usedIds.add(p.id);
      }
    }
  } catch { /* malformed storage — skip own-game blend */ }

  // ── Tactic puzzles ──────────────────────────────────────────────────────
  const allThemes = Object.keys(cachedPuzzlesByTheme);

  // Map game analysis pattern labels (from the engine motif classifier) to
  // puzzle theme keys in the Lichess cache.
  const gameAnalysisToTheme: Record<string, string> = {
    "Fork": "fork",
    "Pin": "pin",
    "Skewer": "skewer",
    "Winning Captures": "fork",       // closest tactical theme
    "Discovered Attacks": "discoveredAttack",
    "Discovered Checks": "discoveredCheck",
    "Back Rank Mates": "backRankMate",
    "Smothered Mates": "smotheredMate",
    "Checkmates": "backRankMate",     // closest mate-heavy pool
    "Checks": "fork",                 // fallback
  };

  // Primary: use Chess.com game analysis weaknesses if available
  // This is the real-game data - what patterns the player actually misses
  let weakestThemes: string[] = [];
  try {
    const gameAnalysisRaw = localStorage.getItem("ctt_game_analysis") || localStorage.getItem("ctt_custom_analysis");
    if (gameAnalysisRaw) {
      const gameData = JSON.parse(gameAnalysisRaw) as {
        weaknesses?: Array<{ pattern: string; share: number }>;
      };
      if (gameData.weaknesses?.length) {
        weakestThemes = gameData.weaknesses
          .slice(0, 3)
          .map((w) => gameAnalysisToTheme[w.pattern] ?? w.pattern.toLowerCase())
          .filter((t) => allThemes.includes(t));
      }
    }
  } catch { /* ignore */ }

  // Fallback: use in-app training solve rates if no game analysis
  if (weakestThemes.length === 0) {
    const patternStats = getAllPatternStats();
    weakestThemes = patternStats
      .filter((s) => s.totalAttempts >= 3)
      .sort((a, b) => a.solveRate - b.solveRate)
      .slice(0, 3)
      .map((s) => s.theme.toLowerCase());
  }

  // If we have Chess.com game data, weight harder toward weaknesses (70%)
  // Otherwise use balanced 50/50 split for in-app training data
  const hasGameAnalysis = (() => {
    try { return !!localStorage.getItem("ctt_game_analysis"); } catch { return false; }
  })();
  const weakRatio = hasGameAnalysis ? 0.7 : 0.5;
  const weakTacticTarget = Math.round(newTacticCount * weakRatio);
  const spreadTacticTarget = newTacticCount - weakTacticTarget;

  // Select from weak patterns
  if (weakestThemes.length > 0) {
    const perWeak = Math.ceil(weakTacticTarget / weakestThemes.length);
    for (const theme of weakestThemes) {
      const pool = cachedPuzzlesByTheme[theme] ?? [];
      const eligible = pool.filter((p) => p.rating >= RATING_FLOOR && p.rating <= RATING_CEILING && !usedIds.has(p.id));
      const fallback = pool.filter((p) => p.rating >= RATING_FALLBACK_FLOOR && p.rating <= RATING_CEILING && !usedIds.has(p.id));
      const source = shuffleArray(eligible.length > 0 ? eligible : fallback);
      for (let i = 0; i < Math.min(perWeak, source.length) && puzzles.filter(p => p.type === "tactic").length < weakTacticTarget; i++) {
        const raw = source[i];
        if (usedIds.has(raw.id)) continue;
        const { fen, solution } = applyFirstMove(raw.fen, raw.moves);
        puzzles.push({
          id: `tactic_${raw.id}`,
          type: "tactic",
          puzzleData: { fen, solution, rating: raw.rating, theme },
          masteryHits: 0,
          lastSolvedAt: [],
          lastMasteryHitCounter: 0,
          attempts: 0,
          correctAttempts: 0,
          avgSolveTime: 0,
          lastAttemptAt: 0,
        });
        usedIds.add(raw.id);
      }
    }
  }

  // Fill remaining tactic slots from other patterns (spread)
  const otherThemes = shuffleArray(allThemes.filter((t) => !weakestThemes.includes(t)));
  let otherIdx = 0;
  while (puzzles.filter((p) => p.type === "tactic").length < newTacticCount && otherIdx < otherThemes.length * 5) {
    const theme = otherThemes[otherIdx % otherThemes.length];
    otherIdx++;
    const pool = cachedPuzzlesByTheme[theme] ?? [];
    const eligible = pool.filter((p) => p.rating >= RATING_FLOOR && p.rating <= RATING_CEILING && !usedIds.has(p.id));
    const fallback2 = pool.filter((p) => p.rating >= RATING_FALLBACK_FLOOR && p.rating <= RATING_CEILING && !usedIds.has(p.id));
    const source = eligible.length > 0 ? eligible : fallback2;
    if (source.length === 0) continue;
    const raw = source[Math.floor(Math.random() * source.length)];
    if (usedIds.has(raw.id)) continue;
    const { fen, solution } = applyFirstMove(raw.fen, raw.moves);
    puzzles.push({
      id: `tactic_${raw.id}`,
      type: "tactic",
      puzzleData: { fen, solution, rating: raw.rating, theme },
      masteryHits: 0,
      lastSolvedAt: [],
      lastMasteryHitCounter: 0,
      attempts: 0,
      correctAttempts: 0,
      avgSolveTime: 0,
      lastAttemptAt: 0,
    });
    usedIds.add(raw.id);
  }

  // ── Blunder positions ─────────────────────────────────────────────────
  const allThemesShuffled = shuffleArray(allThemes);
  let blunderAdded = 0;
  for (const theme of allThemesShuffled) {
    if (blunderAdded >= blunderCount) break;
    const pool = cachedPuzzlesByTheme[theme] ?? [];
    const eligible = shuffleArray(pool.filter((p) => p.moves.length >= 2 && !usedIds.has(p.id)));
    for (const raw of eligible) {
      if (blunderAdded >= blunderCount) break;
      if (usedIds.has(raw.id)) continue;
      const blunderData = buildBlunderData(raw);
      if (!blunderData) continue;
      puzzles.push({
        id: `blunder_${raw.id}`,
        type: "blunder",
        puzzleData: blunderData,
        masteryHits: 0,
        lastSolvedAt: [],
        lastMasteryHitCounter: 0,
        attempts: 0,
        correctAttempts: 0,
        avgSolveTime: 0,
        lastAttemptAt: 0,
      });
      usedIds.add(raw.id);
      blunderAdded++;
    }
  }

  const resetCarried = carriedPuzzles.map((p) => ({
    ...p, masteryHits: 0, lastSolvedAt: [], lastMasteryHitCounter: 0, attempts: 0, correctAttempts: 0,
  }));

  // Hard cap - never exceed SET_SIZE regardless of what loops produced.
  // Order ascending by rating: sessions start ~200 below your level and ramp
  // up (the feed picker serves new puzzles in set order).
  const puzzleRating = (p: MasteryPuzzle) =>
    (p.puzzleData as { rating?: number } | undefined)?.rating ?? 0;
  const finalPuzzles = [...resetCarried, ...shuffleArray(puzzles)]
    .slice(0, SET_SIZE)
    .sort((a, b) => puzzleRating(a) - puzzleRating(b));

  return {
    setNumber,
    createdAt: Date.now(),
    completedAt: null,
    targetELO,
    puzzles: finalPuzzles,
    blunderRatio: 0,
  };
}

// ── Puzzle Selection ────────────────────────────────────────────────────────

/**
 * Pick the next puzzle to show from the set.
 * - Skip mastered puzzles (masteryHits === 3)
 * - Prefer lowest masteryHits (0 → 1 → 2)
 * - Avoid puzzles already shown in the current session
 * Returns the index into set.puzzles, or -1 if all mastered.
 */
export function pickNextPuzzleIdx(set: MasterySet, lastShownId: string | null, seenIds: Set<string> = new Set()): number {
  const candidates = set.puzzles
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => p.masteryHits < 3 && p.id !== lastShownId && !seenIds.has(p.id));

  if (candidates.length === 0) {
    // All (other) puzzles mastered - check if last puzzle is also mastered
    const allMastered = set.puzzles.every((p) => p.masteryHits >= 3);
    if (allMastered) return -1;
    // Only one unmastered puzzle left - show it even if it was just shown
    const last = set.puzzles.findIndex((p) => p.masteryHits < 3);
    return last;
  }

  // Ramp-up: serve never-attempted puzzles first, in ascending rating order.
  // This makes the session start at the easy end of the set's rating band
  // (target - 200) and progress toward the top (target + 100), instead of
  // randomly hitting a hard puzzle as #1.
  const fresh = candidates.filter(({ p }) => p.attempts === 0);
  if (fresh.length > 0) {
    fresh.sort((a, b) => getMasteryPuzzleRating(a.p) - getMasteryPuzzleRating(b.p));
    return fresh[0].i;
  }

  // Once every puzzle has been attempted at least once, switch to FSRS-aware
  // selection for spaced-repetition scheduling of subsequent mastery hits.
  // Falls back to lowest-mastery-hit grouping when FSRS bucketing yields nothing.
  const pool = candidates.map(({ p, i }) => ({
    item: i,
    fsrs: ensureFSRSStateInline(p),
    difficulty: p.fsrs?.difficulty ?? 5,
    mastered: false,
  }));
  const result = pickFromFeed(pool);
  // `result.index` is a position in `pool`; the caller needs one in `set.puzzles`.
  if (result) return pool[result.index].item;

  // Fallback: original lowest-hits grouping
  const minHits = Math.min(...candidates.map(({ p }) => p.masteryHits));
  const group = candidates.filter(({ p }) => p.masteryHits === minHits);
  return group[Math.floor(Math.random() * group.length)].i;
}

function getMasteryPuzzleRating(p: MasteryPuzzle): number {
  if (p.type === "tactic" && p.puzzleData) {
    const data = p.puzzleData as { rating?: number };
    return data.rating ?? 0;
  }
  return 0;
}

// Inline FSRS state initialization for the picker (avoids storage save side-effect).
function ensureFSRSStateInline(p: MasteryPuzzle): import("@/lib/fsrs").FSRSState {
  if (p.fsrs) return p.fsrs;
  const next = p.attempts > 0
    ? inferFSRSFromLegacy(p)
    : defaultFSRSState();
  p.fsrs = next;
  return next;
}

// ── Progress Bar ────────────────────────────────────────────────────────────

function ProgressBar({ value, max, color = "#4ade80" }: { value: number; max: number; color?: string }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div style={{ backgroundColor: "#0f0f1a", borderRadius: "999px", height: "8px", overflow: "hidden", border: "1px solid #1e2a3a", flex: 1 }}>
      <div style={{ height: "100%", backgroundColor: color, borderRadius: "999px", width: `${pct}%`, transition: "width 0.4s ease" }} />
    </div>
  );
}

// ── Mastery Dots ────────────────────────────────────────────────────────────

function MasteryDots({ hits, size = 14 }: { hits: number; size?: number }) {
  return (
    <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          style={{
            width: size,
            height: size,
            borderRadius: "50%",
            backgroundColor: i < hits ? "#4ade80" : "transparent",
            border: `2px solid ${i < hits ? "#4ade80" : "#334155"}`,
            transition: "all 0.3s ease",
          }}
        />
      ))}
    </div>
  );
}

// ── Blunder Board ───────────────────────────────────────────────────────────

interface BlunderBoardProps {
  puzzleData: BlunderData;
  onResult: (correct: boolean) => void;
}

function BlunderBoard({ puzzleData, onResult }: BlunderBoardProps) {
  const [selectedChoice, setSelectedChoice] = useState<number | null>(null);
  const [revealed, setRevealed] = useState(false);
  const resultCalledRef = useRef(false);

  const [boardWidth, setBoardWidth] = useState(320);
  useEffect(() => {
    function getWidth() {
      const vw = typeof window !== "undefined" ? window.innerWidth : 320;
      if (vw < 640) return Math.min(vw - 16, 320);
      return 340;
    }
    setBoardWidth(getWidth());
    const handler = () => setBoardWidth(getWidth());
    window.addEventListener("resize", handler);
    return () => window.removeEventListener("resize", handler);
  }, []);

  function handleChoice(idx: number) {
    if (revealed) return;
    setSelectedChoice(idx);
    setRevealed(true);
    const correct = idx === puzzleData.correctChoiceIndex;
    if (!resultCalledRef.current) {
      resultCalledRef.current = true;
      // Give them 800ms to see the result before onResult triggers next puzzle
      setTimeout(() => onResult(correct), 800);
    }
  }

  const choiceLabels = ["A", "B", "C"];
  const isCorrect = selectedChoice === puzzleData.correctChoiceIndex;

  // Build highlight squares: blue dots for choices, green/red after reveal
  const highlightSquares: Record<string, { background: string; borderRadius: string }> = {};
  const squares = puzzleData.choiceSquares ?? [];
  squares.forEach((sq, idx) => {
    if (!sq) return;
    const isThis = selectedChoice === idx;
    const thisCorrect = idx === puzzleData.correctChoiceIndex;
    if (revealed) {
      if (thisCorrect) {
        highlightSquares[sq] = { background: "rgba(74,222,128,0.6)", borderRadius: "50%" };
      } else if (isThis) {
        highlightSquares[sq] = { background: "rgba(239,68,68,0.6)", borderRadius: "50%" };
      } else {
        highlightSquares[sq] = { background: "rgba(148,163,184,0.25)", borderRadius: "50%" };
      }
    } else {
      highlightSquares[sq] = { background: "rgba(96,165,250,0.55)", borderRadius: "50%" };
    }
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
      {/* Prompt */}
      <div style={{ textAlign: "center", padding: "0.5rem 0" }}>
        <div style={{ color: "#ef4444", fontWeight: "700", fontSize: "0.88rem", marginBottom: "0.15rem" }}>
          Blunder alert
        </div>
        <div style={{ color: "#64748b", fontSize: "0.78rem" }}>
          {revealed
            ? isCorrect ? "✓ Safe move - you avoided the blunder" : `✗ That's the blunder - ${puzzleData.blunderExplanation}`
            : "Tap the square you would play to - one of these moves loses material"}
        </div>
      </div>

      {/* Board with highlighted destination squares - user clicks a square */}
      <div style={{ display: "flex", justifyContent: "center" }}>
        <ChessBoard
          fen={puzzleData.fen}
          draggable={false}
          boardWidth={boardWidth}
          orientation={puzzleData.fen.includes(" b ") ? "black" : "white"}
          highlightSquares={highlightSquares}
          onMove={(from, to) => {
            if (revealed) return false;
            const idx = squares.indexOf(to);
            if (idx === -1) return false;
            handleChoice(idx);
            return false; // don't apply the move visually
          }}
        />
      </div>
    </div>
  );
}

// ── Feedback Overlay ────────────────────────────────────────────────────────

interface FeedbackOverlayProps {
  correct: boolean;
  masteryAwarded: boolean;
  overTimeLimit: boolean;
  newMasteryHits: number;
}

// ── Correct Banner (solid bar above board, fully visible) ──────────────────
function CorrectBanner({ masteryAwarded, overTimeLimit, newMasteryHits }: Omit<FeedbackOverlayProps, 'correct'>) {
  const isFullMastery = masteryAwarded && newMasteryHits >= 3;
  if (isFullMastery) {
    return (
      <div style={{
        backgroundColor: "#0a1f12", border: "1px solid #4ade80", borderRadius: "10px",
        padding: "0.65rem 1rem", textAlign: "center",
        color: "#4ade80", fontWeight: "700", fontSize: "0.95rem",
        display: "flex", alignItems: "center", justifyContent: "center", gap: "0.6rem",
      }}>
        <span style={{ fontSize: "1.2rem" }}>★</span> Mastered! <MasteryDots hits={3} size={11} />
      </div>
    );
  }
  if (masteryAwarded) {
    return (
      <div style={{
        backgroundColor: "#0a1f12", border: "1px solid #4ade80", borderRadius: "10px",
        padding: "0.65rem 1rem", textAlign: "center",
        color: "#4ade80", fontWeight: "700", fontSize: "0.95rem",
        display: "flex", alignItems: "center", justifyContent: "center", gap: "0.6rem",
      }}>
        <span>✓ Correct</span> <MasteryDots hits={newMasteryHits} size={11} />
        <span style={{ color: "#22c55e", fontSize: "0.78rem", fontWeight: "normal" }}>+1 mastery hit</span>
      </div>
    );
  }
  return (
    <div style={{
      backgroundColor: "#0a1f12", border: "1px solid #22c55e",
      borderRadius: "10px", padding: "0.65rem 1rem", textAlign: "center",
      color: "#4ade80", fontWeight: "700", fontSize: "0.95rem",
    }}>
      ✓ {overTimeLimit ? "Correct - solve faster for mastery" : "Correct!"}
    </div>
  );
}

function FeedbackOverlay({ correct, masteryAwarded, overTimeLimit, newMasteryHits }: FeedbackOverlayProps) {
  // Slim banner - no modal, no text wall
  const isFullMastery = masteryAwarded && newMasteryHits >= 3;

  if (!correct) {
    return (
      <div style={{
        position: "absolute", top: 0, left: 0, right: 0,
        backgroundColor: "rgba(239,68,68,0.15)", borderBottom: "2px solid #ef4444",
        textAlign: "center", padding: "0.4rem",
        color: "#ef4444", fontWeight: "700", fontSize: "0.88rem", zIndex: 20,
      }}>
        ✗ Wrong
      </div>
    );
  }

  if (isFullMastery) {
    return (
      <div style={{
        position: "absolute", top: 0, left: 0, right: 0,
        backgroundColor: "rgba(74,222,128,0.15)", borderBottom: "2px solid #4ade80",
        textAlign: "center", padding: "0.4rem",
        color: "#4ade80", fontWeight: "700", fontSize: "0.88rem", zIndex: 20,
        display: "flex", alignItems: "center", justifyContent: "center", gap: "0.5rem",
      }}>
        ✓ Mastered! <MasteryDots hits={3} size={10} />
      </div>
    );
  }

  if (masteryAwarded) {
    return (
      <div style={{
        position: "absolute", top: 0, left: 0, right: 0,
        backgroundColor: "rgba(74,222,128,0.12)", borderBottom: "2px solid #22c55e",
        textAlign: "center", padding: "0.4rem",
        color: "#4ade80", fontWeight: "700", fontSize: "0.88rem", zIndex: 20,
        display: "flex", alignItems: "center", justifyContent: "center", gap: "0.5rem",
      }}>
        ✓ Correct <MasteryDots hits={newMasteryHits} size={10} />
      </div>
    );
  }

  // Correct but no mastery (over time or non-consecutive)
  return (
    <div style={{
      position: "absolute", top: 0, left: 0, right: 0,
      backgroundColor: "rgba(74,222,128,0.08)", borderBottom: "1px solid #22c55e40",
      textAlign: "center", padding: "0.4rem",
      color: "#22c55e", fontWeight: "600", fontSize: "0.88rem", zIndex: 20,
    }}>
      ✓ Correct
    </div>
  );
}

// ── Quick Settings Popup ────────────────────────────────────────────────────
interface QuickSettingsProps {
  open?: boolean;
  setOpen?: (v: boolean) => void;
  anchorLeft?: boolean;
}
function QuickSettings({ open: openProp, setOpen: setOpenProp, anchorLeft }: QuickSettingsProps = {}) {
  const [openInternal, setOpenInternal] = useState(false);
  const open = openProp !== undefined ? openProp : openInternal;
  const setOpen = setOpenProp ?? setOpenInternal;
  const [cctMode, setCctModeState] = useState<CCTMode>(() => getCCTMode());

  function handleCCTMode(v: CCTMode) {
    setCctModeState(v);
    saveCCTMode(v);
  }

  const cctOptions: Array<{ value: CCTMode; label: string }> = [
    { value: "off", label: "Off" },
    { value: "suggested", label: "Suggested" },
    { value: "enforced", label: "Enforced" },
  ];

  return (
    <div style={{ position: "relative", flexShrink: 0 }}>
      <button
        onClick={() => setOpen(!open)}
        title="Quick Settings"
        style={{ background: "none", border: "none", color: open ? "#4ade80" : "#475569", fontSize: "1rem", cursor: "pointer", padding: "0.2rem", lineHeight: 1 }}
      >
        ⚙️
      </button>
      {open && (
        <>
          {/* Backdrop */}
          <div onClick={() => setOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 99 }} />
          {/* Popup */}
          <div style={{
            position: "absolute", top: "calc(100% + 6px)", ...(anchorLeft ? { left: 0 } : { right: 0 }),
            backgroundColor: "#13132b", border: "1px solid #2e3a5c",
            borderRadius: "10px", padding: "0.85rem 1rem", zIndex: 100,
            minWidth: "230px", boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
          }}>
            <div style={{ color: "#94a3b8", fontSize: "0.7rem", textTransform: "uppercase", letterSpacing: "0.07em", marginBottom: "0.5rem" }}>
              Puzzle Settings
            </div>
            {/* CCT mode selector */}
            <div style={{ marginBottom: "0.5rem" }}>
              <div style={{ color: "#e2e8f0", fontSize: "0.82rem", fontWeight: "600", marginBottom: "0.15rem" }}>CCT Mode</div>
              <div style={{ color: "#475569", fontSize: "0.72rem", marginBottom: "0.5rem" }}>Checks · Captures · Threats</div>
              <div style={{ display: "flex", gap: "0.3rem" }}>
                {cctOptions.map((opt) => (
                  <button
                    key={opt.value}
                    onClick={() => handleCCTMode(opt.value)}
                    style={{
                      flex: 1, padding: "0.3rem 0.25rem", borderRadius: "5px", fontSize: "0.72rem",
                      fontWeight: cctMode === opt.value ? 700 : 400,
                      cursor: "pointer",
                      backgroundColor: cctMode === opt.value ? (opt.value === "suggested" ? "rgba(74,222,128,0.15)" : "rgba(46,117,182,0.2)") : "transparent",
                      color: cctMode === opt.value ? (opt.value === "suggested" ? "#4ade80" : "#60a5fa") : "#64748b",
                      border: `1px solid ${cctMode === opt.value ? (opt.value === "suggested" ? "#4ade80" : "#2e75b6") : "#2e3a5c"}`,
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ borderTop: "1px solid #1e2a3a", marginTop: "0.65rem", paddingTop: "0.65rem" }}>
              <a href="/app/settings" style={{ color: "#4ade80", fontSize: "0.78rem", textDecoration: "none" }}>
                All Settings →
              </a>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ── Session Complete Screen ─────────────────────────────────────────────────

interface SessionCompleteProps {
  dailyGoal: number;
  dailyCompleted: number;
  masteredCount: number;
  sessionCorrect: number;
  sessionTotal: number;
  sessionUnder10s: number;
  sessionNewMastered: number;
  missedCount: number;
  streak: number;
  onContinue: () => void;
  onReviewMissed: () => void;
  unmasteredCount: number;
  onStudyUnmastered: () => void;
  setSize: number;
}

function SessionCompleteScreen({
  dailyGoal,
  dailyCompleted,
  masteredCount,
  sessionCorrect,
  sessionTotal,
  sessionUnder10s,
  sessionNewMastered,
  missedCount,
  streak,
  onContinue,
  onReviewMissed,
  unmasteredCount,
  onStudyUnmastered,
  setSize,
}: SessionCompleteProps) {
  const accuracy = sessionTotal > 0 ? Math.round((sessionCorrect / sessionTotal) * 100) : 0;
  return (
    <div style={{ maxWidth: "560px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "1.25rem" }}>
      {/* Summary card - celebratory */}
      <div style={{
        backgroundColor: "#0d2218", border: "1px solid #4ade80",
        borderRadius: "16px", padding: "2rem", textAlign: "center",
      }}>
        <div style={{ fontSize: "2.5rem", marginBottom: "0.5rem" }}>✓</div>
        <h2 style={{ color: "#4ade80", fontSize: "1.4rem", fontWeight: "900", margin: "0 0 1.25rem" }}>
          Session Complete!
        </h2>
        {/* Big stats row */}
        <div style={{ display: "flex", justifyContent: "center", gap: "1.75rem", marginBottom: "1rem" }}>
          <div>
            <div style={{ color: "#e2e8f0", fontSize: "2.25rem", fontWeight: "900", lineHeight: 1 }}>{sessionTotal}</div>
            <div style={{ color: "#64748b", fontSize: "0.72rem", marginTop: "0.25rem", textTransform: "uppercase", letterSpacing: "0.05em" }}>puzzles</div>
          </div>
          <div style={{ width: "1px", backgroundColor: "#1a3a2a", alignSelf: "stretch" }} />
          <div>
            <div style={{ color: accuracy >= 70 ? "#4ade80" : accuracy >= 50 ? "#f59e0b" : "#ef4444", fontSize: "2.25rem", fontWeight: "900", lineHeight: 1 }}>{accuracy}%</div>
            <div style={{ color: "#64748b", fontSize: "0.72rem", marginTop: "0.25rem", textTransform: "uppercase", letterSpacing: "0.05em" }}>accuracy</div>
          </div>
          <div style={{ width: "1px", backgroundColor: "#1a3a2a", alignSelf: "stretch" }} />
          <div>
            <div style={{ color: "#4ade80", fontSize: "2.25rem", fontWeight: "900", lineHeight: 1 }}>+{sessionNewMastered}</div>
            <div style={{ color: "#64748b", fontSize: "0.72rem", marginTop: "0.25rem", textTransform: "uppercase", letterSpacing: "0.05em" }}>mastered</div>
          </div>
        </div>
        <div style={{ color: "#475569", fontSize: "0.82rem", marginBottom: streak > 1 ? "0.75rem" : 0 }}>
          {sessionCorrect}/{sessionTotal} correct · {dailyCompleted}/{dailyGoal} daily goal
        </div>
        {streak > 1 && (
          <div style={{
            display: "inline-block",
            backgroundColor: "#1a1000",
            border: "1px solid #f97316",
            borderRadius: "20px",
            padding: "0.3rem 1rem",
            color: "#f97316",
            fontSize: "0.88rem",
            fontWeight: "700",
          }}>
            🔥 Day {streak} streak
          </div>
        )}
      </div>

      {/* Secondary stats */}
      <div style={{ backgroundColor: "#13132b", border: "1px solid #2e3a5c", borderRadius: "16px", padding: "1.25rem" }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "0.65rem" }}>
          {[
            { label: "Under 10s", value: `${sessionUnder10s}/${sessionTotal}`, color: "#60a5fa" },
            { label: "Set progress", value: `${masteredCount}/${setSize || "?"}`, color: "#e2e8f0" },
          ].map(({ label, value, color }) => (
            <div key={label} style={{
              backgroundColor: "#0d1621", border: "1px solid #1e3a5c",
              borderRadius: "10px", padding: "0.75rem", textAlign: "center",
            }}>
              <div style={{ color: "#475569", fontSize: "0.7rem", textTransform: "uppercase", marginBottom: "0.3rem" }}>{label}</div>
              <div style={{ color, fontSize: "1.2rem", fontWeight: "bold" }}>{value}</div>
            </div>
          ))}
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
        <div style={{
          backgroundColor: "#0d1621", border: "1px solid #1e3a5c",
          borderRadius: "10px", padding: "0.85rem", textAlign: "center",
          color: "#64748b", fontSize: "0.88rem",
        }}>
          Come back tomorrow to keep your streak!
        </div>
        {missedCount > 0 && (
          <button
            onClick={onReviewMissed}
            style={{
              backgroundColor: "#1a1a2e", border: "1px solid #ef4444",
              borderRadius: "10px", padding: "0.75rem",
              color: "#ef4444", fontSize: "0.88rem", cursor: "pointer", width: "100%",
              fontWeight: "600",
            }}
          >
            Review {missedCount} Missed Puzzle{missedCount > 1 ? "s" : ""} →
          </button>
        )}
        {unmasteredCount > 0 && (
          <button
            onClick={onStudyUnmastered}
            style={{
              backgroundColor: "#1a1a2e", border: "1px solid #f59e0b",
              borderRadius: "10px", padding: "0.75rem",
              color: "#f59e0b", fontSize: "0.88rem", cursor: "pointer", width: "100%",
              fontWeight: "600",
            }}
          >
            📖 Study {unmasteredCount} Unmastered Puzzle{unmasteredCount > 1 ? "s" : ""} →
          </button>
        )}
        <button
          onClick={onContinue}
          style={{
            backgroundColor: "transparent", border: "1px solid #2e3a5c",
            borderRadius: "10px", padding: "0.75rem",
            color: "#64748b", fontSize: "0.88rem", cursor: "pointer",
          }}
        >
          Keep Going Anyway →
        </button>
      </div>
    </div>
  );
}

// ── Set Complete Screen ─────────────────────────────────────────────────────

interface SetCompleteProps {
  set: MasterySet;
  onStartNext: () => void;
}

function SetCompleteScreen({ set, onStartNext }: SetCompleteProps) {
  const [countdown, setCountdown] = useState(3);

  useEffect(() => {
    const interval = setInterval(() => {
      setCountdown((c) => {
        if (c <= 1) {
          clearInterval(interval);
          onStartNext();
          return 0;
        }
        return c - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [onStartNext]);

  const daysToComplete = set.completedAt
    ? Math.max(1, Math.round((set.completedAt - set.createdAt) / 86400000))
    : 0;
  const totalAttempts = set.puzzles.reduce((s, p) => s + p.attempts, 0);
  const totalCorrect = set.puzzles.reduce((s, p) => s + p.correctAttempts, 0);
  const overallAccuracy = totalAttempts > 0 ? Math.round((totalCorrect / totalAttempts) * 100) : 0;
  const avgTime = Math.round(set.puzzles
    .filter((p) => p.avgSolveTime > 0)
    .reduce((s, p, _, arr) => s + p.avgSolveTime / arr.length, 0) / 1000);
  const masteredInSet = set.puzzles.filter((p) => p.masteryHits >= 3).length;
  const totalInSet = set.puzzles.length;

  return (
    <div style={{ maxWidth: "560px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "1.25rem" }}>
      <div style={{
        backgroundColor: "#13132b", border: "1px solid #f59e0b",
        borderRadius: "16px", padding: "2.5rem", textAlign: "center",
      }}>
        <div style={{ fontSize: "3rem", marginBottom: "0.75rem" }}>🎉</div>
        <h2 style={{ color: "#f59e0b", fontSize: "1.4rem", fontWeight: "bold", margin: "0 0 0.75rem" }}>
          Set {set.setNumber} Complete!
        </h2>
        <p style={{ color: "#94a3b8", fontSize: "0.9rem", margin: 0, lineHeight: 1.6 }}>
          You&apos;ve mastered {masteredInSet}/{totalInSet} tactical patterns. Time to level up.
        </p>
      </div>

      <div style={{ backgroundColor: "#13132b", border: "1px solid #2e3a5c", borderRadius: "16px", padding: "1.5rem" }}>
        <div style={{ color: "#475569", fontSize: "0.72rem", textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: "1rem" }}>
          Set Stats
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "0.75rem" }}>
          {[
            { label: "Days", value: daysToComplete, color: "#e2e8f0" },
            { label: "Accuracy", value: `${overallAccuracy}%`, color: overallAccuracy >= 70 ? "#4ade80" : "#f59e0b" },
            { label: "Avg time", value: `${avgTime}s`, color: "#e2e8f0" },
          ].map(({ label, value, color }) => (
            <div key={label} style={{
              backgroundColor: "#0d1621", border: "1px solid #1e3a5c",
              borderRadius: "10px", padding: "0.75rem", textAlign: "center",
            }}>
              <div style={{ color: "#475569", fontSize: "0.7rem", textTransform: "uppercase", marginBottom: "0.3rem" }}>{label}</div>
              <div style={{ color, fontSize: "1.3rem", fontWeight: "bold" }}>{value}</div>
            </div>
          ))}
        </div>
      </div>

      <button
        onClick={onStartNext}
        style={{
          backgroundColor: "#f59e0b", color: "#0f0f00",
          border: "none", borderRadius: "10px", padding: "1rem",
          fontSize: "1rem", fontWeight: "bold", cursor: "pointer",
          width: "100%",
        }}
      >
        Start Set {set.setNumber + 1} → {countdown > 0 ? `(${countdown})` : ""}
      </button>
    </div>
  );
}

// ── Main Component ──────────────────────────────────────────────────────────

type Phase = "loading" | "solving" | "feedback" | "session_complete" | "set_complete";

interface FeedbackState {
  correct: boolean;
  masteryAwarded: boolean;
  overTimeLimit: boolean;
  newMasteryHits: number;
}

export default function TrainingSession() {
  const [mounted, setMounted] = useState(false);
  const [phase, setPhase] = useState<Phase>("loading");
  const [masteryProgress, setMasteryProgress] = useState<MasteryProgress | null>(null);
  const [currentSet, setCurrentSet] = useState<MasterySet | null>(null);
  const [completedSet, setCompletedSet] = useState<MasterySet | null>(null);
  const [currentPuzzleIdx, setCurrentPuzzleIdx] = useState(-1);
  const [puzzleKey, setPuzzleKey] = useState(0); // force remount
  const [puzzleStartTime, setPuzzleStartTime] = useState(0);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const [dailyGoal, setDailyGoal] = useState(10);
  const [streak, setStreak] = useState(0);

  // Session stats (reset each session)
  // Session stats - read from localStorage so they survive navigation within same day
  const [sessionCorrect, setSessionCorrect] = useState(() => {
    try { const d = localStorage.getItem("ctt_session_stats"); return d ? JSON.parse(d).correct ?? 0 : 0; } catch { return 0; }
  });
  const [sessionTotal, setSessionTotal] = useState(() => {
    try { const d = localStorage.getItem("ctt_session_stats"); return d ? JSON.parse(d).total ?? 0 : 0; } catch { return 0; }
  });
  const [sessionUnder10s, setSessionUnder10s] = useState(() => {
    try { const d = localStorage.getItem("ctt_session_stats"); return d ? JSON.parse(d).under10s ?? 0 : 0; } catch { return 0; }
  });
  const [sessionNewMastered, setSessionNewMastered] = useState(() => {
    try { const d = localStorage.getItem("ctt_session_stats"); return d ? JSON.parse(d).mastered ?? 0 : 0; } catch { return 0; }
  });
  const [dailyCompleted, setDailyCompleted] = useState(0);

  const [keepGoing, setKeepGoing] = useState(false); // bypass daily goal after "Keep going anyway"
  const [sessionMissedPuzzles, setSessionMissedPuzzles] = useState<Array<{id: string; fen: string; solution: string[]}>>([]);
  const [reviewMode, setReviewMode] = useState(false);
  const [reviewQueue, setReviewQueue] = useState<Array<{id: string; fen: string; solution: string[]}>>([]);
  const [reviewSource, setReviewSource] = useState<"missed" | "study">("missed");
  const [reviewIdx, setReviewIdx] = useState(0);
  // Refs mirror review state so handleResult (memoized) never reads a stale
  // index when advancing through the review queue.
  const reviewModeRef = useRef(false);
  const reviewIdxRef = useRef(0);
  const reviewQueueRef = useRef<Array<{id: string; fen: string; solution: string[]}>>([]);
  reviewModeRef.current = reviewMode;
  reviewIdxRef.current = reviewIdx;
  reviewQueueRef.current = reviewQueue;
  const [showAnalysis, setShowAnalysis] = useState(false);
  const lastShownIdRef = useRef<string | null>(null);
  const feedbackTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const advanceFnRef = useRef<() => void>(() => {});
  const handleResultRef = useRef<(correct: boolean, opts?: { usedHint?: boolean }) => void>(() => {});
  const retryModeRef = useRef(false); // tracks retry mode to skip mastery recording
  const retryPendingRef = useRef(false); // blocks advance() when user clicked Retry
  // Seeded lazily from localStorage so a remount doesn't reset the de-dup
  // tracker and re-serve puzzles the user has already seen today.
  const sessionSeenPuzzleIdsRef = useRef<Set<string>>(
    typeof window === "undefined" ? new Set() : loadSeenToday()
  );
  const consecutiveMissesRef = useRef(0); // tracks consecutive wrong answers for miss-streak nudge
  const missStreakNudgeShownRef = useRef(false); // show miss-streak nudge at most once per session
  const [showMissStreakNudge, setShowMissStreakNudge] = useState(false);
  const [cctContextCard, setCctContextCard] = useState<null | {
    tone: "used" | "ignored" | "missed";
    title: string;
    body: string;
  }>(null);
  const milestone5ShownRef = useRef(false); // show 5-puzzle milestone once per session
  const [showMilestone5, setShowMilestone5] = useState(false);

  // ── 5-puzzle milestone ────────────────────────────────────────────────────
  useEffect(() => {
    if (sessionTotal === 5 && !milestone5ShownRef.current) {
      milestone5ShownRef.current = true;
      setShowMilestone5(true);
      setTimeout(() => setShowMilestone5(false), 2000);
    }
  }, [sessionTotal]);

  // ── Mount & Init ──────────────────────────────────────────────────────────
  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mounted) return;

    const settings = getDailyTargetSettings();
    setDailyGoal(settings.dailyGoal);
    setStreak(getStreakData().currentStreak ?? 0);
    setDailyCompleted(getDailySessionCompleted());

    // Reset session stats if it's a new day
    try {
      const saved = localStorage.getItem("ctt_session_stats");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.date !== new Date().toISOString().slice(0, 10)) {
          localStorage.removeItem("ctt_session_stats");
          setSessionCorrect(0); setSessionTotal(0); setSessionUnder10s(0); setSessionNewMastered(0);
        }
      }
    } catch { /* ignore */ }

    let progress = getMasteryProgress();
    let set = getCurrentMasterySet();

    // Generate first set if none exists
    if (!set) {
      set = generateMasterySet(progress.currentSetNumber);
      progress = { ...progress, sets: [...progress.sets, set] };
      saveMasteryProgress(progress);
    }

    // ── Daily refresh: swap mastered puzzles for new ones ──────────────
    // If it's a new day, carry forward unmastered puzzles and fill the
    // remaining slots with new puzzles. This gives the behavior:
    // "Master 4 today → tomorrow get 4 new + the 6 you missed"
    const today = new Date().toISOString().slice(0, 10);
    const lastSessionDate = progress.dailySessionDate || "";
    if (lastSessionDate && lastSessionDate !== today && set && !set.completedAt) {
      const unmastered = set.puzzles.filter((p) => p.masteryHits < 3);
      if (unmastered.length < set.puzzles.length) {
        // Some puzzles were mastered - refresh the set
        const nextSetNumber = set.setNumber + 1;
        const nextSet = generateMasterySet(nextSetNumber, unmastered);
        const updatedSet = { ...set, completedAt: Date.now() };
        progress = {
          ...progress,
          sets: [...progress.sets.map((s) => s.setNumber === set!.setNumber ? updatedSet : s), nextSet],
          currentSetNumber: nextSetNumber,
          dailySessionCompleted: 0,
          dailySessionDate: today,
        };
        saveMasteryProgress(progress);
        set = nextSet;
      }
    }

    setMasteryProgress(progress);
    setCurrentSet(set);

    // Check if the set was already completed (all mastered)
    if (set.completedAt || isSetComplete()) {
      const updatedSet = { ...set, completedAt: set.completedAt ?? Date.now() };
      const nextSetNumber = set.setNumber + 1;
      const nextSet = generateMasterySet(nextSetNumber, []);
      const updatedProgress = {
        ...progress,
        sets: [...progress.sets.map((s) => s.setNumber === set!.setNumber ? updatedSet : s), nextSet],
        currentSetNumber: nextSetNumber,
      };
      saveMasteryProgress(updatedProgress);
      setMasteryProgress(updatedProgress);
      setCompletedSet(updatedSet);
      setCurrentSet(nextSet);
      setPhase("set_complete");
      return;
    }

    // Study mode: /app/training?study=unmastered — deliberate practice of
    // the current set's attempted-but-unmastered puzzles. Pure practice:
    // review-mode machinery, no mastery/daily/stat side effects.
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("study") === "unmastered" && enterStudyMode(set)) {
        return;
      }
    } catch { /* ignore */ }

    // Check if daily session already done
    const todayCompleted = progress.dailySessionDate === today ? progress.dailySessionCompleted : 0;
    if (todayCompleted >= settings.dailyGoal) {
      setPhase("session_complete");
      return;
    }

    // Pick first puzzle. We DO NOT reset sessionSeenPuzzleIdsRef here — the
    // ref was seeded from today's persisted list so a remount mid-day keeps
    // de-dup intact. (It resets automatically on a new calendar day.)
    const idx = pickNextPuzzleIdx(set, null, sessionSeenPuzzleIdsRef.current);
    if (idx === -1) {
      // All mastered - mark set complete
      markSetComplete(progress, set);
      return;
    }
    setCurrentPuzzleIdx(idx);
    lastShownIdRef.current = set.puzzles[idx].id;
    sessionSeenPuzzleIdsRef.current.add(set.puzzles[idx].id);
    saveSeenToday(sessionSeenPuzzleIdsRef.current);
    setPuzzleStartTime(Date.now());
    setPhase("solving");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted]);

  // Puzzles the user has attempted but not yet mastered — the ones worth
  // deliberate study. Used by the "Study unmastered" flow.
  function unmasteredStudyQueue(set: MasterySet): Array<{ id: string; fen: string; solution: string[] }> {
    return set.puzzles
      .filter((p) => p.type === "tactic" && p.masteryHits < 3 && p.attempts > 0 && p.puzzleData)
      .map((p) => {
        const pd = p.puzzleData as { fen: string; solution: string[] };
        return { id: p.id, fen: pd.fen, solution: pd.solution };
      });
  }

  function enterStudyMode(set: MasterySet): boolean {
    const queue = unmasteredStudyQueue(set);
    if (queue.length === 0) return false;
    setReviewQueue(queue);
    setReviewIdx(0);
    setReviewMode(true);
    setReviewSource("study");
    setShowAnalysis(false);
    setFeedback(null);
    setKeepGoing(true);
    setPuzzleKey((k) => k + 1);
    setPuzzleStartTime(Date.now());
    setPhase("solving");
    return true;
  }

  function markSetComplete(progress: MasteryProgress, set: MasterySet) {
    const updatedSet = { ...set, completedAt: Date.now() };
    const updatedSets = progress.sets.map((s) => (s.setNumber === set.setNumber ? updatedSet : s));

    // Generate next set immediately (all puzzles mastered, nothing to carry)
    const nextSetNumber = set.setNumber + 1;
    const nextSet = generateMasterySet(nextSetNumber, []);
    const updatedProgress = {
      ...progress,
      sets: [...updatedSets, nextSet],
      currentSetNumber: nextSetNumber,
    };
    saveMasteryProgress(updatedProgress);
    setCompletedSet(updatedSet);  // used by SetCompleteScreen for display
    setCurrentSet(nextSet);       // ready to solve when user advances
    setMasteryProgress(updatedProgress);
    setPhase("set_complete");
  }

  // ── Handle puzzle result ───────────────────────────────────────────────────
  // `correct` controls mastery accounting; `opts.usedHint` lets us still
  // auto-advance the session even though `correct === false` for mastery.
  const handleResult = useCallback((correct: boolean, opts?: { usedHint?: boolean }) => {
    const usedHint = !!opts?.usedHint;

    // ── Review mode ─────────────────────────────────────────────────────────
    // Pure practice walk-through of the puzzles missed this session. It must
    // NOT touch mastery, daily count, or session stats — just step through the
    // review queue and exit when done.
    if (reviewModeRef.current) {
      if (retryModeRef.current) retryModeRef.current = false;
      setFeedback({ correct, masteryAwarded: false, overTimeLimit: false, newMasteryHits: 0 });
      setPhase("feedback");

      const advanceReview = () => {
        if (retryPendingRef.current) {
          retryPendingRef.current = false;
          return;
        }
        setFeedback(null);
        setCctContextCard(null);
        const nextReviewIdx = reviewIdxRef.current + 1;
        if (nextReviewIdx >= reviewQueueRef.current.length) {
          // Review finished — back to the session summary. Strip a ?study
          // param so a refresh doesn't re-enter study mode.
          try {
            const url = new URL(window.location.href);
            if (url.searchParams.has("study")) {
              url.searchParams.delete("study");
              window.history.replaceState({}, "", url.pathname + (url.search || ""));
            }
          } catch { /* ignore */ }
          setReviewMode(false);
          setReviewIdx(0);
          setPhase("session_complete");
          return;
        }
        setReviewIdx(nextReviewIdx);
        setPuzzleKey((k) => k + 1);
        setPuzzleStartTime(Date.now());
        setPhase("solving");
      };

      advanceFnRef.current = advanceReview;

      // Correct / hint-solve auto-advances; a wrong tactic waits for the user
      // to use the failure overlay's Next button.
      if (correct || usedHint) {
        if (feedbackTimeoutRef.current) clearTimeout(feedbackTimeoutRef.current);
        feedbackTimeoutRef.current = setTimeout(advanceReview, 1500);
      }
      return;
    }

    if (!currentSet || currentPuzzleIdx < 0) return;

    const solveTimeMs = Date.now() - puzzleStartTime;
    const puzzle = currentSet.puzzles[currentPuzzleIdx];
    const isRetry = retryModeRef.current;
    retryModeRef.current = false;

    let masteryHits = puzzle.masteryHits;
    let masteryAwarded = false;
    const overTimeLimit = correct && solveTimeMs >= MASTERY_TIME_LIMIT_MS;
    let freshSet = currentSet;
    let freshProgress = getMasteryProgress();
    let newDailyCount = 0;

    if (!isRetry) {
    // Record attempt and get updated mastery
    const result = recordMasteryAttempt(puzzle.id, correct, solveTimeMs);
    masteryHits = result.masteryHits;
    masteryAwarded = result.masteryAwarded;

    // Track solve time and mastery for pattern analytics
    if (puzzle.type === "tactic" && puzzle.puzzleData) {
      const pd = puzzle.puzzleData as { fen: string; solution: string[]; rating: number; theme: string };
      recordPatternSolveTime(pd.theme, solveTimeMs);
      // Live Elo update: main training now feeds the tactics rating, which in
      // turn drives the next set's difficulty band (see generateMasterySet).
      if (pd.rating > 0) {
        updateTacticsRating(pd.rating, correct);
      }
      // Increment mastery total when puzzle reaches 3 hits
      if (masteryAwarded && masteryHits === 3) {
        incrementPatternMasteryTotal(pd.theme);
      }
    }

    // Update local set state from storage
    const fp = getMasteryProgress();
    const fs = fp.sets.find((s) => s.setNumber === currentSet.setNumber) ?? currentSet;
    setCurrentSet(fs);
    setMasteryProgress(fp);
    freshSet = fs;
    freshProgress = fp;

    // Update session stats and persist to localStorage
    setSessionTotal((t: number) => {
      const newT = t + 1;
      setSessionCorrect((c: number) => {
        const newC = correct ? c + 1 : c;
        setSessionUnder10s((u: number) => {
          const newU = correct && solveTimeMs < MASTERY_TIME_LIMIT_MS ? u + 1 : u;
          setSessionNewMastered((m: number) => {
            const newM = (masteryAwarded && masteryHits === 3) ? m + 1 : m;
            try { localStorage.setItem("ctt_session_stats", JSON.stringify({ correct: newC, total: newT, under10s: newU, mastered: newM, date: new Date().toISOString().slice(0,10) })); } catch { /* ignore */ }
            return newM;
          });
          return newU;
        });
        return newC;
      });
      return newT;
    });

    if (puzzle.type === "tactic" && puzzle.puzzleData) {
      const pd = puzzle.puzzleData as { fen: string; solution: string[] };
      if (!correct && !usedHint) {
        // Add to missed if not already there. A hint-solve isn't a true miss,
        // so it's excluded from the review queue.
        setSessionMissedPuzzles((prev) => {
          if (prev.some((p) => p.id === puzzle.id)) return prev;
          return [...prev, { id: puzzle.id, fen: pd.fen, solution: pd.solution }];
        });
      }
    }

    newDailyCount = incrementDailySession();
    setDailyCompleted(newDailyCount);
    recordActivityToday();

    // Miss-streak nudge: track consecutive wrong answers (suggested mode only).
    // Hint-solves shouldn't count as misses — the user found the move, just
    // with assistance — so don't increment the streak when usedHint is true.
    if (correct || usedHint) {
      consecutiveMissesRef.current = 0;
    } else {
      consecutiveMissesRef.current += 1;
      if (
        consecutiveMissesRef.current >= 3 &&
        getCCTMode() === "suggested" &&
        !missStreakNudgeShownRef.current
      ) {
        missStreakNudgeShownRef.current = true;
        setShowMissStreakNudge(true);
      }
    }

    // Track completed sessions for TrainingPlan upgrade nudge
    if (newDailyCount === getDailyTargetSettings().dailyGoal) {
      incrementCCTSessionCount();
    }
    } // end if (!isRetry)

    // Solved on retry — remove from the missed list so the end-of-session
    // review only contains puzzles that are still unsolved. (This must live
    // OUTSIDE the !isRetry block; it was previously unreachable dead code.)
    if (isRetry && correct && puzzle.type === "tactic") {
      setSessionMissedPuzzles((prev) => prev.filter((p) => p.id !== puzzle.id));
    }

    // Show feedback
    setFeedback({ correct, masteryAwarded, overTimeLimit, newMasteryHits: masteryHits });
    setPhase("feedback");

    // Build advance function (reused for auto-advance on correct, or user-triggered on wrong)
    const advance = () => {
      // Block if user clicked Retry
      if (retryPendingRef.current) {
        retryPendingRef.current = false;
        return;
      }
      setFeedback(null);
      setCctContextCard(null);

      const settings = getDailyTargetSettings();

      // Check set complete
      if (freshSet.puzzles.every((p) => p.masteryHits >= 3)) {
        markSetComplete(freshProgress, freshSet);
        return;
      }

      // Check daily session complete - skip if user chose "Keep going anyway"
      if (newDailyCount >= settings.dailyGoal && !keepGoing) {
        setPhase("session_complete");
        return;
      }

      // Load next puzzle
      const nextIdx = pickNextPuzzleIdx(freshSet, lastShownIdRef.current, sessionSeenPuzzleIdsRef.current);
      if (nextIdx === -1) {
        markSetComplete(freshProgress, freshSet);
        return;
      }
      lastShownIdRef.current = freshSet.puzzles[nextIdx].id;
      sessionSeenPuzzleIdsRef.current.add(freshSet.puzzles[nextIdx].id);
      saveSeenToday(sessionSeenPuzzleIdsRef.current);
      setCurrentPuzzleIdx(nextIdx);
      setPuzzleKey((k) => k + 1);
      setPuzzleStartTime(Date.now());
      setPhase("solving");
    };

    advanceFnRef.current = advance;

    if (correct || usedHint || puzzle.type !== "tactic") {
      // Auto-advance after 1.5s for correct answers, hint-solves (board shows
      // "solved" with no failure UI to interact with), and wrong blunder
      // answers. A wrong tactic move still pauses on the failure overlay so
      // the user can choose Retry / Engine review / Next.
      if (feedbackTimeoutRef.current) clearTimeout(feedbackTimeoutRef.current);
      feedbackTimeoutRef.current = setTimeout(advance, 1500);
    }
    // Wrong tactic answers: wait for user to choose via review panel buttons
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSet, currentPuzzleIdx, puzzleStartTime]);

  // Keep ref always pointing to latest handleResult so TacticBoard never calls a stale closure
  handleResultRef.current = handleResult;
  const stableHandleResult = useCallback(
    (correct: boolean, opts?: { usedHint?: boolean }) => handleResultRef.current(correct, opts),
    []
  );

  // ── Handle advance (called by TacticBoard review panel) ───────────────────
  function handleAdvance() {
    advanceFnRef.current();
  }

  // ── Handle retry (called by TacticBoard review panel) ─────────────────────
  function handleRetry() {
    // Clear any pending auto-advance timeout - must happen before anything else
    if (feedbackTimeoutRef.current) clearTimeout(feedbackTimeoutRef.current);
    feedbackTimeoutRef.current = null;
    // Set retry mode - handleResult will skip mastery recording on next solve
    retryModeRef.current = true;
    // Clear feedback overlay
    setFeedback(null);
    setPhase("solving");
    // DO NOT bump puzzleKey - TacticBoard's onClick already resets its own internal state
    // (fen, moveIndex, status, resultCalledRef, hasScoredRef) before calling onRetry()
    // Bumping puzzleKey causes a remount which races with the internal reset
  }

  // ── Handle "keep going" after session complete ─────────────────────────────
  function handleContinue() {
    if (!currentSet || !masteryProgress) return;
    setKeepGoing(true); // bypass daily goal for rest of session
    const freshSet = getCurrentMasterySet() ?? currentSet;
    const nextIdx = pickNextPuzzleIdx(freshSet, lastShownIdRef.current, sessionSeenPuzzleIdsRef.current);
    if (nextIdx === -1) {
      markSetComplete(masteryProgress, freshSet);
      return;
    }
    lastShownIdRef.current = freshSet.puzzles[nextIdx].id;
    sessionSeenPuzzleIdsRef.current.add(freshSet.puzzles[nextIdx].id);
    saveSeenToday(sessionSeenPuzzleIdsRef.current);
    setCurrentPuzzleIdx(nextIdx);
    setPuzzleKey((k) => k + 1);
    setPuzzleStartTime(Date.now());
    setPhase("solving");
  }

  // ── Handle start next set ─────────────────────────────────────────────────
  // Next set was already generated and saved in markSetComplete; just start solving it.
  function handleStartNextSet() {
    if (!currentSet) return;
    setSessionCorrect(0);
    setSessionTotal(0);
    setSessionUnder10s(0);
    setSessionNewMastered(0);
    setDailyCompleted(0);

    const idx = pickNextPuzzleIdx(currentSet, null);
    if (idx === -1) return;
    setCurrentPuzzleIdx(idx);
    lastShownIdRef.current = currentSet.puzzles[idx].id;
    setPuzzleKey((k) => k + 1);
    setPuzzleStartTime(Date.now());
    setPhase("solving");
  }

  // ── Render ────────────────────────────────────────────────────────────────
  if (!mounted || phase === "loading") {
    return (
      <div style={{ maxWidth: "600px", margin: "0 auto", padding: "3rem", textAlign: "center", color: "#64748b" }}>
        Loading your training set...
      </div>
    );
  }

  const masteredCount = getMasteredCount();

  if (phase === "set_complete" && completedSet) {
    return <SetCompleteScreen set={completedSet} onStartNext={handleStartNextSet} />;
  }

  if (phase === "session_complete") {
    return (
      <SessionCompleteScreen
        dailyGoal={dailyGoal}
        dailyCompleted={dailyCompleted}
        masteredCount={masteredCount}
        setSize={currentSet?.puzzles.length ?? 0}
        sessionCorrect={sessionCorrect}
        sessionTotal={sessionTotal}
        sessionUnder10s={sessionUnder10s}
        sessionNewMastered={sessionNewMastered}
        missedCount={sessionMissedPuzzles.length}
        streak={streak}
        onContinue={handleContinue}
        onReviewMissed={() => {
          if (sessionMissedPuzzles.length === 0) return;
          setReviewQueue([...sessionMissedPuzzles]);
          setReviewIdx(0);
          setReviewMode(true);
          setReviewSource("missed");
          setShowAnalysis(false);
          setPuzzleKey((k) => k + 1); // force board remount onto the first missed puzzle
          setFeedback(null);
          setPuzzleStartTime(Date.now());
          setPhase("solving");
          setKeepGoing(true);
        }}
        unmasteredCount={currentSet ? currentSet.puzzles.filter((p) => p.type === "tactic" && p.masteryHits < 3 && p.attempts > 0).length : 0}
        onStudyUnmastered={() => {
          if (currentSet) enterStudyMode(currentSet);
        }}
      />
    );
  }

  // In review mode, show the missed puzzle from the review queue (resolved back
  // to its original set entry so rating/theme are preserved), not the last
  // puzzle from the normal session.
  let puzzle = currentSet?.puzzles[currentPuzzleIdx];
  if (reviewMode && reviewQueue[reviewIdx]) {
    const rq = reviewQueue[reviewIdx];
    puzzle =
      currentSet?.puzzles.find((p) => p.id === rq.id) ?? {
        id: rq.id,
        type: "tactic",
        puzzleData: { fen: rq.fen, solution: rq.solution, rating: 0, theme: "" },
        masteryHits: 0,
        lastSolvedAt: [],
        lastMasteryHitCounter: 0,
        attempts: 0,
        correctAttempts: 0,
        avgSolveTime: 0,
        lastAttemptAt: 0,
      };
  }
  if (!puzzle || !currentSet) {
    return (
      <div style={{ maxWidth: "600px", margin: "0 auto", padding: "3rem", textAlign: "center", color: "#64748b" }}>
        Loading puzzle...
      </div>
    );
  }

  const setNumber = currentSet.setNumber;
  const totalPuzzles = currentSet.puzzles.length;

  const milestone5Accuracy = sessionTotal > 0 ? Math.round((sessionCorrect / sessionTotal) * 100) : 0;

  return (
    <div style={{ maxWidth: "1280px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "1rem" }}>
      {/* 5-puzzle milestone overlay */}
      {showMilestone5 && (
        <div style={{
          position: "fixed", top: "1.5rem", left: "50%", transform: "translateX(-50%)",
          zIndex: 9999, backgroundColor: "#0d2218", border: "2px solid #4ade80",
          borderRadius: "12px", padding: "0.85rem 1.75rem",
          display: "flex", flexDirection: "column", alignItems: "center", gap: "0.25rem",
          boxShadow: "0 4px 24px rgba(74, 222, 128, 0.25)",
          animation: "slideDown 0.3s ease",
        }}>
          <div style={{ color: "#4ade80", fontSize: "1.1rem", fontWeight: "bold" }}>
            🔥 5 puzzles in a row
          </div>
          <div style={{ color: "#94a3b8", fontSize: "0.85rem" }}>
            {milestone5Accuracy}% accuracy
          </div>
        </div>
      )}
      {/* Feedback overlay - rendered inside puzzle card below */}

      {/* ── Top bar ─────────────────────────────────────────────────────────── */}
      <div style={{
        backgroundColor: "#13132b", border: "1px solid #2e3a5c",
        borderRadius: "10px", padding: "0.65rem 1rem",
        display: "flex", alignItems: "center", gap: "0.5rem",
        flexWrap: "wrap", fontSize: "0.82rem",
      }}>
        {/* Set badge */}
        <span style={{
          backgroundColor: "#1e3a5c", color: "#60a5fa",
          borderRadius: "6px", padding: "0.2rem 0.55rem",
          fontSize: "0.78rem", fontWeight: "bold", whiteSpace: "nowrap",
        }}>
          Set {setNumber}
        </span>

        {/* Mastered count */}
        <span style={{ color: "#94a3b8", whiteSpace: "nowrap" }}>
          <span style={{ color: "#4ade80", fontWeight: "bold" }}>{masteredCount}</span>
          <span style={{ color: "#475569" }}>/{totalPuzzles} mastered</span>
        </span>

        <span style={{ color: "#2e3a5c" }}>·</span>

        {/* Session */}
        <span style={{ color: "#94a3b8", whiteSpace: "nowrap" }}>
          Session:{" "}
          <span style={{ color: "#f59e0b", fontWeight: "bold" }}>{dailyCompleted}</span>
          <span style={{ color: "#475569" }}>/{dailyGoal} today</span>
        </span>

        {/* Streak */}
        {streak > 0 && (
          <>
            <span style={{ color: "#2e3a5c" }}>·</span>
            <span style={{ color: "#f97316", fontWeight: "bold", whiteSpace: "nowrap" }}>
              🔥 {streak}
            </span>
          </>
        )}

        {/* Progress bar fills remaining space */}
        <div style={{ flex: 1, minWidth: "60px" }}>
          <ProgressBar value={masteredCount} max={totalPuzzles} color="#4ade80" />
        </div>

        {/* Quick Settings moved to left sidebar */}
      </div>

      {/* Miss-streak nudge - shown when user gets 3+ wrong in a row (suggested mode only) */}
      {showMissStreakNudge && (
        <div style={{
          backgroundColor: "#0d1621", border: "1px solid #f59e0b",
          borderRadius: "8px", padding: "0.65rem 1rem",
          display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.75rem",
        }}>
          <div style={{ color: "#94a3b8", fontSize: "0.82rem", lineHeight: 1.5 }}>
            💡 Try enabling CCT scanning - it helps catch these patterns before you move.
          </div>
          <button
            onClick={() => setShowMissStreakNudge(false)}
            style={{ background: "none", border: "none", color: "#475569", cursor: "pointer", fontSize: "1rem", flexShrink: 0, padding: "0.1rem" }}
          >
            ✕
          </button>
        </div>
      )}

      {/* ── Puzzle area ──────────────────────────────────────────────────────── */}
      {/* Correct feedback - solid bar ABOVE the board card, fully visible */}
      {phase === "feedback" && feedback && feedback.correct && (
        <CorrectBanner
          masteryAwarded={feedback.masteryAwarded}
          overTimeLimit={feedback.overTimeLimit}
          newMasteryHits={feedback.newMasteryHits}
        />
      )}

      <div style={{
        backgroundColor: "#13132b", border: "1px solid #2e3a5c",
        borderRadius: "12px", padding: "1.25rem 0", position: "relative", overflow: "hidden",
      }}>
        {puzzle.type === "tactic" ? (
          <TacticBoard
            key={`tactic_${puzzleKey}`}
            puzzleData={puzzle.puzzleData}
            onResult={stableHandleResult}
            onAdvance={handleAdvance}
            onRetry={handleRetry}
            onCctUnlocked={() => setPuzzleStartTime(Date.now())}
            showAnalysis={showAnalysis}
            onAnalyzeClick={() => {
              if (phase === "solving") {
                handleResultRef.current(false);
              }
              setShowAnalysis((v) => !v);
            }}
          />
        ) : (
          <BlunderBoard
            key={`blunder_${puzzleKey}`}
            puzzleData={puzzle.puzzleData}
            onResult={stableHandleResult}
          />
        )}
      </div>

      {/* Analyze with Engine - moved to left sidebar on desktop */}
      {showAnalysis && puzzle.type === "tactic" && puzzle.puzzleData && (
        <div style={{ maxWidth: "1280px" }}>
          <StockfishAnalysis
            fen={(puzzle.puzzleData as {fen: string}).fen}
            orientation={(puzzle.puzzleData as {fen: string}).fen.includes(" b ") ? "black" : "white"}
            onClose={() => setShowAnalysis(false)}
          />
        </div>
      )}

      {/* Review mode indicator */}
      {reviewMode && (
        <div style={{
          textAlign: "center", color: "#f59e0b", fontSize: "0.72rem", fontWeight: "700",
          textTransform: "uppercase", letterSpacing: "0.06em", padding: "0.4rem",
        }}>
          {reviewSource === "study"
            ? `Study Mode - Unmastered Puzzle ${reviewIdx + 1}/${reviewQueue.length}`
            : `Review Mode - Missed Puzzle ${reviewIdx + 1}/${reviewQueue.length}`}
        </div>
      )}
    </div>
  );
}
