"use client";

/**
 * What went wrong, right after a miss: the move that was played, what it cost,
 * how the opponent answers it, and what was better. The same picture as the
 * answer in My Games.
 */

import { useEffect, useMemo, useState } from "react";
import ChessBoard from "@/components/ChessBoard";
import { useBoardSize } from "@/components/TacticBoard";
import { drillType } from "@/lib/drills";
import { after, inWords } from "@/lib/moments";
import { StockfishClient } from "@/lib/stockfish-client";
import { whyWrong, type Why } from "@/lib/why";

/** Without an answer by then, the engine is stuck. The rest of the summary does not need it. */
const GIVE_UP_MS = 12_000;

const NOTE: React.CSSProperties = { color: "#94a3b8", fontSize: "0.82rem" };
const MOVES: React.CSSProperties = { fontWeight: 600, lineHeight: 1.6 };
const BUTTON: React.CSSProperties = {
  backgroundColor: "transparent", color: "#e2e8f0", border: "1px solid #3a4a6a", borderRadius: "8px",
  padding: "0.55rem 0.95rem", fontSize: "0.88rem", fontWeight: 600, cursor: "pointer",
};

/** null while the engine is looking, false when it can't say. `known` and `threat`: see whyWrong(). */
export function useWhy(fen: string, move: string | undefined, known?: number, threat?: string): Why | null | false {
  const [why, setWhy] = useState<{ of: string; is: Why | false } | null>(null);
  const of = `${fen}|${move}`;
  useEffect(() => {
    if (!move) return;
    const client = new StockfishClient();
    let gone = false;
    const say = (is: Why | null) => { if (!gone) { gone = true; setWhy({ of: `${fen}|${move}`, is: is ?? false }); } };
    const timer = setTimeout(() => say(null), GIVE_UP_MS);
    whyWrong((...search) => client.analyzeFen(...search), fen, move, known, threat).then(say, () => say(null));
    return () => { gone = true; clearTimeout(timer); client.dispose(); };
  }, [fen, move, known, threat]);
  return why?.of === of ? why.is : null;
}

export default function Explain({ fen, solution, tried, theme, onTry, onStudy }: {
  fen: string;
  solution: string[];
  /** The line on the board up to and including the wrong move. */
  tried?: string[];
  theme: string;
  onTry: () => void;
  onStudy: () => void;
}) {
  const { boardWidth, isDesktop } = useBoardSize();
  // The first moves may have been right: what matters is the position where it went wrong.
  const at = useMemo(() => {
    const right = tried?.slice(0, -1) ?? [];
    let position = fen;
    for (const uci of right) position = after(position, uci) ?? position;
    // Tries saved by an earlier version don't say what a pawn became. The board always makes a queen.
    const last = tried?.at(-1);
    const wrong = last && !after(position, last) && after(position, `${last}q`) ? `${last}q` : last;
    return { fen: position, wrong, better: solution.slice(right.length) };
  }, [fen, solution, tried]);
  const why = useWhy(at.fen, at.wrong);
  const lesson = drillType(theme);
  const next = at.wrong ? after(at.fen, at.wrong) : null;
  const arrow = (uci: string, brush: string) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), brush });

  return (
    <div role="region" aria-label="What went wrong" style={{ display: "flex", flexDirection: isDesktop ? "row-reverse" : "column", alignItems: isDesktop ? "flex-start" : "center", justifyContent: "center", gap: "1rem" }}>
      {/* The file letters stick out on the right, which would widen the page on a phone. */}
      <div style={{ width: boardWidth, height: boardWidth, overflow: "hidden", flexShrink: 0 }}>
        <ChessBoard
          fen={at.fen} orientation={fen.includes(" b ") ? "black" : "white"} draggable={false} boardWidth={boardWidth}
          customArrows={[...(at.wrong ? [arrow(at.wrong, "red")] : []), ...(at.better[0] ? [arrow(at.better[0], "blue")] : [])]}
        />
      </div>
      <div style={{ width: isDesktop ? "220px" : "100%", padding: isDesktop ? 0 : "0 0.9rem", display: "flex", flexDirection: "column", gap: "0.8rem", boxSizing: "border-box" }}>
        {at.wrong && next && (
          // Room for the engine's part from the start, or the buttons below would move under the cursor.
          <div style={{ minHeight: why === false ? 0 : isDesktop ? "13.5rem" : "10rem" }}>
            <div style={{ color: "#fca5a5", fontWeight: 800, fontSize: "1.05rem" }}>You played {inWords(at.fen, [at.wrong])}</div>
            {why && <div style={{ color: "#e2e8f0", fontWeight: 700 }}>Win chance {why.before}% to {why.after}%</div>}
            {why && why.what && <div style={{ color: "#94a3b8", fontSize: "0.9rem", lineHeight: 1.5, marginTop: "0.2rem" }}>{why.what}</div>}
            {why !== false && (why === null || why.reply.length > 0) && (
              <div style={{ marginTop: "0.8rem" }}>
                <div style={NOTE}>How it goes on</div>
                <div style={{ ...MOVES, color: why ? "#fca5a5" : "#94a3b8" }}>{why ? inWords(next, why.reply) : "Checking…"}</div>
              </div>
            )}
          </div>
        )}
        <div>
          <div style={NOTE}>{at.wrong ? "Better" : "The answer"}</div>
          <div style={{ ...MOVES, color: "#93c5fd" }}>{inWords(at.fen, at.better)}</div>
        </div>
        {lesson && (
          <div>
            <div style={NOTE}>{lesson.name}</div>
            <div style={{ color: "#cbd5e1", fontSize: "0.9rem", lineHeight: 1.5 }}>{lesson.what}</div>
          </div>
        )}
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
          <button style={BUTTON} onClick={onStudy}>Study with engine</button>
          <button style={BUTTON} onClick={onTry}>Try it on the board</button>
        </div>
      </div>
    </div>
  );
}
