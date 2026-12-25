"use client";

/**
 * Study panel: explore a position with Stockfish.
 *
 * Move pieces freely and the engine re-evaluates after every move. When it is
 * opened from a puzzle it also lists the puzzle's answer and the line the
 * player tried, so both can be stepped through and compared.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import ChessBoard from "./ChessBoard";
import { LiveEngine, type LiveLine } from "@/lib/stockfish-client";

export interface Step {
  uci: string;
  san: string;
  fen: string; // after the move
}

/** Replay UCI moves from `fen`, stopping at the first illegal one. */
export function replay(fen: string, moves: string[]): Step[] {
  const steps: Step[] = [];
  try {
    const c = new Chess(fen);
    for (const uci of moves) {
      const mv = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || "q" });
      steps.push({ uci: mv.from + mv.to + (mv.promotion ?? ""), san: mv.san, fen: c.fen() });
    }
  } catch { /* keep the legal part */ }
  return steps;
}

/** Score from White's side; mates count as a huge advantage. */
function whiteScore(line: LiveLine, fen: string): { cp: number; text: string } {
  const sign = fen.includes(" b ") ? -1 : 1;
  if (line.mate !== null) {
    const m = line.mate * sign;
    return { cp: m > 0 ? 10_000 : -10_000, text: `${m > 0 ? "" : "−"}M${Math.abs(m)}` };
  }
  const cp = (line.score ?? 0) * sign;
  return { cp, text: `${cp >= 0 ? "+" : "−"}${(Math.abs(cp) / 100).toFixed(1)}` };
}

function verdict(cp: number): string {
  const size = Math.abs(cp);
  if (size < 60) return "About equal";
  const side = cp > 0 ? "White" : "Black";
  if (size >= 9_000) return `${side} has a forced checkmate`;
  if (size < 150) return `${side} is slightly better`;
  if (size < 400) return `${side} is clearly better`;
  return `${side} is winning`;
}

function gameOver(fen: string): { cp: number; text: string } | null {
  const c = new Chess(fen);
  if (c.isCheckmate()) {
    return c.turn() === "w" ? { cp: -10_000, text: "Checkmate. Black wins" } : { cp: 10_000, text: "Checkmate. White wins" };
  }
  return c.isGameOver() ? { cp: 0, text: "Draw" } : null;
}

const NAV_BUTTON: React.CSSProperties = {
  flex: 1, minHeight: "42px", backgroundColor: "#0d1621", border: "1px solid #2e3a5c",
  borderRadius: "8px", color: "#e2e8f0", fontSize: "1rem", cursor: "pointer",
};

export function MoveRow({ startFen, steps, active, accent, onPick }: {
  startFen: string;
  steps: Step[];
  /** How many of these moves are on the board right now. */
  active: number;
  accent: string;
  onPick: (count: number) => void;
}) {
  const parts = startFen.split(" ");
  const offset = parts[1] === "b" ? 1 : 0;
  const first = parseInt(parts[5] ?? "1", 10) || 1;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.1rem", lineHeight: 1.7 }}>
      {steps.map((s, i) => {
        const whiteMove = (i + offset) % 2 === 0;
        const number = first + Math.floor((i + offset) / 2);
        return (
          <span key={i} style={{ display: "inline-flex", alignItems: "center" }}>
            {(whiteMove || i === 0) && (
              <span style={{ color: "#64748b", fontSize: "0.78rem", marginLeft: i ? "0.25rem" : 0 }}>
                {number}{whiteMove ? "." : "…"}
              </span>
            )}
            <button
              onClick={() => onPick(i + 1)}
              style={{
                background: i < active ? "#1e3a5f" : "none", border: "none", borderRadius: "4px",
                color: accent, fontFamily: "inherit", fontSize: "0.92rem", fontWeight: 600,
                padding: "0.15rem 0.3rem", cursor: "pointer",
              }}
            >
              {s.san}
            </button>
          </span>
        );
      })}
    </div>
  );
}

const LABEL: React.CSSProperties = {
  color: "#94a3b8", fontSize: "0.72rem", fontWeight: 700, letterSpacing: "0.05em",
  textTransform: "uppercase", marginBottom: "0.2rem",
};

export default function StockfishAnalysis({ fen, orientation, onClose, solution, tried, triedName = "What you played", answered }: {
  fen: string;
  orientation: "white" | "black";
  onClose: () => void;
  /** The puzzle's winning line, UCI. */
  solution?: string[];
  /** What the player did, UCI, ending in the wrong move. */
  tried?: string[];
  triedName?: string;
  /** The best play after `tried`, if it is known. The engine's moves, not the game's. */
  answered?: string[];
}) {
  const [path, setPath] = useState<Step[]>([]);
  const [ply, setPly] = useState(0);
  const [result, setResult] = useState<{ fen: string; lines: LiveLine[]; done: boolean }>({ fen: "", lines: [], done: false });
  const [error, setError] = useState<string | null>(null);
  const [boardWidth, setBoardWidth] = useState(380);
  const engineRef = useRef<LiveEngine | null>(null);

  const currentFen = ply > 0 ? path[ply - 1].fen : fen;
  const over = useMemo(() => gameOver(currentFen), [currentFen]);
  const answer = useMemo(() => replay(fen, solution ?? []), [fen, solution]);
  const attempt = useMemo(() => replay(fen, tried ?? []), [fen, tried]);
  const punished = useMemo(() => replay(fen, [...(tried ?? []), ...(answered ?? [])]), [fen, tried, answered]);

  useEffect(() => {
    const engine = new LiveEngine({
      // Lines mean it is working, even if it was slow enough to be reported.
      onLines: (at, lines) => { setError(null); setResult({ fen: at, lines, done: false }); },
      onDone: (at) => setResult((r) => (r.fen === at ? { ...r, done: true } : r)),
      onError: setError,
    });
    engineRef.current = engine;
    return () => { engine.dispose(); engineRef.current = null; };
  }, []);

  useEffect(() => {
    if (!over) engineRef.current?.analyze(currentFen);
  }, [currentFen, over]);

  useEffect(() => {
    const fit = () => setBoardWidth(Math.max(260, Math.min(420, window.innerWidth - 76, window.innerHeight - 220)));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") setPly((p) => Math.max(0, p - 1));
      else if (e.key === "ArrowRight") setPly((p) => Math.min(path.length, p + 1));
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, path.length]);

  const handleMove = useCallback((from: string, to: string): boolean => {
    const step = replay(currentFen, [from + to])[0];
    if (!step) return false;
    setPath((p) => [...p.slice(0, ply), step]);
    setPly(ply + 1);
    return true;
  }, [currentFen, ply]);

  const show = (steps: Step[], count: number) => { setPath(steps); setPly(count); };
  /** How far the board currently follows `steps`. */
  const following = (steps: Step[]) => {
    let n = 0;
    while (n < ply && n < steps.length && path[n].uci === steps[n].uci) n++;
    return n === ply ? n : 0;
  };

  // Lines from an earlier position are never shown against the new board.
  const lines = !over && result.fen === currentFen ? result.lines : [];
  const top = lines[0] ? whiteScore(lines[0], currentFen) : null;
  const score = over ?? top;
  const whiteShare = score ? 50 + 48 * Math.tanh(score.cp / 400) : 50;
  const last = ply > 0 ? path[ply - 1].uci : null;
  const bestMove = lines[0]?.pv[0];

  return (
    <div
      role="dialog"
      aria-label="Study this position"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      style={{
        position: "fixed", inset: 0, zIndex: 2000, backgroundColor: "rgba(0,0,0,0.88)",
        display: "flex", alignItems: "flex-start", justifyContent: "center",
        overflowY: "auto", padding: "0.75rem",
      }}
    >
      <div style={{
        width: "100%", maxWidth: "900px", margin: "auto", backgroundColor: "#13132b",
        border: "1px solid #2e3a5c", borderRadius: "14px", padding: "1rem",
      }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem" }}>
          <div>
            <div style={{ color: "#e2e8f0", fontWeight: 800, fontSize: "1.05rem" }}>Study this position</div>
            <div style={{ color: "#94a3b8", fontSize: "0.82rem" }}>Try any move. The engine answers each one.</div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            style={{ background: "none", border: "none", color: "#94a3b8", cursor: "pointer", fontSize: "1.6rem", lineHeight: 1, padding: "0.4rem 0.6rem" }}
          >
            ×
          </button>
        </div>

        <div style={{ display: "flex", gap: "1.1rem", flexWrap: "wrap", justifyContent: "center" }}>
          <div>
            <div style={{ display: "flex", gap: "8px" }}>
              <div
                aria-hidden
                style={{
                  width: "12px", height: boardWidth, borderRadius: "4px", overflow: "hidden",
                  display: "flex", flexDirection: orientation === "white" ? "column" : "column-reverse",
                  border: "1px solid #2e3a5c", backgroundColor: "#0a0a14",
                }}
              >
                <div style={{ height: `${100 - whiteShare}%`, transition: "height 0.4s" }} />
                <div style={{ flex: 1, backgroundColor: "#e2e8f0" }} />
              </div>
              <ChessBoard
                fen={currentFen}
                orientation={orientation}
                lastMove={last ? [last.slice(0, 2), last.slice(2, 4)] : undefined}
                onMove={handleMove}
                boardWidth={boardWidth}
                customArrows={bestMove ? [{ from: bestMove.slice(0, 2), to: bestMove.slice(2, 4), brush: "blue" }] : undefined}
              />
            </div>
            <div style={{ display: "flex", gap: "0.4rem", marginTop: "0.6rem" }}>
              <button style={NAV_BUTTON} disabled={ply === 0} onClick={() => setPly(0)} aria-label="Back to the start">⏮</button>
              <button style={NAV_BUTTON} disabled={ply === 0} onClick={() => setPly(ply - 1)} aria-label="One move back">◀</button>
              <button style={NAV_BUTTON} disabled={ply >= path.length} onClick={() => setPly(ply + 1)} aria-label="One move forward">▶</button>
            </div>
          </div>

          <div style={{ flex: "1 1 260px", minWidth: 0, display: "flex", flexDirection: "column", gap: "0.7rem" }}>
            <div style={{ backgroundColor: "#0d1621", border: "1px solid #1e3a5c", borderRadius: "10px", padding: "0.7rem 0.9rem" }}>
              {error ? (
                <div style={{ color: "#fca5a5", fontSize: "0.9rem" }}>{error}</div>
              ) : over ? (
                <div style={{ color: "#e2e8f0", fontWeight: 700 }}>{over.text}</div>
              ) : (
                <>
                  <span style={{ color: "#e2e8f0", fontWeight: 800, fontSize: "1.35rem", fontVariantNumeric: "tabular-nums" }}>
                    {top?.text ?? "…"}
                  </span>
                  <span style={{ color: "#94a3b8", fontSize: "0.88rem", marginLeft: "0.6rem" }}>
                    {top ? verdict(top.cp) : "Thinking"}
                  </span>
                  <span style={{ color: "#64748b", fontSize: "0.75rem", marginLeft: "0.5rem" }}>
                    {lines[0] ? `depth ${lines[0].depth}${result.done ? "" : "…"}` : ""}
                  </span>
                </>
              )}
            </div>

            {answer.length > 0 && (
              <div style={{ backgroundColor: "#0d2218", border: "1px solid #1e5c3a", borderRadius: "10px", padding: "0.7rem 0.9rem" }}>
                <div style={LABEL}>Puzzle answer</div>
                <MoveRow startFen={fen} steps={answer} active={following(answer)} accent="#86efac" onPick={(n) => show(answer, n)} />
              </div>
            )}

            {attempt.length > 0 && (
              <div style={{ backgroundColor: "#1f1013", border: "1px solid #5c2e3a", borderRadius: "10px", padding: "0.7rem 0.9rem" }}>
                <div style={LABEL}>{triedName}</div>
                <MoveRow startFen={fen} steps={attempt} active={Math.min(following(punished), attempt.length)} accent="#fca5a5" onPick={(n) => show(punished, n)} />
                {punished.length > attempt.length ? (
                  <>
                    <div style={{ ...LABEL, margin: "0.45rem 0 0.2rem" }}>How it goes on</div>
                    <MoveRow
                      startFen={attempt[attempt.length - 1].fen}
                      steps={punished.slice(attempt.length)}
                      active={Math.max(0, following(punished) - attempt.length)}
                      accent="#fca5a5"
                      onPick={(n) => show(punished, attempt.length + n)}
                    />
                  </>
                ) : (
                  <div style={{ color: "#94a3b8", fontSize: "0.8rem" }}>
                    Tap your last move to see how the engine answers it.
                  </div>
                )}
              </div>
            )}

            {!over && !error && (
              <div>
                <div style={LABEL}>Best moves from here</div>
                {lines.length === 0 && <div style={{ color: "#94a3b8", fontSize: "0.85rem" }}>Starting the engine…</div>}
                {lines.map((line) => {
                  const steps = replay(currentFen, line.pv.slice(0, 8));
                  const s = whiteScore(line, currentFen);
                  return (
                    <div key={line.multipv} style={{ display: "flex", gap: "0.6rem", padding: "0.35rem 0", borderTop: "1px solid #1e2a3a" }}>
                      <span style={{ color: "#e2e8f0", fontWeight: 700, fontSize: "0.88rem", minWidth: "3.1rem", lineHeight: 1.9, fontVariantNumeric: "tabular-nums" }}>
                        {s.text}
                      </span>
                      <MoveRow
                        startFen={currentFen}
                        steps={steps}
                        active={0}
                        accent="#93c5fd"
                        onPick={(n) => show([...path.slice(0, ply), ...steps], ply + n)}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
