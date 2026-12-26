"use client";

/**
 * The board used to solve a puzzle: move checking, hints, CCT scanning and
 * the missed-puzzle screen. Shared by Training and Custom Puzzles.
 *
 * Keep this file free of `@/data/lichess-puzzles`: importing that ~3 MB module
 * at the top level puts it in the first download of every page with a board.
 */

import { useState, useEffect, useRef } from "react";
import { Chess } from "chess.js";
import ChessBoard from "@/components/ChessBoard";
import { loadPuzzleSettings, savePuzzleSettings, type PuzzleSettings } from "@/components/PuzzleSettingsModal";
import { computeScaffoldingArrows } from "@/lib/scaffolding";
import {
  getCCTMode,
  saveCCTMode,
  getCCTNudgeCount,
  incrementCCTNudgeCount,
  type CCTMode,
} from "@/lib/storage";

/** The position after from→to if that move is checkmate, else null. */
function matesAt(fen: string, from: string, to: string): string | null {
  try {
    const c = new Chess(fen);
    c.move({ from, to, promotion: "q" });
    return c.isCheckmate() ? c.fen() : null;
  } catch {
    return null;
  }
}

/** The move from→to, with a pawn becoming a queen, and the position after it. */
function playMove(fen: string, from: string, to: string): { uci: string; fen: string } | null {
  try {
    const c = new Chess(fen);
    return { uci: c.move({ from, to, promotion: "q" }).lan, fen: c.fen() };
  } catch {
    return null;
  }
}

/** Board size that fits the window. Other screens that swap a board in use it too, so nothing jumps. */
export function useBoardSize(): { boardWidth: number; isDesktop: boolean } {
  // Right from the first render: a board too wide for a phone widens the whole page, and that sticks.
  const [size, setSize] = useState(fitBoard);
  useEffect(() => {
    const fit = () => setSize(fitBoard());
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  return size;
}

function fitBoard(): { boardWidth: number; isDesktop: boolean } {
  if (typeof window === "undefined") return { boardWidth: 460, isDesktop: false };
  const vw = window.innerWidth;
  const maxFromHeight = Math.floor((window.innerHeight - 200) * 0.92);
  if (vw < 700) {
    // Mobile: page padding ~16px each side = 32px total. Card padding now removed (0 horizontal).
    return { boardWidth: Math.max(280, Math.min(vw - 36, maxFromHeight)), isDesktop: false };
  }
  // Desktop: let the board grow with the viewport instead of being pinned
  // at 500px. Cap scales up on larger screens while respecting the sidebar
  // (220 + 16 gap), page padding, and viewport height.
  const containerW = Math.min(1280, vw - 64);
  const upperCap = vw >= 1700 ? 760 : vw >= 1280 ? 680 : 560;
  return { boardWidth: Math.max(300, Math.min(upperCap, containerW - 220 - 16, maxFromHeight)), isDesktop: true };
}

// ── CCT Info Modal ──────────────────────────────────────────────────────────
interface CCTInfoModalProps {
  open: boolean;
  onClose: () => void;
}

function CCTInfoModal({ open, onClose }: CCTInfoModalProps) {
  if (!open) return null;

  return (
    <>
      {/* Backdrop */}
      <div
        onClick={onClose}
        style={{
          position: "fixed",
          inset: 0,
          backgroundColor: "rgba(0, 0, 0, 0.6)",
          zIndex: 999,
        }}
      />
      {/* Modal */}
      <div
        style={{
          position: "fixed",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
          backgroundColor: "#13132b",
          border: "1px solid #2e3a5c",
          borderRadius: "12px",
          padding: "1.5rem",
          maxWidth: "500px",
          width: "90vw",
          maxHeight: "80vh",
          overflowY: "auto",
          zIndex: 1000,
          boxShadow: "0 20px 60px rgba(0, 0, 0, 0.8)",
        }}
      >
        {/* Close button */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: "1rem",
          }}
        >
          <h2 style={{ color: "#4ade80", fontSize: "1.2rem", fontWeight: "bold", margin: 0 }}>
            Checks, Captures &amp; Threats
          </h2>
          <button
            onClick={onClose}
            style={{
              background: "none",
              border: "none",
              color: "#64748b",
              fontSize: "1.5rem",
              cursor: "pointer",
              padding: "0",
              lineHeight: 1,
            }}
            aria-label="Close"
          >
            ×
          </button>
        </div>

        {/* Content */}
        <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem", color: "#e2e8f0", lineHeight: 1.6 }}>
          {/* What is CCT */}
          <div>
            <div style={{ color: "#4ade80", fontSize: "0.9rem", fontWeight: "bold", marginBottom: "0.35rem", textTransform: "uppercase", letterSpacing: "0.05em" }}>
              What is CCT?
            </div>
            <p style={{ margin: 0, fontSize: "0.9rem", color: "#cbd5e1" }}>
              Before making a move, scan the board for <strong>Checks</strong>, <strong>Captures</strong>, and <strong>Threats</strong>. This builds the habit of seeing tactical opportunities before they pass.
            </p>
          </div>

          {/* The three modes */}
          <div>
            <div style={{ color: "#4ade80", fontSize: "0.9rem", fontWeight: "bold", marginBottom: "0.35rem", textTransform: "uppercase", letterSpacing: "0.05em" }}>
              Three Modes
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
              {/* Off */}
              <div
                style={{
                  backgroundColor: "#0d1621",
                  border: "1px solid #1e3a5c",
                  borderRadius: "8px",
                  padding: "0.75rem",
                }}
              >
                <div style={{ color: "#e2e8f0", fontSize: "0.9rem", fontWeight: "700", marginBottom: "0.25rem" }}>
                  ⊘ Off
                </div>
                <p style={{ margin: 0, fontSize: "0.85rem", color: "#94a3b8" }}>
                  No CCT prompts. Solve freely without scanning.
                </p>
              </div>

              {/* Suggested */}
              <div
                style={{
                  backgroundColor: "#0d2218",
                  border: "1px solid #2d5f1f",
                  borderRadius: "8px",
                  padding: "0.75rem",
                }}
              >
                <div style={{ color: "#4ade80", fontSize: "0.9rem", fontWeight: "700", marginBottom: "0.25rem" }}>
                  💡 Suggested
                </div>
                <p style={{ margin: 0, fontSize: "0.85rem", color: "#94a3b8" }}>
                  CCT buttons appear as a reminder, but you can move anytime. Great for building the habit at your own pace.
                </p>
              </div>

              {/* Enforced */}
              <div
                style={{
                  backgroundColor: "#0d1a2a",
                  border: "1px solid #1e3a5c",
                  borderRadius: "8px",
                  padding: "0.75rem",
                }}
              >
                <div style={{ color: "#60a5fa", fontSize: "0.9rem", fontWeight: "700", marginBottom: "0.25rem" }}>
                  🔒 Enforced
                </div>
                <p style={{ margin: 0, fontSize: "0.85rem", color: "#94a3b8" }}>
                  You must check all three (Checks, Captures, Threats) before the board unlocks for your move. Most powerful for skill building.
                </p>
              </div>
            </div>
          </div>

          {/* Info box */}
          <div
            style={{
              backgroundColor: "#0d1621",
              border: "1px solid #2e3a5c",
              borderRadius: "8px",
              padding: "0.75rem",
            }}
          >
            <p style={{ margin: 0, fontSize: "0.85rem", color: "#94a3b8" }}>
              💡 You can change your CCT mode anytime in <strong>Puzzle Settings</strong> below the board.
            </p>
          </div>
        </div>
      </div>
    </>
  );
}

// ── Sidebar Puzzle Settings Button + Popup ──────────────────────────────────
function SidebarPuzzleSettings() {
  const [open, setOpen] = useState(false);
  const [cctMode, setCctModeState] = useState<CCTMode>(() => getCCTMode());
  const [timerLimit, setTimerLimitState] = useState<number>(() => loadPuzzleSettings().timeLimit);

  function handleCCTMode(v: CCTMode) {
    setCctModeState(v);
    saveCCTMode(v);
  }

  function handleTimerLimit(v: number) {
    setTimerLimitState(v);
    const current = loadPuzzleSettings();
    savePuzzleSettings({ ...current, timeLimit: v });
    // Notify TacticBoard in same tab
    window.dispatchEvent(new CustomEvent("ctt_puzzle_settings_changed"));
  }

  const cctOptions: Array<{ value: CCTMode; label: string }> = [
    { value: "off", label: "Off" },
    { value: "suggested", label: "Suggested" },
    { value: "enforced", label: "Enforced" },
  ];

  const timerOptions: Array<{ value: number; label: string }> = [
    { value: 0, label: "Off" },
    { value: 5, label: "5s" },
    { value: 10, label: "10s" },
    { value: 15, label: "15s" },
    { value: 30, label: "30s" },
  ];

  return (
    <div style={{ position: "relative", width: "100%" }}>
      <button
        onClick={() => setOpen((v) => !v)}
        style={{
          backgroundColor: "transparent", border: "1px solid #2e3a5c",
          borderRadius: "6px", padding: "0.45rem 0.6rem",
          color: open ? "#4ade80" : "#475569",
          fontSize: "0.78rem", cursor: "pointer", textAlign: "left",
          width: "100%",
        }}
      >
        ⚙ Puzzle Settings
      </button>
      {open && (
        <>
          <div onClick={() => setOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 99 }} />
          <div style={{
            position: "absolute", top: "calc(100% + 6px)", left: 0,
            backgroundColor: "#13132b", border: "1px solid #2e3a5c",
            borderRadius: "10px", padding: "0.85rem 1rem", zIndex: 100,
            minWidth: "220px", boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
          }}>
            <div style={{ color: "#94a3b8", fontSize: "0.7rem", textTransform: "uppercase", letterSpacing: "0.07em", marginBottom: "0.5rem" }}>
              Puzzle Settings
            </div>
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
            {/* Timer setting */}
            <div style={{ marginTop: "0.65rem", paddingTop: "0.65rem", borderTop: "1px solid #1e2a3a" }}>
              <div style={{ color: "#e2e8f0", fontSize: "0.82rem", fontWeight: "600", marginBottom: "0.15rem" }}>Timer</div>
              <div style={{ color: "#475569", fontSize: "0.72rem", marginBottom: "0.5rem" }}>Countdown per puzzle</div>
              <div style={{ display: "flex", gap: "0.25rem", flexWrap: "wrap" }}>
                {timerOptions.map((opt) => (
                  <button
                    key={opt.value}
                    onClick={() => handleTimerLimit(opt.value)}
                    style={{
                      padding: "0.3rem 0.4rem", borderRadius: "5px", fontSize: "0.72rem",
                      fontWeight: timerLimit === opt.value ? 700 : 400,
                      cursor: "pointer",
                      backgroundColor: timerLimit === opt.value ? "rgba(74,222,128,0.15)" : "transparent",
                      color: timerLimit === opt.value ? "#4ade80" : "#64748b",
                      border: `1px solid ${timerLimit === opt.value ? "#4ade80" : "#2e3a5c"}`,
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {timerLimit === 10 && (
                <div style={{ color: "#475569", fontSize: "0.68rem", marginTop: "0.35rem" }}>
                  ⭐ 10s = mastery standard
                </div>
              )}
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

// ── Tactic Board ────────────────────────────────────────────────────────────

export interface TacticBoardProps {
  puzzleData: { fen: string; solution: string[]; rating: number; theme: string };
  /** Shown instead of the rating, e.g. for positions from the player's games. */
  ratingLabel?: string;
  // `correct` drives mastery accounting (hint-solve passes false so the puzzle
  // doesn't get mastery credit). `usedHint` lets the parent still auto-advance
  // and avoid penalizing the miss streak when the user solved with help.
  // `played` is the line on the board up to and including the wrong move.
  // `mate` is a checkmate that was played instead of the listed move. It counts as right.
  onResult: (correct: boolean, opts?: { usedHint?: boolean; played?: string[]; mate?: string }) => void;
  onAdvance: () => void;
  onRetry: () => void;
  onCctUnlocked?: () => void; // called when CCT completes so parent resets timer
  showAnalysis?: boolean;
  onAnalyzeClick?: () => void;
  /** Leave out the "scan first" advice after each move. The scan buttons stay. */
  quiet?: boolean;
  /** Other first moves that are right as well. */
  accept?: string[];
  /** Asked before a first move is called wrong. The board waits for the answer. */
  checkMove?: (uci: string) => Promise<boolean>;
  /** Shown above the board on phones, instead of "find the tactic". Empty: nothing, the screen asks the question itself. */
  prompt?: string;
  /** The move that led to this position, UCI. Highlighted at the start. */
  arrivedBy?: string;
  /** What the way out of a miss is called, instead of "Next Puzzle". */
  nextLabel?: string;
  /** No countdown here, whatever the puzzle settings say. */
  untimed?: boolean;
  /** Which side is at the bottom. Without it, the side to move. */
  orientation?: "white" | "black";
  /** Shown while the player is thinking. */
  arrows?: Array<{ from: string; to: string; brush?: string }>;
  /** Adds a field to type a move in. It only shows up when the Tab key gets there. */
  typing?: boolean;
  /** On phones, between the board and the buttons. */
  below?: React.ReactNode;
  /** A right move with more to come: the solution goes on at this index, with the player's next move. */
  onStep?: (index: number) => void;
  /** Nothing but the board: no help, no countdown, no scan, whatever the settings say. */
  bare?: boolean;
  /** Hint and Study wait this long after the board came up. A second tap on what was there before must not count as asking for help. */
  helpAfterMs?: number;
}

/** For players without a mouse or a touch screen. */
function TypeMove({ fen, onMove }: { fen: string; onMove: (from: string, to: string) => void }) {
  const [text, setText] = useState("");
  const [wrong, setWrong] = useState(false);
  function play(e: React.FormEvent) {
    e.preventDefault();
    let move: { from: string; to: string };
    try { move = new Chess(fen).move(text.trim()); } catch { setWrong(true); return; }
    setText("");
    onMove(move.from, move.to);
  }
  return (
    <form onSubmit={play} className="type-move" style={{ fontSize: "0.88rem", color: "#cbd5e1" }}>
      <style>{`.type-move:not(:focus-within) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }`}</style>
      <label>
        Type a move, like Nf3, and press Enter:{" "}
        <input
          value={text} onChange={(e) => { setText(e.target.value); setWrong(false); }} aria-invalid={wrong}
          autoComplete="off" autoCapitalize="none" spellCheck={false}
          style={{ width: "5.5rem", backgroundColor: "#0d1621", color: "#e2e8f0", border: `1px solid ${wrong ? "#ef4444" : "#3a4a6a"}`, borderRadius: "6px", padding: "0.4rem 0.5rem", font: "inherit" }}
        />
      </label>
      <span role="status" style={{ color: "#fca5a5" }}>{wrong ? " That move isn't possible here." : ""}</span>
    </form>
  );
}

export function TacticBoard({
  puzzleData, ratingLabel, onResult, onAdvance, onRetry, onCctUnlocked, showAnalysis = false, onAnalyzeClick, quiet = false,
  accept, checkMove, prompt, arrivedBy, nextLabel = "Next Puzzle", untimed = false, orientation: bottom, arrows, typing = false,
  below, helpAfterMs = 0, bare = false, onStep,
}: TacticBoardProps) {
  const [fen, setFen] = useState(puzzleData.fen);
  const [moveIndex, setMoveIndex] = useState(0);
  const [status, setStatus] = useState<"solve" | "checking" | "solved" | "failed">("solve");
  const sideToMove = puzzleData.fen.includes(" b ") ? "Black" : "White";
  const task = prompt ?? `${sideToMove} to move - find the tactic`;
  const [message, setMessage] = useState(task);
  const [firstMove] = useState<[string, string] | undefined>(() => (arrivedBy ? [arrivedBy.slice(0, 2), arrivedBy.slice(2, 4)] : undefined));
  const [lastMove, setLastMove] = useState(firstMove);
  const resultCalledRef = useRef(false);
  const hasScoredRef = useRef(false);
  const askedRef = useRef(0); // which checkMove answer is still wanted
  useEffect(() => () => { askedRef.current++; }, []);
  const retryModeRef = useRef(false);
  const upSince = useRef(0);
  useEffect(() => { upSince.current = performance.now(); }, []);
  const tooSoon = () => performance.now() - upSince.current < helpAfterMs;

  // Sidebar settings popup state
  const [sidebarSettingsOpen, setSidebarSettingsOpen] = useState(false);

  // CCT info modal state
  const [cctInfoOpen, setCctInfoOpen] = useState(false);

  // Puzzle settings (for timer)
  const [puzzleSettings, setPuzzleSettings] = useState<PuzzleSettings>(() => loadPuzzleSettings());

  // Timer state - mirrors Drill Tactics implementation
  const timerLimit = !untimed && !bare && puzzleSettings.timeLimit > 0 ? puzzleSettings.timeLimit : 0;
  const [timeLeft, setTimeLeft] = useState(timerLimit);
  const [timerActive, setTimerActive] = useState(timerLimit > 0);
  const timerColor = timerLimit > 0
    ? (timeLeft / timerLimit <= 0.2 ? "#ef4444" : timeLeft / timerLimit <= 0.5 ? "#f59e0b" : "#4ade80")
    : "#4ade80";

  // CCT Mode - Checks, Captures, Threats
  const [cctMode] = useState<CCTMode>(() => (bare ? "off" : getCCTMode()));
  const [cctChecked, setCctChecked] = useState({ checks: false, captures: false, threats: false });
  const [cctUnlocked, setCctUnlocked] = useState(false);
  const [cctNudge, setCctNudge] = useState(false);
  const [amberBanner, setAmberBanner] = useState(false);
  const [cctContextCard, setCctContextCard] = useState<null | {
    tone: "used" | "ignored" | "missed";
    title: string;
    body: string;
  }>(null);
  // "off" and "suggested" - board always unlocked; "enforced" - locked until all 3 checked
  const cctComplete = cctMode === "off" || cctMode === "suggested" || cctUnlocked;
  const cctAllChecked = cctChecked.checks && cctChecked.captures && cctChecked.threats;
  const cctAnyClickedRef = useRef(false); // tracks if user clicked any CCT button before moving
  const amberShownRef = useRef(false); // only show amber nudge once per puzzle

  // First-wrong-move CCT slide-up tip (one-time, not shown in "off" mode)
  const [showCCTSlideUp, setShowCCTSlideUp] = useState(false);

  // Candidate Move gate (Phase 3): user must mark ≥2 candidate squares before moving
  // Marking needs a right-click, so on touch screens the gate would lock the board.
  const canRightClick = typeof window !== "undefined" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  const candidateGateActive = !bare && puzzleSettings.candidateMoveGate && canRightClick
    && (puzzleData.rating ?? 0) >= puzzleSettings.candidateMinRating;
  const [candidatesMarked, setCandidatesMarked] = useState<string[]>([]);
  const [candidateNudge, setCandidateNudge] = useState(false);
  const [candidateFeedback, setCandidateFeedback] = useState<{ marked: string[]; played: string; matched: boolean } | null>(null);

  // Hint button: 0 = no hint, 1 = piece highlighted, 2 = full move shown.
  // Using a hint denies mastery credit so the puzzle returns in the rotation.
  const [hintLevel, setHintLevel] = useState(0);
  const hintUsedRef = useRef(false);

  // Reset when puzzle position changes
  useEffect(() => {
    setCandidatesMarked([]);
    setCandidateFeedback(null);
    setHintLevel(0);
    hintUsedRef.current = false;
  }, [puzzleData.fen]);

  useEffect(() => {
    if (cctMode === "enforced" && cctAllChecked && !cctUnlocked) {
      setCctUnlocked(true);
      onCctUnlocked?.(); // Reset parent timer so 10s countdown starts from now
    }
    if (cctMode === "suggested" && cctAllChecked && !cctUnlocked) {
      setCctUnlocked(true); // visual state: show "✓ Scanned"
    }
  }, [cctAllChecked, cctMode, cctUnlocked, onCctUnlocked]);

  // The sidebar changes the settings of the puzzle on the board. Settings saved
  // by another tab, or from a linked device, wait for the next puzzle: a time
  // limit that starts in the middle of an attempt could record a miss that the
  // player never made.
  useEffect(() => {
    function onCustom() { setPuzzleSettings(loadPuzzleSettings()); }
    window.addEventListener("ctt_puzzle_settings_changed", onCustom);
    return () => window.removeEventListener("ctt_puzzle_settings_changed", onCustom);
  }, []);

  // Reset timer when puzzle changes
  useEffect(() => {
    setTimeLeft(timerLimit);
    setTimerActive(timerLimit > 0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [puzzleData.fen]);

  // Re-sync when settings change
  useEffect(() => {
    if (status === "solve") {
      setTimeLeft(timerLimit);
      setTimerActive(timerLimit > 0 && !sidebarSettingsOpen);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [puzzleSettings.timeLimit]);

  // Pause timer when settings open
  useEffect(() => {
    if (sidebarSettingsOpen) {
      setTimerActive(false);
    } else if (timerLimit > 0 && status === "solve" && timeLeft > 0) {
      setTimerActive(true);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sidebarSettingsOpen]);

  // Studying stops the countdown, and the board then waits for "Next".
  const studiedRef = useRef(false);

  // Countdown tick
  useEffect(() => {
    if (!timerActive || timeLeft <= 0 || timerLimit === 0 || showAnalysis) return;
    const id = setInterval(() => {
      setTimeLeft((t) => {
        if (t <= 1) {
          setTimerActive(false);
          setStatus("failed");
          setMessage("Time's up!");
          if (!resultCalledRef.current) {
            resultCalledRef.current = true;
            hasScoredRef.current = true;
            onResult(false); // treat as wrong - resets mastery
          }
          return 0;
        }
        return t - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timerActive, timerLimit, showAnalysis]);

  // Auto-advance 1.5s after time expires
  useEffect(() => {
    if (showAnalysis) studiedRef.current = true;
    if (status === "failed" && timeLeft === 0 && timerLimit > 0 && !studiedRef.current) {
      const id = setTimeout(() => onAdvance(), 1500);
      return () => clearTimeout(id);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, timeLeft, showAnalysis]);

  const { boardWidth, isDesktop } = useBoardSize();

  const orientation = bottom ?? (sideToMove === "Black" ? "black" : "white");

  function takeHint() {
    if (status !== "solve" || tooSoon()) return;
    hintUsedRef.current = true;
    setHintLevel((h) => Math.min(2, h + 1));
  }

  function handleMove(from: string, to: string): boolean {
    if (status !== "solve") return false;
    // CCT gate: block moves until all three checked (enforced mode only)
    if (!cctComplete) {
      setCctNudge(true);
      setTimeout(() => setCctNudge(false), 2000);
      return false;
    }
    // Candidate Move gate: require ≥2 candidate squares marked before allowing the move
    if (candidateGateActive && candidatesMarked.length < 2) {
      setCandidateNudge(true);
      setTimeout(() => setCandidateNudge(false), 2200);
      return false;
    }
    // Capture candidate feedback before solution validation; brief flash regardless of correctness
    if (candidateGateActive && candidatesMarked.length >= 2) {
      setCandidateFeedback({
        marked: [...candidatesMarked],
        played: to,
        matched: candidatesMarked.includes(to),
      });
      setTimeout(() => setCandidateFeedback(null), 2000);
    }
    // Suggested mode: nudge if user skipped CCT scan (first 10 sessions only)
    if (cctMode === "suggested" && !cctAnyClickedRef.current && !amberShownRef.current) {
      const nudgeCount = getCCTNudgeCount();
      if (nudgeCount < 10) {
        incrementCCTNudgeCount();
        amberShownRef.current = true;
        setAmberBanner(true);
        setTimeout(() => setAmberBanner(false), 3000);
      }
    }

    const expectedUci = puzzleData.solution[moveIndex];
    const expFrom = expectedUci.slice(0, 2);
    const expTo = expectedUci.slice(2, 4);
    const isCorrect = from === expFrom && to === expTo;

    const solvedAt = (at: string, mate?: string) => {
      setTimerActive(false);
      setLastMove([from, to]);
      setFen(at);
      setStatus("solved");
      const usedHint = hintUsedRef.current;
      setMessage(usedHint ? "Correct (hint used — won't count toward mastery)" : "Correct!");
      if (!resultCalledRef.current) {
        resultCalledRef.current = true;
        onResult(!usedHint, { usedHint, ...(mate && { mate }) });
      }
    };

    const failed = () => {
      setTimerActive(false);
      setStatus("failed");
      setMessage("✗ Wrong");
      if (cctMode !== "off") {
        if (!cctAnyClickedRef.current) {
          setCctContextCard({
            tone: "missed",
            title: "Most players miss this by moving too fast",
            body: "Before your next move, scan Checks → Captures → Threats first. That one habit catches more tactics than guessing ever will.",
          });
        } else {
          setCctContextCard({
            tone: "missed",
            title: "Good - now use the scan more deliberately",
            body: "You engaged with CCT. Next step: slow down and use Checks → Captures → Threats to confirm the tactic before moving.",
          });
        }
      }
      if (!hasScoredRef.current) {
        hasScoredRef.current = true;
        if (!resultCalledRef.current) {
          resultCalledRef.current = true;
          onResult(false, { played: [...puzzleData.solution.slice(0, moveIndex), playMove(fen, from, to)?.uci ?? from + to] });
        }
      }
      // Show CCT slide-up tip on first wrong move if tutorial not yet seen
      if (cctMode !== "off" && !cctContextCard) {
        try {
          if (!localStorage.getItem("ctt_cct_tutorial_seen")) {
            setShowCCTSlideUp(true);
          }
        } catch { /* ignore */ }
      }
    };

    if (!isCorrect) {
      // The puzzle stores one winning line, but any checkmate wins the game.
      const move = playMove(fen, from, to);
      const mate = matesAt(fen, from, to);
      if (mate) { solvedAt(mate, move?.uci); return true; }
      if (move && moveIndex === 0 && accept?.some((uci) => uci.slice(0, 4) === from + to)) { solvedAt(move.fen); return true; }
      if (move && moveIndex === 0 && checkMove) {
        const asked = ++askedRef.current;
        setTimerActive(false);
        setStatus("checking");
        setLastMove([from, to]);
        setFen(move.fen);
        void checkMove(move.uci).catch(() => false).then((right) => {
          if (askedRef.current !== asked) return; // the board moved on
          if (right) { solvedAt(move.fen); return; }
          setLastMove(firstMove);
          setFen(fen);
          failed();
        });
        return true;
      }
      failed();
      return false;
    }

    try {
      const chess = new Chess(fen);
      const promotion = expectedUci.length === 5 ? expectedUci[4] : undefined;
      chess.move({ from, to, promotion });
      const newFen = chess.fen();
      // Update board state immediately so the piece does not snap back first.
      setLastMove([from, to]);
      setFen(newFen);

      const nextIndex = moveIndex + 1;
      if (nextIndex >= puzzleData.solution.length) {
        setTimerActive(false);
        setStatus("solved");
        const usedHint = hintUsedRef.current;
        setMessage(usedHint ? "Correct (hint used — won't count toward mastery)" : "Correct!");
        if (cctMode !== "off") {
          if (cctAnyClickedRef.current) {
            setCctContextCard({
              tone: "used",
              title: "That's CCT — you're building the habit",
              body: "You used Checks → Captures → Threats before moving. Keep doing that and the tactical patterns will get easier to spot.",
            });
          } else {
            setCctContextCard({
              tone: "ignored",
              title: "Nice solve — now make it repeatable",
              body: "Before your next move, try scanning Checks → Captures → Threats first. That's the habit that separates improvers from guessers.",
            });
          }
        }
        if (!resultCalledRef.current) {
          resultCalledRef.current = true;
          // Hint = no mastery credit, so the puzzle returns in the rotation.
          // The `usedHint` flag tells the parent to still auto-advance.
          onResult(!usedHint, { usedHint });
        }
        return true;
      }

      onStep?.(nextIndex + 1);
      // Apply opponent response
      const oppUci = puzzleData.solution[nextIndex];
      setTimeout(() => {
        try {
          const chess2 = new Chess(newFen);
          chess2.move({ from: oppUci.slice(0, 2), to: oppUci.slice(2, 4), promotion: oppUci[4] || undefined });
          setFen(chess2.fen());
          setLastMove([oppUci.slice(0, 2), oppUci.slice(2, 4)]);
          setMoveIndex(nextIndex + 1);
          setMessage("Keep going - find the next move!");
        } catch {
          setStatus("solved");
          const usedHint = hintUsedRef.current;
          setMessage(usedHint ? "Correct (hint used — won't count toward mastery)" : "Correct!");
          if (!resultCalledRef.current) {
            resultCalledRef.current = true;
            onResult(!usedHint, { usedHint });
          }
        }
      }, 400);

      setMoveIndex(nextIndex);
      return true;
    } catch {
      return false;
    }
  }

  const msgColor = status === "solved" ? "#4ade80" : status === "failed" ? "#ef4444" : "#e2e8f0";
  const msgBorder = status === "solved" ? "#4ade80" : status === "failed" ? "#ef4444" : "#2e3a5c";

  return (
    <div style={{ display: "flex", flexDirection: isDesktop ? "row" : "column", alignItems: isDesktop ? "flex-start" : "center", justifyContent: "center", gap: "1rem", overflow: "hidden", width: "100%" }}>

      {/* LEFT COLUMN: CCT + info (desktop only) */}
      {isDesktop && !bare && (
        <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem", width: "220px", flexShrink: 0, paddingTop: "0.25rem" }}>
          {/* CCT Panel - fixed min-height so board never jumps */}
          {cctMode !== "off" && status === "solve" && (
            <div style={{
              backgroundColor: "#0d1621", border: `1px solid ${cctUnlocked ? "#4ade80" : "#2e3a5c"}`,
              borderRadius: "8px", padding: "0.75rem", transition: "border-color 0.2s",
              minHeight: "160px", display: "flex", flexDirection: "column", justifyContent: "flex-start",
            }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "0.4rem" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                  <div style={{ color: "#475569", fontSize: "0.68rem", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.07em" }}>⚡ Scan Before You Move</div>
                  <button
                    onClick={() => setCctInfoOpen(true)}
                    title="Learn about CCT"
                    style={{
                      background: "none",
                      border: "1px solid #3a4a6a",
                      borderRadius: "50%",
                      width: "18px",
                      height: "18px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      color: "#64748b",
                      fontSize: "0.75rem",
                      cursor: "pointer",
                      padding: 0,
                      lineHeight: 1,
                      flexShrink: 0,
                      transition: "all 0.2s",
                    }}
                    onMouseEnter={(e) => {
                      (e.currentTarget as HTMLButtonElement).style.borderColor = "#60a5fa";
                      (e.currentTarget as HTMLButtonElement).style.color = "#60a5fa";
                    }}
                    onMouseLeave={(e) => {
                      (e.currentTarget as HTMLButtonElement).style.borderColor = "#3a4a6a";
                      (e.currentTarget as HTMLButtonElement).style.color = "#64748b";
                    }}
                  >
                    ⓘ
                  </button>
                </div>
                {cctMode === "enforced" && !cctUnlocked && <div style={{ color: "#334155", fontSize: "0.65rem" }}>Board locked</div>}
              </div>
              {!cctUnlocked && !cctAllChecked && (
                <div style={{ color: "#64748b", fontSize: "0.72rem", marginBottom: "0.5rem", lineHeight: 1.45 }}>
                  Before you move, ask: <span style={{ color: "#94a3b8" }}>Can I give check?</span> <span style={{ color: "#94a3b8" }}>Can I capture something?</span> <span style={{ color: "#94a3b8" }}>Is anything under threat?</span>
                </div>
              )}
              {cctUnlocked || cctAllChecked ? (
                <div style={{ color: "#4ade80", fontSize: "0.82rem", fontWeight: 600, textAlign: "center", padding: "0.3rem 0" }}>
                  {cctMode === "enforced" ? "✓ Board unlocked" : "✓ Scanned"}
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
                  {(["checks", "captures", "threats"] as const).map((key) => {
                    const checked = cctChecked[key];
                    const label = key.charAt(0).toUpperCase() + key.slice(1);
                    const icons = { checks: "♟", captures: "⚔", threats: "⚠" };
                    return (
                      <button key={key} onClick={() => {
                        if (!checked) {
                          cctAnyClickedRef.current = true;
                          setCctChecked((prev) => ({ ...prev, [key]: true }));
                        }
                      }}
                        style={{
                          padding: "0.45rem 0.6rem", borderRadius: "6px", fontSize: "0.8rem", fontWeight: 600,
                          cursor: checked ? "default" : "pointer",
                          backgroundColor: checked ? "rgba(74,222,128,0.12)" : "#13132b",
                          color: checked ? "#4ade80" : "#e2e8f0",
                          border: `1px solid ${checked ? "#4ade80" : "#3a4a6a"}`,
                          display: "flex", alignItems: "center", gap: "0.5rem",
                        }}>
                        <span>{checked ? "✓" : icons[key]}</span> {label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {/* Hint - sidebar button. Two tiers: piece, then full move.
              Using a hint disqualifies the puzzle from mastery credit. */}
          <button
            onClick={() => {
              takeHint();
            }}
            disabled={status !== "solve" || hintLevel >= 2}
            title={
              hintLevel === 0
                ? "Show which piece to move"
                : hintLevel === 1
                ? "Show the full move"
                : "Move revealed"
            }
            style={{
              backgroundColor: "transparent",
              border: `1px solid ${hintLevel > 0 ? "#f59e0b" : "#3a4a6a"}`,
              borderRadius: "6px",
              padding: "0.6rem 0.7rem",
              color: hintLevel > 0 ? "#f59e0b" : "#e2e8f0",
              fontSize: "0.88rem",
              cursor: status === "solve" && hintLevel < 2 ? "pointer" : "default",
              textAlign: "left",
              width: "100%",
              opacity: status !== "solve" ? 0.5 : 1,
            }}
          >
            💡 {hintLevel === 0 ? "Hint" : hintLevel === 1 ? "Show full move" : "Move shown"}
          </button>

          {/* Study - sidebar button */}
          {onAnalyzeClick && <button
            onClick={() => { if (!tooSoon()) onAnalyzeClick(); }}
            style={{
              backgroundColor: "transparent", border: "1px solid #3a4a6a",
              borderRadius: "6px", padding: "0.6rem 0.7rem",
              color: showAnalysis ? "#60a5fa" : "#e2e8f0",
              fontSize: "0.88rem", cursor: "pointer", textAlign: "left",
              width: "100%",
            }}
          >
            🔍 {showAnalysis ? "Hide analysis" : "Study with engine"}
          </button>}

          {/* Puzzle Settings - sidebar button + inline popup */}
          <SidebarPuzzleSettings />

          {/* Timer display */}
          {timerLimit > 0 && status === "solve" && (
            <div style={{
              display: "flex", alignItems: "center", gap: "0.4rem",
              backgroundColor: "#0f1621",
              border: `1px solid ${timerColor}`,
              borderRadius: "6px",
              padding: "0.4rem 0.6rem",
              transition: "border-color 0.3s",
            }}>
              <span style={{ fontSize: "0.75rem" }}>⏱</span>
              <span style={{ color: timerColor, fontSize: "1.1rem", fontWeight: "bold", fontFamily: "monospace", transition: "color 0.3s" }}>
                {timeLeft}s
              </span>
              {timeLeft <= 3 && timeLeft > 0 && (
                <span style={{ color: "#ef4444", fontSize: "0.7rem", fontWeight: 600 }}>hurry!</span>
              )}
            </div>
          )}
          {timerLimit > 0 && status !== "solve" && (
            <div style={{
              display: "flex", alignItems: "center", gap: "0.4rem",
              backgroundColor: "#0f1621",
              border: "1px solid #2e3a5c",
              borderRadius: "6px",
              padding: "0.4rem 0.6rem",
            }}>
              <span style={{ fontSize: "0.75rem" }}>⏱</span>
              <span style={{ color: "#475569", fontSize: "1.1rem", fontWeight: "bold", fontFamily: "monospace" }}>
                {timeLeft}s
              </span>
            </div>
          )}

          {/* Puzzle info */}
          <div style={{ color: "#475569", fontSize: "0.75rem", display: "flex", flexDirection: "column", gap: "0.2rem" }}>
            <div>{ratingLabel ?? <>Rating: <span style={{ color: "#94a3b8" }}>{puzzleData.rating}</span></>}</div>
            <div>{sideToMove} to move</div>
          </div>
        </div>
      )}

      {/* RIGHT COLUMN (or single column mobile): board + overlays */}
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "0.5rem" }}>
      {/* Mobile only: message bar above board */}
      {!isDesktop && task !== "" && (status === "solve" || status === "checking") && (
        <div style={{
          fontSize: "0.9rem", fontWeight: 500, color: msgColor,
          padding: "0.5rem 1rem", backgroundColor: "#0d1621", borderRadius: "8px",
          border: `1px solid ${msgBorder}`, textAlign: "center",
          width: "100%", maxWidth: `${boardWidth}px`, boxSizing: "border-box",
        }}>
          {message}
        </div>
      )}

      {/* Candidate Move Gate banner */}
      {candidateGateActive && status === "solve" && !candidateFeedback && (
        <div style={{
          width: boardWidth,
          marginBottom: "0.5rem",
          padding: "0.55rem 0.85rem",
          backgroundColor: candidateNudge ? "#3a1f24" : (candidatesMarked.length >= 2 ? "#0d2419" : "#1a1f2e"),
          border: `1px solid ${candidateNudge ? "#7c3a44" : (candidatesMarked.length >= 2 ? "#1e5c3a" : "#2e3a5c")}`,
          borderRadius: "10px",
          color: candidateNudge ? "#fca5a5" : (candidatesMarked.length >= 2 ? "#86efac" : "#94a3b8"),
          fontSize: "0.78rem",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.5rem",
          transition: "all 0.2s",
        }}>
          <span>
            {candidatesMarked.length >= 2
              ? `✓ Candidates marked: ${candidatesMarked.join(", ")} — make your move`
              : `🎯 Right-click ${2 - candidatesMarked.length} more square${candidatesMarked.length === 1 ? "" : "s"} to mark candidates${candidatesMarked.length === 1 ? ` (so far: ${candidatesMarked[0]})` : ""}`}
          </span>
          {candidatesMarked.length > 0 && (
            <button
              onClick={() => setCandidatesMarked([])}
              style={{ background: "none", border: "none", color: "#64748b", cursor: "pointer", fontSize: "0.7rem", padding: "0.1rem 0.4rem" }}
            >
              clear
            </button>
          )}
        </div>
      )}
      {candidateFeedback && (
        <div style={{
          width: boardWidth,
          marginBottom: "0.5rem",
          padding: "0.55rem 0.85rem",
          backgroundColor: candidateFeedback.matched ? "#0d2419" : "#1f1320",
          border: `1px solid ${candidateFeedback.matched ? "#1e5c3a" : "#5c2e3a"}`,
          borderRadius: "10px",
          color: candidateFeedback.matched ? "#86efac" : "#fca5a5",
          fontSize: "0.78rem",
        }}>
          {candidateFeedback.matched
            ? `✓ Played ${candidateFeedback.played} — was in your candidates (${candidateFeedback.marked.join(", ")})`
            : `Played ${candidateFeedback.played} — not in your candidates (${candidateFeedback.marked.join(", ")}). Slow down and consider all forcing moves.`}
        </div>
      )}

      {/* Board with overlay */}
      <div style={{ position: "relative", width: boardWidth, height: boardWidth, overflow: "hidden" }}>
        <ChessBoard
          fen={fen}
          onMove={handleMove}
          lastMove={lastMove}
          draggable={status === "solve"}
          boardWidth={boardWidth}
          orientation={orientation as "white" | "black"}
          onSquareMarked={candidateGateActive ? (square) => {
            setCandidatesMarked((prev) => prev.includes(square) ? prev : [...prev, square].slice(-3));
          } : undefined}
          customArrows={(() => {
            const scaffolding = !bare && puzzleSettings.showScaffolding && status === "solve"
              ? computeScaffoldingArrows(fen)
              : [];
            const hint: { from: string; to: string; brush?: string }[] = [];
            if (status === "solve" && hintLevel > 0) {
              const expected = puzzleData.solution[moveIndex];
              if (expected && expected.length >= 4) {
                const fromSq = expected.slice(0, 2);
                const toSq = expected.slice(2, 4);
                // Tier 1: circle the piece (chessground draws a circle when from === to).
                // Tier 2: arrow from origin to destination.
                hint.push(
                  hintLevel >= 2
                    ? { from: fromSq, to: toSq, brush: "yellow" }
                    : { from: fromSq, to: fromSq, brush: "yellow" }
                );
              }
            }
            const merged = [...scaffolding, ...(status === "solve" ? arrows ?? [] : []), ...hint];
            return merged.length > 0 ? merged : undefined;
          })()}
        />

        {/* Wrong Answer Overlay - centered on board */}
        {status === "failed" && !bare && (
          <div style={{
            position: "absolute", inset: 0,
            backgroundColor: "rgba(10,15,26,0.93)",
            display: "flex", flexDirection: "column",
            alignItems: "center", justifyContent: "center",
            borderRadius: "4px", padding: "1.5rem",
            gap: "0",
            zIndex: 50, // above Chessground pieces (z-index 2-11)
          }}>
            <div style={{ color: "#ef4444", fontSize: "1.5rem", fontWeight: "900", marginBottom: "0.25rem" }}>✗</div>
            <div style={{ color: "#e2e8f0", fontSize: "1rem", fontWeight: "700", marginBottom: "0.15rem" }}>Missed this one</div>
            <div style={{ color: "#64748b", fontSize: "0.75rem", marginBottom: "1.25rem", textAlign: "center" }}>
              It comes back until you&apos;ve mastered it.
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", width: "100%", maxWidth: "220px" }}>
              <button
                onClick={() => {
                  resultCalledRef.current = false;
                  hasScoredRef.current = false;
                  setFen(puzzleData.fen);
                  setMoveIndex(0);
                  setStatus("solve");
                  setMessage(task);
                  setLastMove(firstMove);
                  // Require CCT scan again on retry - missed puzzle = scan again
                  setCctChecked({ checks: false, captures: false, threats: false });
                  setCctUnlocked(false);
                  cctAnyClickedRef.current = false;
                  amberShownRef.current = false;
                  // Restart timer on retry
                  setTimeLeft(timerLimit);
                  setTimerActive(timerLimit > 0);
                  onRetry(); // set retryPendingRef to block any queued advance
                }}
                style={{ backgroundColor: "#0a1f12", border: "1px solid #4ade80", borderRadius: "8px", padding: "0.55rem 1rem", color: "#4ade80", fontSize: "0.85rem", fontWeight: "600", cursor: "pointer" }}
              >
                ↺ Retry Puzzle
              </button>
              <button
                onClick={() => {
                  if (onAnalyzeClick) onAnalyzeClick();
                  else window.open(`https://lichess.org/analysis?fen=${encodeURIComponent(puzzleData.fen)}`, "_blank");
                }}
                style={{ backgroundColor: "#0a1228", border: "1px solid #60a5fa", borderRadius: "8px", padding: "0.55rem 1rem", color: "#60a5fa", fontSize: "0.85rem", fontWeight: "600", cursor: "pointer" }}
              >
              🔍 Study this puzzle
            </button>
            <button
              onClick={() => onAdvance()}
              style={{
                backgroundColor: "transparent", border: "1px solid #2e3a5c",
                borderRadius: "8px", padding: "0.5rem 1rem",
                color: "#94a3b8", fontSize: "0.85rem", cursor: "pointer",
                textAlign: "left",
              }}
            >
              → {nextLabel}
            </button>
          </div>
        </div>
      )}
      </div>

      {typing && status === "solve" && cctComplete && <TypeMove fen={fen} onMove={handleMove} />}

      {!isDesktop && below}

      {/* Phone: hint and study buttons (the desktop has them in the left column) */}
      {!isDesktop && !bare && (
        <div style={{ display: "flex", gap: "0.5rem", width: "100%", maxWidth: `${boardWidth}px` }}>
          <button
            onClick={takeHint}
            disabled={status !== "solve" || hintLevel >= 2}
            style={{
              flex: 1, minHeight: "46px", borderRadius: "10px", fontSize: "0.9rem", fontWeight: 600, cursor: "pointer",
              backgroundColor: "#0d1621",
              border: `1px solid ${hintLevel > 0 ? "#f59e0b" : "#3a4a6a"}`,
              color: hintLevel > 0 ? "#f59e0b" : "#e2e8f0",
              opacity: status === "solve" ? 1 : 0.5,
            }}
          >
            💡 {hintLevel === 0 ? "Hint" : hintLevel === 1 ? "Show the move" : "Move shown"}
          </button>
          {onAnalyzeClick && <button
            onClick={() => { if (!tooSoon()) onAnalyzeClick(); }}
            style={{
              flex: 1, minHeight: "46px", borderRadius: "10px", fontSize: "0.9rem", fontWeight: 600, cursor: "pointer",
              backgroundColor: "#0d1621", border: "1px solid #3a4a6a", color: "#e2e8f0",
            }}
          >
            🔍 Study
          </button>}
        </div>
      )}

      {/* CCT Panel - mobile only (desktop uses left column), stacked below board */}
      {cctMode !== "off" && status === "solve" && !isDesktop && (
        <div style={{
          width: "100%", maxWidth: `${boardWidth}px`, boxSizing: "border-box",
          backgroundColor: "#0d1621", border: `1px solid ${cctUnlocked ? "#4ade80" : "#2e3a5c"}`,
          borderRadius: "8px", padding: boardWidth < 360 ? "0.5rem 0.75rem" : "0.75rem 1rem",
          transition: "border-color 0.2s",
        }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "0.4rem" }}>
            <div style={{ color: "#475569", fontSize: boardWidth < 360 ? "0.65rem" : "0.72rem", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.07em" }}>
              ⚡ CCT - Scan before you move
            </div>
            {cctMode === "enforced" && !cctUnlocked && (
              <div style={{ color: "#334155", fontSize: boardWidth < 360 ? "0.62rem" : "0.7rem" }}>Board locked</div>
            )}
          </div>
          {!cctUnlocked && !cctAllChecked && (
            <div style={{ color: "#64748b", fontSize: boardWidth < 360 ? "0.68rem" : "0.75rem", marginBottom: "0.5rem", lineHeight: 1.45 }}>
              Scan for: <span style={{ color: "#94a3b8" }}>Checks</span>, <span style={{ color: "#94a3b8" }}>Captures</span>, <span style={{ color: "#94a3b8" }}>Threats</span>. Confirm each below.
            </div>
          )}
          {cctUnlocked || cctAllChecked ? (
            <div style={{ color: "#4ade80", fontSize: boardWidth < 360 ? "0.78rem" : "0.85rem", fontWeight: 600, textAlign: "center", padding: "0.3rem 0", display: "flex", alignItems: "center", justifyContent: "center", gap: "0.5rem" }}>
              <span>✓</span> {cctMode === "enforced" ? "Board unlocked - make your move" : "Scanned"}
            </div>
          ) : (
            <>
              <div style={{ display: "flex", gap: boardWidth < 360 ? "0.4rem" : "0.6rem", marginBottom: "0.35rem" }}>
                {(["checks", "captures", "threats"] as const).map((key) => {
                  const checked = cctChecked[key];
                  const label = key.charAt(0).toUpperCase() + key.slice(1);
                  const descriptions: Record<string, string> = {
                    checks: "Can opponent check me?",
                    captures: "What can be captured?",
                    threats: "What are they threatening?",
                  };
                  return (
                    <button
                      key={key}
                      onClick={() => {
                        if (!checked) {
                          cctAnyClickedRef.current = true;
                          setCctChecked((prev) => ({ ...prev, [key]: true }));
                        }
                      }}
                      title={descriptions[key]}
                      style={{
                        flex: 1,
                        padding: boardWidth < 360 ? "0.35rem 0.25rem" : "0.5rem 0.4rem",
                        borderRadius: "6px",
                        fontSize: boardWidth < 360 ? "0.7rem" : "0.8rem",
                        fontWeight: 600,
                        cursor: checked ? "default" : "pointer",
                        backgroundColor: checked ? "rgba(74,222,128,0.12)" : "#13132b",
                        color: checked ? "#4ade80" : "#e2e8f0",
                        border: `1px solid ${checked ? "#4ade80" : "#3a4a6a"}`,
                        transition: "all 0.15s",
                        display: "flex", flexDirection: "column", alignItems: "center", gap: "0.1rem",
                      }}
                    >
                      <span style={{ fontSize: boardWidth < 360 ? "0.9rem" : "1.1rem" }}>{checked ? "✓" : key === "checks" ? "♟" : key === "captures" ? "⚔" : "⚠"}</span>
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
              <div style={{ color: "#475569", fontSize: boardWidth < 360 ? "0.62rem" : "0.7rem", textAlign: "center" }}>
                {cctMode === "enforced" ? "Tap each after mentally scanning - board unlocks when all 3 confirmed" : "Tap each after mentally scanning"}
              </div>
            </>
          )}
        </div>
      )}

      {/* CCT nudge - flashes when they try to move before completing CCT (enforced mode) */}
      {cctNudge && (
        <div style={{
          width: boardWidth, boxSizing: "border-box",
          backgroundColor: "#1a1000", border: "2px solid #f59e0b",
          borderRadius: "8px", padding: "0.5rem 1rem", textAlign: "center",
          color: "#f59e0b", fontSize: "0.82rem", fontWeight: "700",
        }}>
          ⚡ Complete CCT first - tap Checks, Captures, and Threats below
        </div>
      )}

      {/* Amber banner - suggested mode, user moved without scanning CCT */}
      {!quiet && amberBanner && !cctContextCard && (
        <div style={{
          width: boardWidth, boxSizing: "border-box",
          backgroundColor: "#1a1200", border: "1px solid #f59e0b",
          borderRadius: "8px", padding: "0.5rem 1rem", textAlign: "center",
          color: "#f59e0b", fontSize: "0.8rem", lineHeight: 1.5,
        }}>
          Before your next move, try scanning Checks → Captures → Threats first.
        </div>
      )}

      {/* Contextual post-puzzle CCT reinforcement */}
      {!quiet && cctContextCard && (
        <div style={{
          width: boardWidth,
          boxSizing: "border-box",
          backgroundColor:
            cctContextCard.tone === "used" ? "#0d2218" :
            cctContextCard.tone === "ignored" ? "#1a1200" :
            "#0d1a2a",
          border: `1px solid ${
            cctContextCard.tone === "used" ? "#4ade80" :
            cctContextCard.tone === "ignored" ? "#f59e0b" :
            "#60a5fa"
          }`,
          borderRadius: "10px",
          padding: "0.85rem 1rem",
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: "0.75rem",
        }}>
          <div>
            <div style={{
              color:
                cctContextCard.tone === "used" ? "#4ade80" :
                cctContextCard.tone === "ignored" ? "#f59e0b" :
                "#93c5fd",
              fontSize: "0.84rem",
              fontWeight: 700,
              marginBottom: "0.25rem",
            }}>
              {cctContextCard.title}
            </div>
            <div style={{ color: "#cbd5e1", fontSize: "0.8rem", lineHeight: 1.55 }}>
              {cctContextCard.body}
            </div>
          </div>
          <button
            onClick={() => setCctContextCard(null)}
            style={{
              background: "transparent",
              border: "none",
              color: "#64748b",
              fontSize: "1rem",
              cursor: "pointer",
              padding: 0,
              lineHeight: 1,
              flexShrink: 0,
            }}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      )}

      {/* CCT slide-up tip - shown after first wrong move, non-blocking */}
      {!quiet && showCCTSlideUp && !cctContextCard && (
        <div style={{
          width: boardWidth, boxSizing: "border-box",
          backgroundColor: "#0d1a2a", border: "1px solid #2e75b6",
          borderRadius: "10px", padding: "0.85rem 1rem",
          display: "flex", alignItems: "flex-start", gap: "0.75rem",
        }}>
          <div style={{ flex: 1 }}>
            <div style={{ color: "#93c5fd", fontSize: "0.82rem", lineHeight: 1.6 }}>
              💡 Top players scan <span style={{ color: "#e2e8f0" }}>Checks</span>,{" "}
              <span style={{ color: "#e2e8f0" }}>Captures</span> &amp;{" "}
              <span style={{ color: "#e2e8f0" }}>Threats</span> before moving - it catches patterns like this one.
              Try the CCT buttons above before your next move.
            </div>
          </div>
          <button
            onClick={() => {
              try { localStorage.setItem("ctt_cct_tutorial_seen", "true"); } catch { /* ignore */ }
              setShowCCTSlideUp(false);
            }}
            style={{
              backgroundColor: "transparent", border: "none",
              color: "#475569", fontSize: "1.1rem", cursor: "pointer",
              padding: "0", lineHeight: 1, flexShrink: 0,
            }}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      )}

      {/* Mobile only: puzzle info below board */}
      {!isDesktop && (
        <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", fontSize: "0.78rem", color: "#475569" }}>
          <span>{ratingLabel ?? <>Rating: <span style={{ color: "#94a3b8" }}>{puzzleData.rating}</span></>}</span>
          <span>•</span>
          <span>{sideToMove} to move</span>
        </div>
      )}
      </div>{/* end right column */}

      {/* CCT Info Modal */}
      <CCTInfoModal open={cctInfoOpen} onClose={() => setCctInfoOpen(false)} />
    </div>
  );
}

