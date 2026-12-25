"use client";

/**
 * A calculation puzzle. The player enters the whole line, the opponent's
 * replies too, while the pieces stay where they are. Then the board plays it
 * and shows how far it was right. The rules are in lib/line.ts.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ChessBoard from "@/components/ChessBoard";
import { useWhy } from "@/components/Explain";
import { PRIMARY, QUIET } from "@/components/MomentPractice";
import { replay, type Step } from "@/components/StockfishAnalysis";
import { useBoardSize } from "@/components/TacticBoard";
import { drillType } from "@/lib/drills";
import {
  aboutReply, cantPick, enterMove, enterTyped, findHint, hintFits, hintText, isOver, judgeLine, loadDraft, nameAt, picksAnother, PIECE_NAME, reached,
  remembering, saveDraft, sideName, worthShowing, type Entered, type Hint, type LookUp, type Verdict,
} from "@/lib/line";
import type { WoodpeckerPuzzle } from "@/lib/woodpecker";

/** thinking: entering. checking: the engine looks at it. playing: the board shows the line. summary: until "Next". */
export type LineStage = "thinking" | "checking" | "playing" | "summary";

type Puzzle = Pick<WoodpeckerPuzzle, "id" | "fen" | "solution" | "rating" | "theme">;
type Help = "hint" | "answer" | null;

/** Asking for help ignores a tap this soon after the puzzle or a hint came up: it was meant for what was there before. */
const TOO_SOON_MS = 700;
/** Without an answer by then, the player is told that the line is being checked. */
const NOTICEABLE_MS = 150;
/** How long the arrow of a move just entered stays. */
const FLASH_MS = 800;

const GREEN = "#86efac", RED = "#fca5a5", BLUE = "#93c5fd", AMBER = "#fbbf24", BRIGHT = "#e2e8f0", GRAY = "#94a3b8", DIM = "#7c8aa0";
const NOTE: React.CSSProperties = { color: GRAY, fontSize: "0.82rem" };
const PROSE: React.CSSProperties = { color: "#cbd5e1", fontSize: "0.9rem", lineHeight: 1.5 };
const LINK: React.CSSProperties = { background: "none", border: "none", padding: 0, font: "inherit", color: BLUE, cursor: "pointer" };

const arrow = (uci: string, brush: string) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), brush });

export default function LinePractice({ puzzle, ratingLabel, look, onResult, onStage, onStudy, onTry, onNext }: {
  puzzle: Puzzle;
  /** Shown instead of the rating. */
  ratingLabel?: string;
  /** The engine. */
  look: LookUp;
  /** Called once. The same as for the board that moves the pieces: see TacticBoard. */
  onResult: (correct: boolean, opts?: { usedHint?: boolean; played?: string[]; lookedUp?: boolean }) => void;
  onStage: (stage: LineStage) => void;
  onStudy: () => void;
  onTry: () => void;
  onNext: () => void;
}) {
  const [done, setDone] = useState<{ line: string[]; verdict: Verdict | null; help: Help } | null>(null);
  return done
    ? <Summary puzzle={puzzle} {...done} onStage={onStage} onStudy={onStudy} onTry={onTry} onNext={onNext} />
    : <Entering puzzle={puzzle} ratingLabel={ratingLabel} look={look} onStage={onStage} onResult={onResult} onDone={(line, verdict, help) => setDone({ line, verdict, help })} />;
}

// ── Layout ──────────────────────────────────────────────────────────────────

/** The board with a column on its left, or below it on a phone: where every board of the app is, so nothing jumps. */
function Beside({ board, children }: { board: (width: number) => React.ReactNode; children: (isDesktop: boolean) => React.ReactNode }) {
  const { boardWidth, isDesktop } = useBoardSize();
  return (
    // Cut off at the sides: a board that is still too wide while the window changes must not widen the page, or it stays that way.
    <div style={{ display: "flex", flexDirection: isDesktop ? "row-reverse" : "column", alignItems: isDesktop ? "flex-start" : "center", justifyContent: "center", gap: isDesktop ? "1rem" : "0.6rem", width: "100%", overflow: "hidden" }}>
      {/* On wide screens the column gets some of the empty space next to it. */}
      <style>{`@media (max-width: 900px) { .line-side { padding-left: 0.5rem !important; } } @media (min-width: 1240px) { .line-side { width: 290px !important; margin-left: -70px; } } @media (min-width: 1700px) { .line-side { width: 255px !important; margin-left: -35px; } }`}</style>
      {/* The row of file letters is a little lower than the board. */}
      <div style={{ width: boardWidth, height: boardWidth, overflow: "hidden", flexShrink: 0, position: "relative" }}>{board(boardWidth)}</div>
      <div className={isDesktop ? "line-side" : undefined} style={{ width: isDesktop ? "220px" : "100%", flexShrink: 0, padding: isDesktop ? 0 : "0 0.9rem", boxSizing: "border-box" }}>{children(isDesktop)}</div>
    </div>
  );
}

/** Moves with their numbers. With `onPick` they can be tapped. */
function Moves({ fen, steps, color, active = 0, onPick, after }: {
  fen: string; steps: Step[]; color: (i: number) => string;
  /** How many of them are on the board. */
  active?: number;
  onPick?: (count: number) => void;
  /** Follows the last move. */
  after?: React.ReactNode;
}) {
  const [, turn, , , , first] = fen.split(" ");
  const offset = turn === "b" ? 1 : 0;
  const number = (i: number) => {
    const white = (i + offset) % 2 === 0;
    return white || i === 0 ? `${Number(first) + Math.floor((i + offset) / 2)}${white ? "." : "…"}` : "";
  };
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "0 0.15rem", lineHeight: 1.7 }}>
      {steps.map((s, i) => {
        const look: React.CSSProperties = { color: color(i), fontWeight: 700, fontSize: "0.96rem", padding: "0.1rem 0.25rem", borderRadius: "4px", backgroundColor: i < active ? "#1e3a5f" : "transparent" };
        return (
          <span key={i} style={{ whiteSpace: "nowrap" }}>
            {number(i) && <span style={{ color: DIM, fontSize: "0.8rem", marginLeft: i ? "0.2rem" : 0 }}>{number(i)}</span>}
            {onPick ? <button onClick={() => onPick(i + 1)} style={{ ...look, border: "none", fontFamily: "inherit", cursor: "pointer" }}>{s.san}</button> : <span style={look}>{s.san}</span>}
          </span>
        );
      })}
      {after && <span style={{ whiteSpace: "nowrap" }}>{number(steps.length) && <span style={{ color: DIM, fontSize: "0.8rem", marginLeft: steps.length ? "0.2rem" : 0 }}>{number(steps.length)}</span>}{after}</span>}
    </div>
  );
}

// ── Entering the line ───────────────────────────────────────────────────────

const INTRO_KEY = "ctt_line_intro";
const introSeen = () => { try { return localStorage.getItem(INTRO_KEY) !== null; } catch { return false; } };
const rememberIntro = () => { try { localStorage.setItem(INTRO_KEY, "1"); } catch { /* full: it shows again */ } };

function Entering({ puzzle, ratingLabel, look, onResult, onStage, onDone }: {
  puzzle: Puzzle; ratingLabel?: string; look: LookUp;
  onResult: (correct: boolean, opts?: { usedHint?: boolean; played?: string[]; lookedUp?: boolean }) => void;
  onStage: (stage: LineStage) => void;
  onDone: (line: string[], verdict: Verdict | null, help: Help) => void;
}) {
  const { fen, solution } = puzzle;
  const { isDesktop } = useBoardSize();
  const [draft] = useState(() => loadDraft(puzzle.id, fen));
  const [line, setLine] = useState<string[]>(draft?.line ?? []);
  const [status, setStatus] = useState<{ tone: "good" | "bad" | "quiet"; text: string } | null>(
    () => (draft?.line.length ? { tone: "quiet", text: "Your line is still here. Go on from there." } : null)
  );
  const [hint, setHint] = useState<(Hint & { level: 1 | 2 }) | null>(null);
  const [checking, setChecking] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [intro, setIntro] = useState(() => !introSeen());
  const usedHint = useRef(draft?.hint ?? false);
  const upSince = useRef(0); // the puzzle, or the last hint
  const asked = useRef<object | null>(null); // stands for the question the engine is working on
  const [eyes] = useState(() => remembering(look));
  useEffect(() => { upSince.current = performance.now(); return () => { asked.current = null; }; }, []);
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flash, line]);

  const you = fen.includes(" b ") ? "b" : "w";
  const [yours, theirs] = [sideName(you), sideName(you === "w" ? "b" : "w")];
  const bottom = you === "w" ? "white" : "black";
  const steps = useMemo(() => replay(fen, line), [fen, line]);
  const ended = useMemo(() => isOver(fen, line), [fen, line]);

  function change(next: string[], text: typeof status = null) {
    if (asked.current) return;
    setLine(next);
    setStatus(text);
    saveDraft({ id: puzzle.id, line: next, hint: usedHint.current });
  }
  function enter(entered: Entered) {
    if (asked.current) return;
    if ("problem" in entered) { setStatus({ tone: "bad", text: entered.problem }); return; }
    change([...line, entered.move]);
    setFlash(entered.move);
  }

  /** Waits for what may take the engine. Undefined when the player has left in the meantime: then the engine is free for the next puzzle. */
  async function wait<T>(work: (ask: LookUp) => Promise<T>): Promise<T | undefined> {
    const own = {};
    asked.current = own;
    const slow = setTimeout(() => {
      if (asked.current !== own) return; // another puzzle is up already
      setChecking(true);
      onStage("checking");
    }, NOTICEABLE_MS);
    const answer = await work(async (at, longer) => (asked.current === own ? eyes(at, longer) : null));
    clearTimeout(slow);
    if (asked.current !== own) return undefined;
    asked.current = null;
    setChecking(false);
    return answer;
  }
  function close(moves: string[], verdict: Verdict | null, help: Help) {
    rememberIntro(); // it has done its work
    onStage("playing");
    onDone(moves, verdict, help);
  }

  async function submit() {
    if (asked.current || line.length === 0) return;
    const verdict = await wait((ask) => judgeLine(fen, solution, line, ask));
    if (!verdict) return;
    if (verdict.is === "more") {
      onStage("thinking");
      setStatus({ tone: "good", text: "Right so far. It goes on." });
    } else if (verdict.is === "unsure") {
      onStage("thinking");
      const next = solution.slice(0, verdict.seen + 1);
      change(next, { tone: "quiet", text: `The chess engine isn't running, so ${nameAt(fen, line, verdict.seen)} can't be checked. In the puzzle it goes on with ${nameAt(fen, next, verdict.seen)}. Go on from there.` });
    } else {
      const right = verdict.is === "right";
      onResult(right && !usedHint.current, right ? { usedHint: usedHint.current } : { played: line.slice(0, verdict.seen + 1) });
      close(line, verdict, usedHint.current ? "hint" : null);
    }
  }

  const shownHint = hint && hintFits(hint, line) ? hint : null;
  const tooSoon = () => performance.now() - upSince.current < TOO_SOON_MS;
  async function takeHint() {
    if (asked.current || tooSoon()) return;
    let next: typeof hint = shownHint && { ...shownHint, level: 2 };
    if (!next) {
      const found = await wait((ask) => findHint(fen, solution, line, ask));
      if (found === undefined) return;
      onStage("thinking");
      if (found === null || found === "complete") { // nothing was given away
        setStatus({ tone: "quiet", text: found ? "There is nothing to add. Press “That's my line”." : "The chess engine isn't running, so there is no hint for this line." });
        return;
      }
      next = { ...found, level: 1 };
    }
    upSince.current = performance.now();
    usedHint.current = true;
    setHint(next);
    saveDraft({ id: puzzle.id, line, hint: true });
  }
  async function showAnswer() {
    if (asked.current || tooSoon()) return;
    onResult(false, { lookedUp: true }); // at once: nobody gets out of it by leaving now
    const verdict = line.length > 0 ? await wait((ask) => judgeLine(fen, solution, line, ask)) : null;
    if (verdict === undefined) return;
    close(line, verdict?.is === "unsure" ? null : verdict, "answer");
  }

  const arrows = useMemo(() => {
    if (flash) return [arrow(flash, "blue")];
    if (!shownHint) return undefined;
    if (shownHint.level === 2) return [arrow(shownHint.move, "yellow")];
    return shownHint.before.length % 2 === 0 ? [arrow(shownHint.move.slice(0, 2).repeat(2), "yellow")] : undefined;
  }, [flash, shownHint]);

  const last = line.at(-1);
  const their = line.length % 2 === 1; // the opponent's move is next
  const prompt = line.length === 0 ? `You are ${yours}. What do you play?`
    : ended ? "That ends the game. Press “That's my line”."
    : !their ? "And your next move?"
    : line.length === 1 ? `Now ${theirs}'s best reply.` : `${theirs}'s reply? Or is that your line?`;
  const tone = { good: GREEN, bad: AMBER, quiet: GRAY };
  const small: React.CSSProperties = { ...QUIET, flex: "1 1 auto", padding: "0.6rem 0.4rem", whiteSpace: "nowrap", textAlign: "center" };
  const off = (disabled: boolean): React.CSSProperties => ({ opacity: disabled ? 0.45 : 1, cursor: disabled ? "default" : "pointer" });

  return (
    <>
      {intro && (
        <div role="note" style={{ margin: "0 0.9rem 0.8rem", backgroundColor: "#0d1a2b", border: "1px solid #1e3a5c", borderRadius: "10px", padding: "0.75rem 0.9rem", color: "#cbd5e1", fontSize: "0.9rem", lineHeight: 1.5 }}>
          <strong style={{ color: BRIGHT }}>See the whole line before a piece moves.</strong> The pieces stay where they are. {isDesktop ? "Click" : "Tap"} the square a piece moves
          from, then the square it goes to: your move, {theirs}&apos;s best reply, your next move. When you see no more, press “That&apos;s my line”.{" "}
          <button style={{ ...LINK, fontWeight: 700 }} onClick={() => { rememberIntro(); setIntro(false); }}>Got it</button>
        </div>
      )}
      <Beside board={(width) => (
        <>
          <ChessBoard fen={fen} orientation={bottom} draggable={false} boardWidth={width} customArrows={arrows} />
          <TapSquares fen={fen} line={line} orientation={bottom} locked={checking} onEnter={enter} />
        </>
      )}>
        {() => (
          <div style={{ display: "flex", flexDirection: "column", gap: isDesktop ? "0.7rem" : "0.5rem" }}>
            {/* Room for two rows of moves and a message from the start, so that the buttons stay where they are. */}
            <div role="group" aria-label="Your line" style={{ backgroundColor: "#0d1621", border: "1px solid #2e3a5c", borderRadius: "10px", padding: "0.55rem 0.75rem", minHeight: isDesktop ? "8.4rem" : "5.9rem", boxSizing: "border-box" }}>
              <Moves fen={fen} steps={steps} color={(i) => (i % 2 === 0 ? BRIGHT : GRAY)} after={!ended && <span aria-hidden style={{ display: "inline-block", width: "2.2rem", height: "1.1rem", marginLeft: "0.25rem", verticalAlign: "-0.2rem", border: `1px dashed ${DIM}`, borderRadius: "4px" }} />} />
              {last?.[4] && <Promotion chosen={last[4]} onChoose={(piece) => change([...line.slice(0, -1), last.slice(0, 4) + piece])} />}
              <div role="status" style={{ fontSize: "0.88rem", lineHeight: 1.45, color: checking ? GRAY : status ? tone[status.tone] : GRAY, fontWeight: status && !checking ? 600 : 400 }}>
                {checking ? "Checking your line…" : status?.text ?? prompt}
              </div>
              {shownHint && <div style={{ color: AMBER, fontSize: "0.88rem", lineHeight: 1.45 }}>Hint: {hintText(fen, shownHint, shownHint.level)}</div>}
            </div>
            <TypeLine onType={(text) => { const entered = enterTyped(fen, line, text); enter(entered); return !("problem" in entered); }} />
            <button disabled={line.length === 0 || checking} onClick={() => void submit()} style={{ ...PRIMARY, padding: "0.7rem 1rem", ...off(line.length === 0 || checking) }}>That&apos;s my line</button>
            <div style={{ display: isDesktop ? "grid" : "flex", flexWrap: "wrap", gridTemplateColumns: "1fr 1fr", gap: "0.45rem" }}>
              <button disabled={line.length === 0 || checking} onClick={() => change(line.slice(0, -1))} style={{ ...small, ...off(line.length === 0 || checking) }}>Take back</button>
              <button disabled={line.length === 0 || checking} onClick={() => change([])} style={{ ...small, ...off(line.length === 0 || checking) }}>Start over</button>
              <button disabled={checking || shownHint?.level === 2} aria-label={shownHint?.level === 1 ? "The move" : "Hint"} onClick={() => void takeHint()} style={{ ...small, ...(shownHint && { color: AMBER, borderColor: "#b45309" }), ...off(checking || shownHint?.level === 2) }}>
                {/* As wide as the longer word all the time, or the row would shift and a second tap would hit "Answer". */}
                <span style={{ display: "grid" }}>
                  {["Hint", isDesktop ? "The move" : "Move"].map((word, i) => <span key={word} style={{ gridArea: "1 / 1", visibility: (shownHint?.level === 1) === (i === 1) ? "visible" : "hidden" }}>{word}</span>)}
                </span>
              </button>
              <button disabled={checking} aria-label="Show answer" onClick={() => void showAnswer()} style={{ ...small, ...off(checking) }}>{isDesktop ? "Show answer" : "Answer"}</button>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", gap: "0.6rem", color: DIM, fontSize: "0.8rem" }}>
              <span>{ratingLabel ?? `Rated ${puzzle.rating}`} · {yours} to move</span>
              {!intro && <button style={LINK} onClick={() => { setIntro(true); window.scrollTo({ top: 0, behavior: "smooth" }); }}>How it works</button>}
            </div>
          </div>
        )}
      </Beside>
    </>
  );
}

function Promotion({ chosen, onChoose }: { chosen: string; onChoose: (piece: string) => void }) {
  return (
    <div role="group" aria-label="The pawn becomes" style={{ display: "flex", flexWrap: "wrap", gap: "0.3rem", margin: "0.15rem 0 0.3rem" }}>
      {(["q", "r", "b", "n"] as const).map((piece) => (
        <button key={piece} aria-pressed={piece === chosen} onClick={() => onChoose(piece)} style={{ ...QUIET, padding: "0.25rem 0.55rem", fontSize: "0.8rem", ...(piece === chosen && { borderColor: "#4ade80", color: GREEN }) }}>
          {PIECE_NAME[piece][0].toUpperCase() + PIECE_NAME[piece].slice(1)}
        </button>
      ))}
    </div>
  );
}

/** For players without a mouse or a touch screen. Only shows up when the Tab key gets there. */
function TypeLine({ onType }: { onType: (text: string) => boolean }) {
  const [text, setText] = useState("");
  return (
    <form className="type-line" onSubmit={(e) => { e.preventDefault(); if (onType(text)) setText(""); }} style={{ fontSize: "0.88rem", color: "#cbd5e1" }}>
      <style>{`.type-line:not(:focus-within) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }`}</style>
      <label>
        Type the next move, like Nf3, and press Enter:{" "}
        <input
          value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false}
          style={{ width: "5.5rem", backgroundColor: "#0d1621", color: BRIGHT, border: "1px solid #3a4a6a", borderRadius: "6px", padding: "0.4rem 0.5rem", font: "inherit" }}
        />
      </label>
    </form>
  );
}

const FILES = "abcdefgh";

/**
 * The squares over the still board. Chessground only lets go of pieces it can
 * see, and in the player's head they stand somewhere else by now. Two taps make
 * a move, or a drag from one square to the other.
 */
function TapSquares({ fen, line, orientation, locked, onEnter }: {
  fen: string; line: string[]; orientation: "white" | "black"; locked: boolean; onEnter: (entered: Entered) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const press = useRef<{ from: string; before: string | null } | null>(null);
  const squares = useMemo(() => {
    const shown = reached(fen, []);
    return Array.from({ length: 64 }, (_, i) => {
      const [x, y] = [i % 8, Math.floor(i / 8)];
      const square = orientation === "white" ? `${FILES[x]}${8 - y}` : `${FILES[7 - x]}${y + 1}`;
      return { square, piece: shown.get(square as Parameters<typeof shown.get>[0]) !== undefined };
    });
  }, [fen, orientation]);

  const squareAt = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const [x, y] = [Math.floor(((e.clientX - box.left) / box.width) * 8), Math.floor(((e.clientY - box.top) / box.height) * 8)];
    return x >= 0 && x < 8 && y >= 0 && y < 8 ? squares[y * 8 + x].square : null;
  };
  const move = (from: string, to: string) => { setPicked(null); onEnter(enterMove(fen, line, from, to)); };

  function down(e: React.PointerEvent<HTMLDivElement>) {
    const square = squareAt(e);
    if (locked || e.button !== 0 || !e.isPrimary || !square) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ }
    press.current = { from: square, before: picked };
    if ((!picked || picksAnother(fen, line, picked, square)) && cantPick(fen, line, square) === null) setPicked(square);
  }
  /** Everything else happens here, because a press that turns into scrolling the page is no tap. */
  function up(e: React.PointerEvent<HTMLDivElement>) {
    const from = press.current?.from;
    const before = press.current?.before ?? null;
    const to = squareAt(e);
    press.current = null;
    setOver(null);
    if (!from || locked) return;
    if (!to) { setPicked(null); return; } // dragged off the board
    if (to !== from) { move(from, to); return; }
    if (before === to) { setPicked(null); return; } // tapped twice: put it back
    if (before && !picksAnother(fen, line, before, to)) { move(before, to); return; }
    const problem = cantPick(fen, line, to);
    if (problem) { setPicked(null); onEnter({ problem }); }
  }
  function cancel() {
    if (press.current) setPicked(press.current.before);
    press.current = null;
    setOver(null);
  }

  return (
    <div
      aria-hidden onPointerDown={down} onPointerUp={up} onPointerCancel={cancel} onContextMenu={(e) => e.preventDefault()}
      onPointerMove={(e) => { if (press.current) { const at = squareAt(e); setOver(at === press.current.from ? null : at); } }}
      style={{ position: "absolute", inset: 0, zIndex: 50, display: "grid", gridTemplate: "repeat(8, 1fr) / repeat(8, 1fr)", cursor: locked ? "default" : "pointer", userSelect: "none", WebkitUserSelect: "none", WebkitTapHighlightColor: "transparent" }}
    >
      {squares.map(({ square, piece }) => (
        <div key={square} data-square={square} style={{
          // A piece can be dragged with a finger. Anywhere else that scrolls the page.
          touchAction: piece ? "none" : "manipulation",
          ...(square === picked && { backgroundColor: "rgba(251, 191, 36, 0.35)", boxShadow: "inset 0 0 0 3px #fbbf24" }),
          ...(square === over && { boxShadow: "inset 0 0 0 3px #fbbf24" }),
        }} />
      ))}
    </div>
  );
}

// ── How far it was right ────────────────────────────────────────────────────

const PLY_MS = 750;
const START_MS = 450;
/** The last move stays a moment longer. */
const LAST_MS = 1100;

type Row = "yours" | "right" | "reply" | "better";

function Summary({ puzzle, line, verdict, help, onStage, onStudy, onTry, onNext }: {
  puzzle: Puzzle; line: string[];
  /** Null when the answer was looked up and there was no line to judge. */
  verdict: Verdict | null;
  help: Help;
  onStage: (stage: LineStage) => void; onStudy: () => void; onTry: () => void; onNext: () => void;
}) {
  const { fen, solution } = puzzle;
  const bottom = fen.includes(" b ") ? "black" : "white";
  const wrong = verdict?.is === "wrong" ? verdict : null;
  const right = verdict?.is === "right" ? verdict : null;
  const clean = right !== null && help === null;
  const ownMove = wrong !== null && wrong.seen % 2 === 0;

  const yours = useMemo(() => replay(fen, line), [fen, line]);
  const answer = useMemo(() => replay(fen, solution), [fen, solution]);
  const breaksAt = useMemo(() => (wrong ? reached(fen, line.slice(0, wrong.seen)).fen() : fen), [fen, line, wrong]);
  const better = useMemo(() => (wrong && !wrong.asPuzzle ? replay(breaksAt, wrong.better) : []), [breaksAt, wrong]);
  const why = useWhy(breaksAt, wrong && ownMove && !wrong.repeats ? line[wrong.seen] : undefined);
  const afterWrong = wrong ? yours[wrong.seen]?.fen ?? breaksAt : fen;
  /** What follows the wrong move: the opponent's answer to the player's, or how the player wins against a weak reply. */
  const reply = useMemo(() => replay(afterWrong, why ? why.reply : wrong?.replies ? worthShowing(wrong.replies.yours, true) : []), [why, wrong, afterWrong]);

  // First the board plays it: the line up to where it breaks, or the whole of it.
  const show = useMemo(() => (wrong ? yours.slice(0, wrong.seen + 1) : right ? yours : answer), [wrong, right, yours, answer]);
  const [playing, setPlaying] = useState(() => !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [count, setCount] = useState(0);
  const [view, setView] = useState<{ row: Row; steps: Step[]; count: number } | null>(null);
  useEffect(() => {
    if (!playing) return;
    const last = count >= show.length;
    const timer = setTimeout(() => (last ? setPlaying(false) : setCount(count + 1)), count === 0 ? START_MS : last ? LAST_MS : PLY_MS);
    return () => clearTimeout(timer);
  }, [playing, count, show.length]);
  const stage = useRef(onStage);
  useEffect(() => { stage.current = onStage; }, [onStage]);
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (playing) return;
    stage.current("summary");
    // The button that was pressed is gone. The keyboard goes on from here.
    if (document.activeElement === document.body) region.current?.focus({ preventScroll: true });
  }, [playing]);

  const atBreak = playing && wrong !== null && count === show.length;
  const step = playing ? show[count - 1] : view ? view.steps[view.count - 1] : wrong ? undefined : show.at(-1);
  const arrows = useMemo(() => {
    if (!wrong) return undefined;
    if (atBreak) return [arrow(line[wrong.seen], "red")];
    return playing || view ? undefined : [arrow(line[wrong.seen], "red"), ...(wrong.better[0] ? [arrow(wrong.better[0], "blue")] : [])];
  }, [wrong, atBreak, playing, view, line]);
  const position = step?.fen ?? (playing ? fen : breaksAt);

  const pick = useCallback((row: Row, steps: Step[]) => (n: number) => { setPlaying(false); setView({ row, steps, count: n }); }, []);
  const active = (row: Row) => (view?.row === row ? view.count : playing && row === (verdict && verdict.is !== "more" ? "yours" : "right") ? count : 0);
  const lesson = drillType(puzzle.theme);
  const total = solution.length;
  const headline = playing ? (verdict && verdict.is !== "more" ? "Here is your line" : "Here is the line")
    : wrong ? (wrong.seen === 0 ? "It breaks at the first move" : `You saw ${wrong.seen} of ${wrong.total} moves`)
    : right ? (right.asPuzzle && right.seen === total ? `You saw all ${total} moves` : "Your line works")
    : verdict ? `You had the first ${verdict.seen === 1 ? "move" : `${verdict.seen} moves`} right` : `The line has ${total} moves`;
  const name = wrong && nameAt(fen, line, wrong.seen);
  const best = wrong?.better[0] ? nameAt(breaksAt, wrong.better, 0) : null;
  const goesOn = (
    <div style={{ marginTop: "0.45rem" }}>
      <div style={NOTE}>How it goes on{!ownMove && ` after ${name}`}</div>
      {ownMove && why === null ? <div style={{ ...NOTE, fontSize: "0.9rem", lineHeight: 1.7 }}>Checking…</div>
        : <Moves fen={afterWrong} steps={reply} color={() => RED} active={active("reply")} onPick={pick("reply", reply)} />}
    </div>
  );
  const samePuzzle = right !== null && right.asPuzzle && right.seen === total;

  return (
    <Beside board={(width) => (
      <ChessBoard
        fen={position} orientation={bottom} draggable={false} boardWidth={width}
        lastMove={step ? [step.uci.slice(0, 2), step.uci.slice(2, 4)] : undefined} customArrows={arrows}
      />
    )}>
      {(isDesktop) => (
        <div ref={region} tabIndex={-1} role="region" aria-label="How far your line was right" style={{ outline: "none", display: "flex", flexDirection: "column", gap: "0.8rem" }}>
          <div>
            <div style={{ color: playing ? BRIGHT : right && help === null ? "#4ade80" : wrong ? RED : AMBER, fontWeight: 800, fontSize: "1.1rem", lineHeight: 1.3 }}>{headline}</div>
            {verdict && verdict.is !== "more" && (
              <Moves
                fen={fen} steps={yours} active={active("yours")} onPick={pick("yours", yours)}
                color={(i) => ((playing && i >= count) || !verdict ? DIM : i < verdict.seen ? GREEN : wrong && i === wrong.seen ? RED : DIM)}
              />
            )}
          </div>
          {!playing && right && right.seen < line.length && (
            <div style={PROSE}>Your line was complete with {nameAt(fen, line, right.seen - 1)}. What comes after it wasn&apos;t checked.</div>
          )}
          {playing ? (
            <button style={{ ...LINK, alignSelf: "flex-start", fontSize: "0.9rem" }} onClick={() => setPlaying(false)}>Skip to the summary</button>
          ) : (
            <>
              {wrong && ownMove && (
                // Room for the engine's part from the start, or what is below would move under the cursor.
                <div style={{ minHeight: why === false || wrong.repeats ? 0 : "7.6rem" }}>
                  <div style={{ color: BRIGHT, fontWeight: 700 }}>It breaks at {name}</div>
                  {wrong.repeats && <div style={PROSE}>That leads back to a position you already had. You are still winning there, but not with this move.</div>}
                  {why === false && !wrong.repeats && <div style={PROSE}>The chess engine isn&apos;t running, so only the puzzle&apos;s own moves count here.</div>}
                  {why && <div style={PROSE}>Win chance {why.before}% to {why.after}%.{why.what ? ` ${why.what}` : ""}</div>}
                  {!wrong.repeats && (why === null || reply.length > 0) && goesOn}
                </div>
              )}
              {wrong && !ownMove && best && (
                <div>
                  <div style={{ color: BRIGHT, fontWeight: 700 }}>You expected {name}. {best} is the better defense.</div>
                  {wrong.replies && <div style={PROSE}>{aboutReply(wrong.replies, name!, best)}</div>}
                  {reply.length > 0 && goesOn}
                  <div style={{ ...PROSE, marginTop: "0.45rem" }}>In a game you get the best reply, so look for it before you play your move.</div>
                </div>
              )}
              {better.length > 0 && (
                <div>
                  <div style={NOTE}>Better there</div>
                  <Moves fen={breaksAt} steps={better} color={() => BLUE} active={active("better")} onPick={pick("better", better)} />
                </div>
              )}
              {!samePuzzle && (
                <div>
                  <div style={NOTE}>{right || better.length > 0 ? "The puzzle's line" : "The right line"}</div>
                  <Moves fen={fen} steps={answer} color={() => BLUE} active={active("right")} onPick={pick("right", answer)} />
                </div>
              )}
              {lesson && (
                <div>
                  <div style={NOTE}>{lesson.name}</div>
                  <div style={PROSE}>{lesson.what}</div>
                </div>
              )}
              <div style={{ minHeight: "1.3rem", ...NOTE }}>
                {view ? <button onClick={() => setView(null)} style={LINK}>{wrong ? "Back to where it breaks" : "Back to the end of the line"}</button>
                  : <>{isDesktop ? "Click" : "Tap"} a move to see it on the board.</>}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
                <button style={QUIET} onClick={onStudy}>Study with engine</button>
                {!clean && <button style={QUIET} onClick={onTry}>Try it on the board</button>}
                {!isDesktop && <button style={{ ...PRIMARY, padding: "0.55rem 1.4rem", fontSize: "0.9rem" }} onClick={onNext}>Next</button>}
              </div>
            </>
          )}
        </div>
      )}
    </Beside>
  );
}
