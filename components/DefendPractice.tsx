"use client";

/** A round of Defend: what is going on, then the move, then what it was all about. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ChessBoard from "@/components/ChessBoard";
import { Fact } from "@/components/Drills";
import { useWhy } from "@/components/Explain";
import { inDays, times } from "@/components/MissedCard";
import { CARD, H1, PRIMARY, QUIET, TEXT } from "@/components/MomentPractice";
import StockfishAnalysis, { MoveRow, replay, type Step as Ply } from "@/components/StockfishAnalysis";
import { Stopwatch } from "@/components/Stopwatch";
import { TacticBoard, useBoardSize } from "@/components/TacticBoard";
import {
  DEFEND_ROUND, KIND_ANSWER,
  failure, headline, isPlayable, isRight, meaning, moveOnly, moveQuestion, newDefendRound, nextPosition, passTurn, realGame, rightMove, startRating, threatName, threatQuestion, wrongKind, wrongMove,
  type DefendRound, type Exercise, type Kind, type Pool, type Position,
} from "@/lib/defend";
import { loadDrills, recordDrill } from "@/lib/drill-log";
import { afterResult, afterSkip, drillStats } from "@/lib/drills";
import { MoveCheck } from "@/lib/moment-check";
import { after, inWords } from "@/lib/moments";
import { rememberStudied, rememberTried, triedMoves } from "@/lib/study-log";
import { daysUntil, MISSED_WAIT_DAYS } from "@/lib/woodpecker";

interface Result {
  clean: boolean;
  /** The first question was right, without help. */
  saw: boolean;
  ms: number;
}

const COUNTS_LATER = `It counts once you solve it ${inDays(MISSED_WAIT_DAYS)}.`;

function useMoveCheck(): MoveCheck | null {
  const [check, setCheck] = useState<MoveCheck | null>(null);
  useEffect(() => {
    const engine = new MoveCheck();
    engine.warm();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCheck(engine);
    return () => engine.dispose();
  }, []);
  return check;
}

function Screen({ onExit, back, children }: { onExit: () => void; back: string; children: React.ReactNode }) {
  return (
    <div style={{ maxWidth: "1100px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "0.9rem" }}>
      <button onClick={onExit} style={{ background: "none", border: "none", padding: 0, color: "#93c5fd", fontSize: "0.9rem", cursor: "pointer", alignSelf: "flex-start" }}>← {back}</button>
      {children}
    </div>
  );
}

// ── A round ─────────────────────────────────────────────────────────────────

export function DefendRoundScreen({ exercise, pool, busy, level, onlyMissed, onAgain, onStudy, onExit }: {
  exercise: Exercise; pool: Pool;
  /** The puzzles of the training sets. */
  busy: Set<string>;
  /** The player's puzzle level. */
  level: number;
  onlyMissed: boolean;
  onAgain: () => void; onStudy: () => void; onExit: () => void;
}) {
  const check = useMoveCheck();
  const [saveFailed, setSaveFailed] = useState(false);
  const [saw, setSaw] = useState(0);

  /** Finds the next position. One the board can't show would stop the round, so it is passed over. */
  const advance = useCallback((from: DefendRound): { round: DefendRound; position: Position | null } => {
    const drills = loadDrills();
    const rating = drillStats(drills).get(exercise.id)?.rating ?? startRating(level);
    let round = from;
    let position = nextPosition(round, pool, rating, busy, drills);
    while (position && !isPlayable(position)) {
      round = afterSkip(round, position.id);
      position = nextPosition(round, pool, rating, busy, drills);
    }
    return { round, position };
  }, [exercise.id, pool, busy, level]);

  const [{ round, position }, setPlace] = useState(() => advance(newDefendRound(exercise, drillStats(loadDrills()).get(exercise.id), level, pool, onlyMissed)));

  /** Saves the first result of a position. Says when it is back. */
  const record = useCallback((p: Position, { clean, saw: sawIt, ms }: Result): string => {
    const saved = recordDrill({ type: exercise.id, id: p.id, rating: p.rating, clean, ms, level: startRating(level) });
    setSaveFailed(!saved);
    if (sawIt) setSaw((n) => n + 1);
    const again = round.carry.includes(p.id);
    setPlace((now) => ({ ...now, round: afterResult(now.round, p.id, clean, ms) }));
    if (!saved) return "";
    return clean ? (again ? "You got it back." : "") : `Try it again ${inDays(MISSED_WAIT_DAYS)}.`;
  }, [exercise.id, level, round.carry]);

  const done = round.first.length;
  return (
    <Screen onExit={onExit} back="Defend">
      {saveFailed && (
        <div role="alert" style={{ backgroundColor: "#2a1215", border: "1px solid #ef4444", borderRadius: "10px", padding: "0.8rem 1rem", color: "#fecaca", fontSize: "0.92rem", lineHeight: 1.5 }}>
          Your result isn&apos;t being saved: this browser&apos;s storage is full or blocked. You can go on, but it won&apos;t count.
        </div>
      )}
      {position && check ? (
        <Playing
          key={position.id} p={position} exercise={exercise} check={check} title="Position" size={round.size} done={done}
          note={round.carry.includes(position.id) ? "You missed this one before" : "Take your time"}
          onResult={(result) => record(position, result)}
          onNext={() => { setPlace(advance(round)); window.scrollTo({ top: 0 }); }}
        />
      ) : position ? null : <Finished exercise={exercise} round={round} saw={saw} onAgain={onAgain} onStudy={onStudy} onExit={onExit} />}
    </Screen>
  );
}

function Finished({ exercise, round, saw, onAgain, onStudy, onExit }: {
  exercise: Exercise; round: DefendRound; saw: number; onAgain: () => void; onStudy: () => void; onExit: () => void;
}) {
  const [stats] = useState(() => drillStats(loadDrills()).get(exercise.id));
  const total = round.first.length;
  const clean = round.first.filter((f) => f.clean).length;
  const back = round.first.filter((f) => f.earlier && f.clean).length;
  const waiting = (stats?.missed ?? []).filter((m) => daysUntil(m.dueAt) > 0).length;
  const study = clean < total && waiting > 0;
  const now = stats?.rating ?? round.ratingBefore;
  const change = now - round.ratingBefore;
  return (
    <div style={{ ...CARD, backgroundColor: "#0d2218", borderColor: "#4ade80", padding: "1.4rem" }}>
      <h1 style={{ ...H1, color: "#4ade80" }}>Round done</h1>
      <p style={{ ...TEXT, color: "#cbd5e1" }}>
        {total === 0 ? "There was no position left for this round."
          : `${exercise.id === "defend" ? "You saw the threat" : "You saw what was going on"} in ${saw} of ${total}, and got everything right in ${clean}.`}
        {back > 0 && ` You got back ${back === 1 ? "one" : back} you had missed before.`}
      </p>
      {stats && (
        <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: "0.8rem", margin: "1rem 0 0" }}>
          <Fact label="Your rating here" value={String(now)} note={change === 0 ? "no change" : `${change > 0 ? "+" : "−"}${Math.abs(change)} this round`} />
          <Fact label="Positions so far" value={String(stats.tried)} />
        </dl>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem", marginTop: "1.2rem" }}>
        {study && <button style={PRIMARY} onClick={onStudy}>Study {waiting === 1 ? "the one" : `the ${waiting}`} you missed</button>}
        <button style={study ? { ...QUIET, padding: "0.8rem 1.2rem" } : PRIMARY} onClick={onAgain}>Another {DEFEND_ROUND}</button>
        <button style={{ ...QUIET, padding: "0.8rem 1.2rem" }} onClick={onExit}>Back to Defend</button>
      </div>
    </div>
  );
}

// ── Study ───────────────────────────────────────────────────────────────────

/** A position counts as studied once it has been on screen this long. */
const SETTLE_MS = 500;

/** The missed positions that still wait, one by one. Nothing is recorded. */
export function DefendStudyScreen({ exercise, items, onDone }: {
  exercise: Exercise;
  items: Array<{ position: Position; misses: number }>;
  onDone: (studied: number) => void;
}) {
  const check = useMoveCheck();
  const [at, setAt] = useState(0);
  const [studied, setStudied] = useState(() => new Set<string>());
  const [tried] = useState(triedMoves);
  const { position: p, misses } = items[at];
  useEffect(() => {
    const timer = setTimeout(() => { rememberStudied(p.id); setStudied((s) => new Set(s).add(p.id)); }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [p.id]);
  const before = tried.get(p.id)?.[0];
  return (
    <Screen onExit={() => onDone(studied.size)} back="Stop studying">
      {check && (
        <Playing
          key={p.id} p={p} exercise={exercise} check={check} title="Study ·" size={items.length} done={at}
          note={`Missed ${times(misses)}.${before && after(p.fen, before) ? ` You played ${moveOnly(p.fen, before)}.` : ""}`}
          onResult={({ clean }) => (clean ? COUNTS_LATER : "")}
          onNext={() => {
            if (at + 1 === items.length) { onDone(studied.size); return; }
            setAt(at + 1);
            window.scrollTo({ top: 0 });
          }}
        />
      )}
      <p style={{ color: "#94a3b8", fontSize: "0.86rem", lineHeight: 1.5, margin: 0 }}>
        Nothing here counts. Each position you study rests for {MISSED_WAIT_DAYS} days, and then you can try it for real.
      </p>
    </Screen>
  );
}

// ── One position ────────────────────────────────────────────────────────────

/** kind: say what is going on. name: play the threat. move: play your own move. answer: what it was about. */
type Step = "kind" | "name" | "move" | "answer";

/** How long a verdict stays before the next step comes up by itself. */
const PAUSE_MS = 900;
/** A click within this time was meant for the button that was here before. */
const TOO_SOON_MS = 700;
/** The same for Hint and Study. Longer, because those count as a miss. */
const HELP_AFTER_MS = 1200;

const arrow = (uci: string, brush: string) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), brush });

/** Whether the last press was on the keyboard. Kept here because every position is a new component. */
let byKey = false;
if (typeof document !== "undefined") {
  document.addEventListener("keydown", () => { byKey = true; }, true);
  document.addEventListener("pointerdown", () => { byKey = false; }, true);
}

/** The button that was pressed is often gone in the next step. Then the keyboard goes on from the question. */
function useKeyboardPlace(step: Step) {
  const question = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (byKey && document.activeElement === document.body) question.current?.focus({ preventScroll: true });
  }, [step]);
  return question;
}

/** A new copy of this is mounted for every position. */
function Playing({ p, exercise, check, title, size, done, note, onResult, onNext }: {
  p: Position; exercise: Exercise; check: MoveCheck; title: string; size: number;
  /** Positions finished so far. */
  done: number;
  note: string;
  /** Called once, with the first result. Returns what to tell the player about it. */
  onResult: (result: Result) => string;
  onNext: () => void;
}) {
  const [number] = useState(done + 1);
  const [step, setStep] = useState<Step>(exercise.id === "defend" ? "name" : "kind");
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [stoppedAt, setStoppedAt] = useState<number | null>(null);
  /** `failed`: a wrong move. What is said about it changes once the engine knows how it fails. */
  const [message, setMessage] = useState<{ tone: "good" | "bad" | "quiet"; text: string; failed?: { move: string; saw: boolean } } | null>(null);
  const [said, setSaid] = useState<Kind | null>(null);
  const [wrong, setWrong] = useState<{ fen: string; move: string } | null>(null);
  const [played, setPlayed] = useState<string>();
  const [leaving, setLeaving] = useState(false); // the next step comes up by itself in a moment
  const [studying, setStudying] = useState(false);
  const saw = useRef(false);
  const first = useRef<{ clean: boolean; text: string } | null>(null); // the first result counts, the rest is practice
  const checking = useRef<object | null>(null); // stands for the move the engine is looking at
  const other = useRef<string | null>(null); // the move on the board, when it is right but not the first on the list
  const unsure = useRef(false); // no engine to check it
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const quietSince = useRef(0); // when this step came up, or the button was last pressed
  const question = useKeyboardPlace(step);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    quietSince.current = performance.now();
    // On a phone the menu makes room, so that the answers below the board are on the screen too.
    if (window.innerWidth < 700) card.current?.scrollIntoView({ block: "start" });
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, []);

  const [you, them] = p.fen.includes(" b ") ? ["Black", "White"] : ["White", "Black"];
  const bottom = you === "White" ? "white" : "black";
  const ask = useMemo(() => (step === "name" ? threatQuestion(p) : moveQuestion(p)), [p, step]);
  const named = wrong !== null && wrong.fen !== p.fen; // a wrong answer to "What is your opponent threatening?"
  const why = useWhy(wrong?.fen ?? p.fen, step === "answer" ? wrong?.move : undefined, named ? 100 - p.passed! : p.chance ?? undefined, named ? undefined : p.threat[0]);

  const goTo = (next: Step) => {
    if (timer.current) clearTimeout(timer.current);
    checking.current = null; // a verdict still on its way has no board to go to
    other.current = null;
    unsure.current = false;
    quietSince.current = performance.now();
    setStep(next);
    setLeaving(false);
    setStoppedAt(next === "answer" ? (t) => t ?? Date.now() : null);
  };
  const goSoon = (next: Step) => {
    if (timer.current) clearTimeout(timer.current);
    setLeaving(true);
    timer.current = setTimeout(() => goTo(next), PAUSE_MS);
  };
  const score = (clean: boolean): string => {
    if (first.current) {
      const again = first.current.clean ? "" : first.current.text; // nothing either when it couldn't be saved
      return clean && again ? COUNTS_LATER : again;
    }
    const text = onResult({ clean, saw: saw.current, ms: Date.now() - startedAt });
    first.current = { clean, text };
    return text;
  };
  const tell = (tone: "good" | "bad", ...text: string[]) => setMessage({ tone, text: text.filter(Boolean).join(" ") });

  function pick(kind: Kind) {
    if (said) return;
    setSaid(kind);
    setStoppedAt(Date.now());
    if (kind === p.kind) {
      saw.current = true;
      tell("good", kind === "threat" ? "Right, there is a threat." : kind === "win" ? "Right, there is something to win." : "Right, nothing special.");
      goSoon("move");
    } else {
      tell("bad", wrongKind(p, kind), score(false));
      goSoon("answer");
    }
  }

  function handleResult(correct: boolean, opts?: { usedHint?: boolean; played?: string[]; mate?: string }) {
    const clean = correct && !opts?.usedHint;
    const solved = correct || !!opts?.usedHint;
    const failed = opts?.played?.[0];
    if (step === "name") {
      if (solved) {
        saw.current = clean && !first.current;
        if (clean) tell("good", opts?.mate ? "Right, that's checkmate too. Your move has to stop both." : other.current ? `Right, that's a threat too. The strongest is ${threatName(p)}.` : "Right, that's the threat.");
        else tell("bad", "That's the threat, with a hint.", score(false));
        goSoon("move");
      } else {
        if (failed) setWrong({ fen: ask.fen, move: failed });
        tell("bad", `${failed ? moveOnly(ask.fen, failed) : "That"} isn't it. The red arrow is the threat.`, score(false));
        goTo("move");
      }
      return;
    }
    setStoppedAt(Date.now());
    if (solved) {
      const move = other.current ?? opts?.mate ?? p.good[0];
      setPlayed(move);
      if (clean) tell("good", unsure.current ? "The engine isn't running, so your move couldn't be checked." : rightMove(p, move), score(true));
      else tell("bad", "Solved with a hint.", score(false));
      goSoon("answer");
    } else {
      if (failed) { setWrong({ fen: p.fen, move: failed }); rememberTried(p.id, [failed]); }
      const text = score(false);
      if (failed) setMessage({ tone: "bad", text, failed: { move: failed, saw: saw.current } });
      else tell("bad", "That's not it.", text);
      goTo("answer");
    }
  }

  async function checkMove(uci: string): Promise<boolean> {
    if (ask.right.includes(uci)) { other.current = uci; return true; }
    const own = {};
    checking.current = own;
    setMessage({ tone: "quiet", text: "Checking your move…" });
    const right = await isRight((...q) => check.judge(...q), p, ask, uci);
    if (checking.current !== own) return false;
    checking.current = null;
    unsure.current = right === null;
    if (right === false) return false;
    other.current = uci;
    return true;
  }

  function study() {
    if (checking.current || leaving) return;
    if (!first.current && step !== "answer") tell("bad", "Studied before solving.", score(false)); // the panel shows the answer
    setStudying(true);
  }

  function press() {
    // Counted from the last press, or tapping on and on would still jump past the answer.
    const now = performance.now();
    const early = now - quietSince.current < TOO_SOON_MS;
    quietSince.current = now;
    if (early || leaving) return;
    if (step === "answer") onNext();
    else if (!checking.current) {
      tell("bad", first.current ? "" : "You looked it up.", score(false));
      goTo("answer");
    }
  }

  const known = exercise.id === "defend"; // the player knows that there is a threat
  const text = step === "kind" ? "What's going on here?"
    : step === "name" ? "What is your opponent threatening?"
    : step === "answer" ? headline(p)
    : known ? `Now stop ${threatName(p)}`
    : p.kind === "threat" ? "Play a move that stops the threat." : p.kind === "win" ? "Play the move that wins something." : "Play any move that gives nothing away.";

  return (
    <>
      {/* On a phone the message gets the whole width and room for two lines, so that the board stays where it is. */}
      <style>{`
        .defend-head { display: grid; grid-template: "title tools" "said tools" / 1fr auto; column-gap: 0.4rem; align-items: center; }
        @media (max-width: 699px) { .defend-head { grid-template: "title tools" "said said" / 1fr auto; row-gap: 0.3rem; } .defend-said { min-height: 2.8em; } }
      `}</style>
      <div ref={card} style={{ ...CARD, padding: "0.8rem 0 1rem" }}>
        <div className="defend-head" style={{ padding: "0 0.9rem 0.6rem" }}>
          <div style={{ gridArea: "title", color: "#e2e8f0", fontWeight: 800, fontSize: "clamp(0.88rem, 3.8vw, 0.98rem)" }}>{title} {number} of {size}</div>
          <div aria-live="polite" className="defend-said" style={{
            gridArea: "said", fontSize: "0.86rem", fontWeight: message ? 600 : 400, lineHeight: 1.4, overflowWrap: "anywhere",
            color: message?.tone === "good" ? "#4ade80" : message?.tone === "bad" ? "#fca5a5" : "#94a3b8",
          }}>
            {message?.failed ? `${wrongMove(p, message.failed.move, message.failed.saw, failure(p, message.failed.move, why))} ${message.text}` : message?.text ?? note}
          </div>
          <div style={{ gridArea: "tools", minHeight: "2.7rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <Stopwatch key={startedAt} startedAt={startedAt} stoppedAt={stoppedAt} untimed />
            <button onClick={press} style={{ ...(step === "answer" ? { ...PRIMARY, padding: "0.55rem 1rem", fontSize: "0.9rem" } : { ...QUIET, padding: "0.55rem 0.75rem" }), whiteSpace: "nowrap", visibility: leaving ? "hidden" : "visible" }}>
              {step === "answer" ? "Next" : "Show answer"}
            </button>
          </div>
        </div>
        <p ref={question} tabIndex={-1} style={{ color: "#e2e8f0", fontSize: "clamp(0.92rem, 4.1vw, 1.05rem)", fontWeight: 700, lineHeight: 1.4, margin: 0, padding: "0.1rem 0.9rem 0.8rem", textAlign: "center" }}>
          {/* Also with the answer, so that the board stays where it is. */}
          <span style={{ display: "block", color: "#94a3b8", fontSize: "0.86rem", fontWeight: 600 }}>
            {step === "answer" ? "" : `Question ${step === "move" ? 2 : 1} of 2 · `}{step === "name" ? `Play ${them}'s move` : `You are ${you}`}
          </span>
          {text}
        </p>
        {step === "answer" ? (
          <Summary
            p={p} said={said} wrong={wrong} named={named} why={why} played={played} bottom={bottom} onNext={press} onStudy={study}
            onTry={() => { goTo("move"); setSaid(null); setWrong(null); setPlayed(undefined); setMessage(null); setStartedAt(Date.now()); }}
          />
        ) : step === "kind" ? (
          <PickKind p={p} said={said} bottom={bottom} onPick={pick} />
        ) : (
          <TacticBoard
            key={step}
            puzzleData={{ fen: ask.fen, solution: [ask.right[0]], rating: 0, theme: "" }}
            ratingLabel="From a real game"
            checkMove={checkMove}
            prompt=""
            orientation={bottom}
            arrows={known && step === "move" ? [arrow(p.threat[0], "red")] : undefined}
            nextLabel="Summary"
            onResult={handleResult}
            onAdvance={() => goTo("answer")}
            onRetry={() => {}}
            showAnalysis={studying}
            onAnalyzeClick={study}
            untimed
            quiet
            typing
            helpAfterMs={HELP_AFTER_MS}
            // The answers stay where they were, so that a second tap on one hits neither Hint nor Study.
            below={known ? undefined : <div style={{ width: "100%", padding: "0 0.9rem", boxSizing: "border-box" }}><KindButtons p={p} said={said ?? p.kind} isDesktop={false} /></div>}
          />
        )}
      </div>
      {studying && (
        <StockfishAnalysis
          key={step}
          fen={step === "name" ? ask.fen : p.fen}
          orientation={bottom}
          solution={step === "name" ? p.threat : p.best}
          tried={step !== "name" && wrong?.fen === p.fen ? [wrong.move] : undefined}
          answered={wrong?.move === p.mistake ? p.punish : undefined}
          onClose={() => setStudying(false)}
        />
      )}
      <div style={{ height: "8px", backgroundColor: "#0a0a14", borderRadius: "999px", overflow: "hidden" }} role="progressbar" aria-label="Round" aria-valuenow={done} aria-valuemin={0} aria-valuemax={size}>
        <div style={{ height: "100%", width: `${(done / Math.max(1, size)) * 100}%`, backgroundColor: "#4ade80", transition: "width 0.4s" }} />
      </div>
    </>
  );
}

/** The board beside a column, in the same place as on the board to play on. On wide screens the column gets some of the empty space next to it. */
function BesideBoard({ board, children }: { board: (width: number) => React.ReactNode; children: (isDesktop: boolean) => React.ReactNode }) {
  const { boardWidth, isDesktop } = useBoardSize();
  return (
    <div style={{ display: "flex", flexDirection: isDesktop ? "row-reverse" : "column", alignItems: isDesktop ? "flex-start" : "center", justifyContent: "center", gap: isDesktop ? "1rem" : "0.5rem" }}>
      <style>{`@media (max-width: 900px) { .defend-side { padding-left: 0.5rem !important; } } @media (min-width: 1240px) { .defend-side { width: 290px !important; margin-left: -70px; } } @media (min-width: 1700px) { .defend-side { width: 255px !important; margin-left: -35px; } }`}</style>
      {/* The file letters stick out on the right, which would widen the page on a phone. */}
      <div style={{ width: boardWidth, height: boardWidth, overflow: "hidden", flexShrink: 0 }}>{board(boardWidth)}</div>
      <div className={isDesktop ? "defend-side" : undefined} style={{ width: isDesktop ? "220px" : "100%", flexShrink: 0, padding: isDesktop ? 0 : "0 0.9rem", boxSizing: "border-box" }}>{children(isDesktop)}</div>
    </div>
  );
}

// ── Question 1 of "What's going on here?" ───────────────────────────────────

function PickKind({ p, said, bottom, onPick }: { p: Position; said: Kind | null; bottom: "white" | "black"; onPick: (kind: Kind) => void }) {
  return (
    <BesideBoard board={(width) => <ChessBoard fen={p.fen} orientation={bottom} draggable={false} boardWidth={width} />}>
      {(isDesktop) => <KindButtons p={p} said={said} isDesktop={isDesktop} onPick={onPick} />}
    </BesideBoard>
  );
}

function KindButtons({ p, said, isDesktop, onPick }: { p: Position; said: Kind | null; isDesktop: boolean; onPick?: (kind: Kind) => void }) {
  const look = (kind: Kind): React.CSSProperties =>
    said && kind === p.kind ? { borderColor: "#4ade80", backgroundColor: "#0d2218", color: "#86efac" }
    : said === kind ? { borderColor: "#ef4444", backgroundColor: "#2a1215", color: "#fca5a5" }
    : { borderColor: "#3a4a6a", backgroundColor: "#0d1621", color: "#e2e8f0", opacity: said ? 0.5 : 1 };
  return (
    <div role="group" aria-label="What's going on here?" style={{ display: "grid", gridTemplateColumns: isDesktop ? "1fr" : "1fr 1fr 1fr", gap: isDesktop ? "0.7rem" : "0.4rem" }}>
      {(Object.keys(KIND_ANSWER) as Kind[]).map((kind) => (
        <button key={kind} aria-disabled={said !== null} onClick={() => onPick?.(kind)} style={{
          border: "1px solid", borderRadius: "10px", minHeight: "3.6rem", padding: isDesktop ? "0.7rem 0.9rem" : "0.5rem 0.35rem",
          fontSize: isDesktop ? "0.98rem" : "0.88rem", fontWeight: 700, lineHeight: 1.3, textAlign: isDesktop ? "left" : "center", cursor: said ? "default" : "pointer", ...look(kind),
        }}>
          {KIND_ANSWER[kind]}
        </button>
      ))}
    </div>
  );
}

// ── What it was about ───────────────────────────────────────────────────────

const NOTE: React.CSSProperties = { color: "#94a3b8", fontSize: "0.82rem" };
const PROSE: React.CSSProperties = { color: "#cbd5e1", fontSize: "0.9rem", lineHeight: 1.5 };
const RED = "#fca5a5", BLUE = "#93c5fd", YELLOW = "#fbbf24", GRAY = "#cbd5e1";

/** Closer than this, two searches can disagree about which move is better. */
const TOO_CLOSE = 5;

function Summary({ p, said, wrong, named, why, played, bottom, onNext, onStudy, onTry }: {
  p: Position; said: Kind | null;
  /** The wrong move: the player's own, or the one named as the threat. */
  wrong: { fen: string; move: string } | null;
  named: boolean;
  /** How it fails. See useWhy(). */
  why: ReturnType<typeof useWhy>;
  /** The right move. */
  played?: string;
  bottom: "white" | "black";
  onNext: () => void; onStudy: () => void; onTry: () => void;
}) {
  const [shown, setShown] = useState<{ row: string; steps: Ply[]; count: number } | null>(null);
  const lines = useMemo(() => ({ threat: replay(passTurn(p.fen), p.threat), best: replay(p.fen, p.best), tried: p.tried.length > 0 ? replay(p.fen, [p.good[0], ...p.tried]) : [], game: p.mistake ? replay(p.fen, [p.mistake, ...p.punish]) : [] }), [p]);
  const reply = useMemo(() => {
    const at = wrong && after(wrong.fen, wrong.move);
    // For the mistake of the game the line of the puzzle counts, as in the sentence at the top.
    const moves = why !== null && wrong?.move === p.mistake && !(why && why.reply[0] === p.punish[0]) ? p.punish : why ? why.reply : [];
    return at ? { fen: at, steps: replay(at, moves) } : null;
  }, [wrong, why, p]);
  const does = useMemo(() => meaning(p), [p]);
  const others = p.good.slice(1).map((m) => moveOnly(p.fen, m));
  const now = shown ? shown.steps[shown.count - 1] : null;
  const arrows = useMemo(() => [
    ...(p.threat[0] ? [arrow(p.threat[0], "red")] : []),
    arrow(p.best[0], "blue"),
    ...(wrong ? [arrow(wrong.move, "yellow")] : []),
  ], [p, wrong]);
  const row = (name: string, fen: string, steps: Ply[], color: string) => (
    <MoveRow startFen={fen} steps={steps} accent={color} active={shown?.row === name ? shown.count : 0} onPick={(count) => setShown({ row: name, steps, count })} />
  );
  const cost = why && !named && why.before - why.after >= TOO_CLOSE;

  return (
    <BesideBoard board={(width) => (
      <ChessBoard
        fen={now?.fen ?? p.fen} orientation={bottom} draggable={false} boardWidth={width}
        lastMove={now ? [now.uci.slice(0, 2), now.uci.slice(2, 4)] : undefined} customArrows={now ? undefined : arrows}
      />
    )}>
      {(isDesktop) => (
        <div role="region" aria-label="What was going on" style={{ display: "flex", flexDirection: "column", gap: "0.8rem" }}>
          {said && said !== p.kind && <div style={{ color: YELLOW, fontWeight: 800, fontSize: "1.05rem" }}>You said “{KIND_ANSWER[said]}”</div>}
          {wrong && reply && (
            // Room for the engine's part from the start, or what is below would move under the cursor.
            <div style={{ minHeight: why === false ? 0 : "8.2rem" }}>
              <div style={{ color: YELLOW, fontWeight: 800, fontSize: "1.05rem" }}>You {named ? "said" : "played"} {inWords(wrong.fen, [wrong.move])}</div>
              {cost && <div style={{ color: "#e2e8f0", fontWeight: 700 }}>Win chance {why.before}% to {why.after}%</div>}
              {cost && why.what && <div style={PROSE}>{why.what}</div>}
              {why && named && <div style={PROSE}>After that your win chance is {100 - why.after}%. The real threat takes it down to {p.passed}%.</div>}
              {(why === null || reply.steps.length > 0) && (
                <div style={{ marginTop: "0.5rem" }}>
                  <div style={NOTE}>{named ? "How you would answer" : "How it goes on"}</div>
                  {why === null ? <div style={{ ...NOTE, fontSize: "0.9rem", lineHeight: 1.7 }}>Checking…</div> : row("reply", reply.fen, reply.steps, YELLOW)}
                </div>
              )}
            </div>
          )}
          {p.kind === "threat" && (
            <div>
              <div style={NOTE}>The threat</div>
              {row("threat", passTurn(p.fen), lines.threat, RED)}
              <div style={PROSE}>{does} If you ignore it, your win chance drops from {p.chance}% to {p.passed}%.</div>
            </div>
          )}
          {p.kind === "quiet" && <div style={PROSE}>Your opponent threatens nothing, and there is nothing to win. Many moves are fine here, as long as they give nothing away.</div>}
          <div>
            <div style={NOTE}>{p.kind === "threat" ? (p.good.length === 1 ? "The only good way to stop it" : "What stops it") : p.kind === "win" ? "The winning move" : "A good move"}</div>
            {row("best", p.fen, lines.best, BLUE)}
            {others.length > 0 && <div style={{ color: "#94a3b8", fontSize: "0.86rem" }}>Also good: {others.join(", ")}</div>}
            {p.kind === "win" && <div style={PROSE}>{does}</div>}
          </div>
          {lines.tried.length > 0 && (
            <div>
              <div style={NOTE}>If your opponent tries it anyway</div>
              {row("tried", p.fen, lines.tried, BLUE)}
            </div>
          )}
          {lines.game.length > 0 && (
            <div>
              <div style={PROSE}>{realGame(p, wrong?.move ?? played)}{p.kind === "quiet" ? " Nothing was wrong before that move. So look at what your own move allows before you play it." : ""}</div>
              {row("game", p.fen, lines.game, GRAY)}
            </div>
          )}
          <div style={{ minHeight: "1.4rem", ...NOTE }}>
            {shown ? <button onClick={() => setShown(null)} style={{ background: "none", border: "none", padding: 0, font: "inherit", color: BLUE, cursor: "pointer" }}>Back to the position</button>
              : `${isDesktop ? "Click" : "Tap"} a move to see it on the board.`}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
            <button style={QUIET} onClick={onStudy}>Study with engine</button>
            <button style={QUIET} onClick={onTry}>Try it on the board</button>
            {!isDesktop && <button style={{ ...PRIMARY, padding: "0.55rem 1.4rem", fontSize: "0.9rem" }} onClick={onNext}>Next</button>}
          </div>
        </div>
      )}
    </BesideBoard>
  );
}
