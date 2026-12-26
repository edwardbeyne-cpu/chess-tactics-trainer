"use client";

/**
 * Study mode: the missed puzzles one by one, without a clock and without a
 * result. The player works each one out on the board, and can open the engine
 * to see why their own move failed.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Chess } from "chess.js";
import Explain from "@/components/Explain";
import { times } from "@/components/MissedCard";
import StockfishAnalysis from "@/components/StockfishAnalysis";
import { TacticBoard } from "@/components/TacticBoard";
import { MISSED_WAIT_DAYS } from "@/lib/woodpecker";

export interface StudyItem {
  key: string;
  label: string;
  fen: string;
  solution: string[];
  rating: number;
  theme: string;
  misses: number;
  /** Never missed, but too slow: how long it took. */
  slow?: string;
  /** Says what went wrong, instead of the two above. */
  was?: string;
  /** The last wrong try, up to and including the wrong move. */
  tried?: string[];
}

const CARD: React.CSSProperties = { backgroundColor: "#13132b", border: "1px solid #2e3a5c", borderRadius: "12px" };
const BUTTON: React.CSSProperties = { borderRadius: "8px", padding: "0.55rem 1rem", fontSize: "0.9rem", fontWeight: 700, cursor: "pointer" };
const NEXT: React.CSSProperties = { ...BUTTON, backgroundColor: "#4ade80", color: "#0f0f1a", border: "1px solid #4ade80", fontWeight: 800 };
const BACK: React.CSSProperties = { ...BUTTON, backgroundColor: "transparent", color: "#cbd5e1", border: "1px solid #3a4a6a" };

/** A puzzle counts as studied, and "Next" works, once it has been on screen this long. */
const SETTLE_MS = 500;

/** The wrong move the way players write it, like "23. Qxd5". It can also be a reply that the player expected in a whole line. */
function wrongMove(fen: string, tried: string[] | undefined): string | null {
  if (!tried?.length) return null;
  try {
    const c = new Chess(fen);
    for (const uci of tried.slice(0, -1)) c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    const [number, dots] = [c.moveNumber(), c.turn() === "w" ? "." : "..."];
    const last = tried[tried.length - 1];
    return `${number}${dots} ${c.move({ from: last.slice(0, 2), to: last.slice(2, 4), promotion: last[4] ?? "q" }).san}`;
  } catch {
    return null;
  }
}

export default function StudyMissed({ items, note = `Nothing here counts. Each puzzle you study rests for ${MISSED_WAIT_DAYS} days, and then you can try it for real.`, onSeen, onDone }: {
  items: StudyItem[];
  /** Below the board: what studying does. */
  note?: string;
  /** Called for every puzzle that is shown: from then on it has to wait again. */
  onSeen: (item: StudyItem) => void;
  onDone: (studied: number) => void;
}) {
  const [at, setAt] = useState(0);
  const [studied, setStudied] = useState(() => new Set<string>());
  const shownAt = useRef(0);
  const item = items[at];
  const seen = useRef(onSeen);
  useEffect(() => { seen.current = onSeen; }, [onSeen]);
  // Not for one that only flashes by.
  useEffect(() => {
    shownAt.current = Date.now();
    const timer = setTimeout(() => { seen.current(item); setStudied((s) => new Set(s).add(item.key)); }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [item]);
  /** False for the second half of a double click. */
  const settled = useCallback(() => Date.now() - shownAt.current >= SETTLE_MS, []);
  const go = useCallback((n: number) => {
    if (!settled()) return;
    if (n >= items.length) { onDone(studied.size); return; }
    setAt(n);
    window.scrollTo({ top: 0 });
  }, [items.length, onDone, studied, settled]);

  return (
    <div style={{ maxWidth: "1100px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "0.9rem" }}>
      <button onClick={() => onDone(studied.size)} style={{ background: "none", border: "none", padding: "0.2rem 0", color: "#93c5fd", fontSize: "0.9rem", cursor: "pointer", alignSelf: "flex-start" }}>
        ← Stop studying
      </button>
      <Item key={item.key} item={item} place={`${at + 1} of ${items.length}`} last={at === items.length - 1} settled={settled} onBack={at > 0 ? () => go(at - 1) : null} onNext={() => go(at + 1)} />
      <p style={{ color: "#94a3b8", fontSize: "0.86rem", lineHeight: 1.5, margin: 0 }}>
        {note}
      </p>
    </div>
  );
}

function Item({ item, place, last, settled, onBack, onNext }: {
  item: StudyItem; place: string; last: boolean; settled: () => boolean; onBack: (() => void) | null; onNext: () => void;
}) {
  const [message, setMessage] = useState<{ good: boolean; text: string } | null>(null);
  const [explaining, setExplaining] = useState(false); // tried or looked up, in place of the board
  const [studying, setStudying] = useState(false);
  const [tried, setTried] = useState(item.tried);
  const before = wrongMove(item.fen, item.tried);
  const reply = item.tried !== undefined && item.tried.length % 2 === 0;
  // The summary compares one wrong move of the player with the puzzle's line.
  const comparable = tried && tried.length % 2 === 1 && tried.slice(0, -1).every((m, i) => m === item.solution[i]) ? tried : undefined;
  const close = useCallback(() => setStudying(false), []);
  return (
    <>
      <div style={{ ...CARD, padding: "0.8rem 0 1rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.6rem", flexWrap: "wrap", padding: "0 0.9rem 0.6rem" }}>
          <div style={{ minWidth: 0, flex: "1 1 200px" }}>
            <div style={{ color: "#93c5fd", fontWeight: 800, fontSize: "0.98rem" }}>Study · {place}</div>
            <div aria-live="polite" style={{ fontSize: "0.86rem", fontWeight: message ? 600 : 400, lineHeight: 1.4, color: message ? (message.good ? "#4ade80" : "#fca5a5") : "#94a3b8" }}>
              {message?.text ?? `${item.label}, ${item.was ? item.was : item.slow ? `right, but it took ${item.slow}` : `missed ${times(item.misses)}`}.${before ? ` You ${reply ? `expected ${before}, and there was a better defense` : item.slow ? `tried ${before} later, and that is wrong` : `played ${before}`}.` : ""}`}
            </div>
          </div>
          <div style={{ display: "flex", gap: "0.5rem", flexShrink: 0 }}>
            {/* Kept in place on the first one: the second tap of a double tap must not land on another button. */}
            <button style={{ ...BACK, visibility: onBack ? "visible" : "hidden" }} disabled={!onBack} onClick={onBack ?? undefined}>Previous</button>
            {!explaining && <button style={BACK} onClick={() => { if (settled()) setExplaining(true); }}>Show answer</button>}
            <button style={NEXT} onClick={onNext}>{last ? "Finish" : "Next"}</button>
          </div>
        </div>
        {explaining ? (
          <Explain fen={item.fen} solution={item.solution} tried={comparable} theme={item.theme} onStudy={() => setStudying(true)} onTry={() => { setExplaining(false); setMessage(null); }} />
        ) : (
          <TacticBoard
            puzzleData={{ fen: item.fen, solution: item.solution, rating: item.rating, theme: item.theme }}
            prompt={`${item.fen.includes(" b ") ? "Black" : "White"} to move. Take your time.`}
            onResult={(correct, opts) => {
              if (opts?.played) setTried(opts.played);
              setMessage(correct ? { good: true, text: comparable ? "That's it. Here is why it works, and why the other move didn't." : "That's it. Here is why it works." }
                : opts?.usedHint ? { good: true, text: "That's the move, with a hint." } : { good: false, text: "Not that one. Here is why." });
              setExplaining(true);
            }}
            onAdvance={onNext}
            onRetry={() => {}}
            showAnalysis={studying}
            onAnalyzeClick={() => setStudying(true)}
            untimed
            quiet
          />
        )}
      </div>
      {studying && (
        <StockfishAnalysis fen={item.fen} orientation={item.fen.includes(" b ") ? "black" : "white"} solution={item.solution} tried={tried} onClose={close} />
      )}
    </>
  );
}
