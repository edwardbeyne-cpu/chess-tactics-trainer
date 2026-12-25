"use client";

/** A session of moments from the player's games: solve, see what happened, go on. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ChessBoard from "@/components/ChessBoard";
import { inDays, times } from "@/components/MissedCard";
import StockfishAnalysis from "@/components/StockfishAnalysis";
import { Stopwatch } from "@/components/Stopwatch";
import { TacticBoard, useBoardSize } from "@/components/TacticBoard";
import { MoveCheck } from "@/lib/moment-check";
import {
  afterAttempt, daysUntil, newSession, nextInSession, standings, type Item, type Session,
} from "@/lib/moment-practice";
import { loadAttempts, recordAttempt } from "@/lib/moment-log";
import { gameUrl, type CheckedGame } from "@/lib/moment-store";
import { after, inWords, type Kind, type Moment } from "@/lib/moments";
import { MISSED_WAIT_DAYS } from "@/lib/woodpecker";

export const CARD: React.CSSProperties = {
  backgroundColor: "#13132b", border: "1px solid #2e3a5c", borderRadius: "12px", padding: "1rem 1.1rem",
};
export const PRIMARY: React.CSSProperties = {
  display: "inline-block", backgroundColor: "#4ade80", color: "#0f0f1a", border: "none", borderRadius: "10px",
  padding: "0.8rem 1.5rem", fontWeight: 800, fontSize: "1rem", textDecoration: "none", cursor: "pointer",
};
export const QUIET: React.CSSProperties = {
  display: "inline-block", backgroundColor: "transparent", color: "#cbd5e1", border: "1px solid #3a4a6a", borderRadius: "8px",
  padding: "0.55rem 0.95rem", fontSize: "0.88rem", fontWeight: 600, textDecoration: "none", cursor: "pointer",
};
export const H1: React.CSSProperties = { color: "#e2e8f0", fontSize: "1.45rem", fontWeight: 800, margin: "0 0 0.35rem", lineHeight: 1.25 };
export const TEXT: React.CSSProperties = { color: "#94a3b8", lineHeight: 1.55, margin: 0 };

// ── Words ───────────────────────────────────────────────────────────────────

export const KIND_NAME: Record<Kind, string> = {
  material: "Blundered material", theirs: "Missed their tactic", yours: "Missed your tactic", slip: "Positional slip",
};

/** What the classifier calls it → how a player would say it. */
const TACTIC: Record<string, string> = {
  "Fork": "a fork", "Pin": "a pin", "Skewer": "a skewer", "Discovered Attacks": "a discovered attack", "Discovered Checks": "a discovered check",
  "Checkmates": "checkmate", "Back Rank Mates": "a back-rank mate", "Smothered Mates": "a smothered mate",
  "Promotion": "a pawn that gets through", "Winning Captures": "something to take for free",
};
export const tacticName = (m: Moment) => (m.motif ? TACTIC[m.motif] ?? null : null);

function whatHappened(m: Moment): string {
  const tactic = tacticName(m);
  if (m.reply.length === 0) return "It ended the game in a draw.";
  if (m.kind === "material") return "It gave away material.";
  if (m.kind === "theirs") return tactic ? `It allowed ${tactic}.` : "It allowed a tactic.";
  if (m.kind === "yours") return tactic ? `You had ${tactic}.` : "You had a move that wins material.";
  return "No single tactic. The position just got much worse.";
}

export const CLASS_NAME: Record<string, string> = { rapid: "Rapid", blitz: "Blitz", bullet: "Bullet", daily: "Daily" };
export const className = (timeClass: string) => CLASS_NAME[timeClass] ?? "Other";

export function gameDate(game: CheckedGame): string {
  const d = new Date(game.playedAt);
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(thisYear ? {} : { year: "numeric" }) });
}

/** Just the move, without its number. */
export const moveName = (fen: string, uci: string) => inWords(fen, [uci]).replace(/^\d+\.+\s*/, "");

// ── Session ─────────────────────────────────────────────────────────────────

export function MomentPractice({ items, title, study = false, onAgain, onExit }: {
  items: Item[]; title: string;
  /** Missed ones that still wait: everything here is practice. */
  study?: boolean;
  /** Starts another session, if there is more to practice. */
  onAgain: (() => void) | null;
  onExit: () => void;
}) {
  // The list stays as it was at the start, also while more games are being checked.
  const [byId] = useState(() => new Map(items.map((i) => [i.id, i])));
  const [session, setSession] = useState<Session>(() => newSession(items.map((i) => i.id)));
  const [current, setCurrent] = useState<string | null>(() => nextInSession(session));
  const [served, setServed] = useState(0); // a new board every time, also when the same moment returns
  const [saveFailed, setSaveFailed] = useState(false);
  const [check, setCheck] = useState<MoveCheck | null>(null);

  useEffect(() => {
    const engine = new MoveCheck();
    engine.warm();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCheck(engine);
    return () => engine.dispose();
  }, []);

  const serve = useCallback((s: Session) => {
    setSession(s);
    setCurrent(nextInSession(s));
    setServed((n) => n + 1);
    window.scrollTo({ top: 0 });
  }, []);

  /** Saves the first result of a moment. Says when it is back. */
  const record = useCallback((id: string, clean: boolean, ms: number): string => {
    const before = standings(loadAttempts()).get(id);
    const saved = recordAttempt(id, clean, ms);
    setSaveFailed(!saved);
    setSession(afterAttempt(session, id, clean));
    const now = saved ? standings(loadAttempts()).get(id) : undefined;
    if (!now) return "";
    if (now.dueAt === null) return "Mastered.";
    const back = inDays(daysUntil(now.dueAt));
    if (now.missed) return clean ? `It counts once you solve it ${back}.` : `Try it ${before?.missed && before.misses === now.misses ? "for real" : "again"} ${back}.`;
    return before?.missed ? `You got it back, after missing it ${times(now.misses)}. Next review ${back}.` : `Back ${back}.`;
  }, [session]);

  const item = current === null ? null : byId.get(current) ?? null;
  return (
    <div style={{ maxWidth: "1100px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "0.9rem" }}>
      <button onClick={onExit} style={{ background: "none", border: "none", padding: 0, color: "#93c5fd", fontSize: "0.9rem", cursor: "pointer", alignSelf: "flex-start" }}>
        ← My games
      </button>
      {saveFailed && (
        <div role="alert" style={{ backgroundColor: "#2a1215", border: "1px solid #ef4444", borderRadius: "10px", padding: "0.8rem 1rem", color: "#fecaca", fontSize: "0.92rem", lineHeight: 1.5 }}>
          Your result isn&apos;t being saved: this browser&apos;s storage is full or blocked. You can go on, but it won&apos;t count.
        </div>
      )}
      {item && check ? (
        <Playing
          key={served} item={item} session={session} title={title} inStudy={study} check={check} onResult={record}
          onNext={() => serve(session)}
        />
      ) : item ? null : <Finished session={session} study={study} onAgain={onAgain} onExit={onExit} />}
    </div>
  );
}

function Finished({ session, study, onAgain, onExit }: { session: Session; study: boolean; onAgain: (() => void) | null; onExit: () => void }) {
  const clean = session.first.filter((f) => f.clean).length;
  const total = session.first.length;
  return (
    <div style={{ ...CARD, backgroundColor: "#0d2218", borderColor: "#4ade80", padding: "1.4rem" }}>
      <h1 style={{ ...H1, color: "#4ade80" }}>{study ? "Done studying" : "Session done"}</h1>
      <p style={{ ...TEXT, color: "#cbd5e1", marginBottom: "1.1rem" }}>
        {study ? `Leave ${total === 1 ? "it" : "them"} alone for ${MISSED_WAIT_DAYS} days, and then try ${total === 1 ? "it" : "them"} for real.`
          : `${clean} of ${total} right on the first try.${clean < total ? ` The ${total - clean === 1 ? "one" : total - clean} you missed ${total - clean === 1 ? "is" : "are"} on your Missed list, to study and to try again ${inDays(MISSED_WAIT_DAYS)}.` : ""}`}
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem" }}>
        {onAgain && <button style={PRIMARY} onClick={onAgain}>Practice more</button>}
        <button style={onAgain ? { ...QUIET, padding: "0.8rem 1.2rem" } : PRIMARY} onClick={onExit}>Back to my games</button>
      </div>
    </div>
  );
}

// ── One moment ──────────────────────────────────────────────────────────────

/** punish: find the opponent's reply. move: find the better move. answer: what happened. */
type Step = "punish" | "move" | "answer";

/** A new copy of this is mounted for every moment served. */
function Playing({ item, session, title, inStudy, check, onResult, onNext }: {
  item: Item; session: Session; title: string; inStudy: boolean; check: MoveCheck;
  onResult: (id: string, clean: boolean, ms: number) => string; onNext: () => void;
}) {
  const m = item.moment;
  const [number] = useState(() => session.first.length + 1);
  // Opened from its game before the wait is over. In study mode that is the point.
  const [waitsFor] = useState(() => { const s = standings(loadAttempts()).get(item.id); return s?.missed && !inStudy ? daysUntil(s.dueAt!) : 0; });
  const [afterMove] = useState(() => after(m.fen, m.played));
  const [step, setStep] = useState<Step>(m.punish && afterMove ? "punish" : "move");
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [stoppedAt, setStoppedAt] = useState<number | null>(null);
  const [message, setMessage] = useState<{ tone: "good" | "bad" | "quiet"; text: string } | null>(null);
  const [missed, setMissed] = useState(false);
  const [solved, setSolved] = useState(false); // the question on the board now
  const quietSince = useRef(0); // when that question came up, or the button was last pressed
  useEffect(() => { quietSince.current = performance.now(); }, []);
  const [leaving, setLeaving] = useState(false); // the answer comes up by itself in a moment
  const [studying, setStudying] = useState(false);
  const [tried, setTried] = useState<string[] | undefined>();
  const scored = useRef(false); // the first result counts, the rest is practice
  const checking = useRef<object | null>(null); // stands for the move the engine is looking at
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const goTo = (next: Step) => {
    if (timer.current) clearTimeout(timer.current);
    checking.current = null; // a verdict still on its way has no board to go to
    setStep(next);
    quietSince.current = performance.now();
    if (next === "move") setTried(undefined); // the answer can still be compared with the move just tried
    setSolved(false);
    setLeaving(false);
    if (next === "move") { setMessage(null); setStoppedAt(null); return; }
    setMessage((m) => (m?.tone === "quiet" ? null : m));
    setStoppedAt((t) => t ?? Date.now());
  };
  const answerSoon = () => {
    if (timer.current) clearTimeout(timer.current);
    setLeaving(true);
    timer.current = setTimeout(() => goTo("answer"), 900);
  };
  /** The first result of the moment. Later ones are practice. */
  const score = (clean: boolean): string => {
    if (scored.current) return "";
    scored.current = true;
    setMissed(!clean);
    return onResult(item.id, clean, Date.now() - startedAt);
  };

  function handleResult(correct: boolean, opts?: { usedHint?: boolean; played?: string[] }) {
    const usedHint = !!opts?.usedHint;
    const clean = correct && !usedHint;
    if (opts?.played) setTried(opts.played);
    setSolved(correct || usedHint);
    if (!correct && !usedHint) {
      setStoppedAt(Date.now());
      const back = score(false);
      const move = opts?.played?.[0];
      const same = step === "move" && move?.slice(0, 4) === m.played.slice(0, 4);
      const name = move && moveName(step === "punish" ? afterMove! : m.fen, move);
      setMessage({ tone: "bad", text: `${same ? "That's what you played in the game." : name ? `${name} isn't it.` : "That's not it."} ${back}`.trim() });
      if (step === "move") goTo("answer");
    } else if (step === "punish") {
      const back = clean ? "" : score(false);
      setMessage({ tone: clean ? "good" : "bad", text: clean ? "Right, that's the problem with it." : `That's the reply, with a hint. ${back}` });
      // The second question waits for the player: a board that changes by itself looks like the next moment.
    } else {
      setStoppedAt(Date.now());
      const first = !scored.current;
      const back = score(clean);
      setMessage(clean
        ? { tone: "good", text: first ? `Right. ${back}`.trim() : missed ? `That's it. It counts once you solve it ${inDays(MISSED_WAIT_DAYS)}.` : "That's it." }
        : { tone: "bad", text: `That's the move, with a hint. ${back}`.trim() });
      answerSoon();
    }
  }

  async function checkMove(uci: string): Promise<boolean> {
    if (step === "move" && uci === m.played) return false;
    const own = {};
    checking.current = own;
    setMessage({ tone: "quiet", text: "Checking your move…" });
    const good = step === "punish"
      ? await check.isGood(afterMove!, uci, m.punish![0], 100 - m.after)
      : await check.isGood(m.fen, uci, m.good[0], m.before);
    if (checking.current === own) checking.current = null;
    return good;
  }

  function study() {
    if (checking.current) return;
    if (!scored.current && !solved) setMessage({ tone: "bad", text: `Studied before solving. ${score(false)}` }); // the panel shows the answer
    if (timer.current) clearTimeout(timer.current);
    setLeaving(false);
    setStudying(true);
  }

  const color = item.game.color === "w" ? "White" : "Black";
  const playedName = moveName(m.fen, m.played);
  const question = step === "punish" ? `You played ${playedName} here. How does your opponent punish it?`
    : step === "move" ? (m.punish ? `Your move. What was better than ${playedName}?` : "Your move. You played something else here, and the game swung.")
    : KIND_NAME[m.kind];
  const board = step === "punish" ? { fen: afterMove!, solution: [m.punish![0]] } : { fen: m.fen, solution: [m.good[0]] };
  // The stored reply answers the move of the game, not another one tried here.
  const asInGame = step !== "punish" && (!tried || tried[0].slice(0, 4) === m.played.slice(0, 4));
  const over = missed || solved;
  const button = step === "answer" ? "Next" : !over ? "Show answer" : step === "punish" ? "Question 2" : "Summary";
  function press() {
    // A click meant for the button that was here before, so that nobody misses the answer.
    // Counted from the last press, or tapping on and on would still jump past it.
    const now = performance.now();
    const early = now - quietSince.current < 700;
    quietSince.current = now;
    if (early) return;
    if (step === "answer") onNext();
    else if (over) goTo(step === "punish" ? "move" : "answer");
    else if (!checking.current) {
      const back = score(false);
      goTo("answer");
      setMessage({ tone: "bad", text: `You looked it up. ${back}`.trim() });
    }
  }

  return (
    <>
      <div style={{ ...CARD, padding: "0.8rem 0 1rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.6rem", padding: "0 0.9rem 0.6rem" }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ color: "#e2e8f0", fontWeight: 800, fontSize: "0.98rem", overflowWrap: "anywhere" }}>
              {title} · {number} of {session.size}
            </div>
            <div aria-live="polite" style={{
              fontSize: "0.86rem", fontWeight: message ? 600 : 400, lineHeight: 1.4, overflowWrap: "anywhere",
              color: message?.tone === "good" ? "#4ade80" : message?.tone === "bad" ? "#fca5a5" : "#94a3b8",
            }}>
              {message?.text ?? (waitsFor > 0 ? `Ready ${inDays(waitsFor)}. Trying it now starts the ${MISSED_WAIT_DAYS} days over.` : `Against ${item.game.opponent}, ${className(item.game.timeClass).toLowerCase()}, ${gameDate(item.game)}`)}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.7rem", flexShrink: 0 }}>
            <Stopwatch key={startedAt} startedAt={startedAt} stoppedAt={stoppedAt} untimed />
            <button onClick={press} style={{ ...(step === "answer" || over ? { ...PRIMARY, padding: "0.55rem 1rem", fontSize: "0.9rem" } : QUIET), visibility: leaving ? "hidden" : "visible" }}>{button}</button>
          </div>
        </div>
        <p style={{ color: "#e2e8f0", fontSize: "1.05rem", fontWeight: 700, lineHeight: 1.4, margin: 0, padding: "0.1rem 0.9rem 0.8rem", textAlign: "center" }}>
          {m.punish && step !== "answer" && <span style={{ display: "block", color: "#94a3b8", fontSize: "0.86rem", fontWeight: 600 }}>Question {step === "punish" ? 1 : 2} of 2</span>}
          {question}
        </p>
        {step === "answer" ? (
          <Answer item={item} color={color} onStudy={study} onTry={() => { goTo("move"); setStartedAt(Date.now()); }} />
        ) : (
          <TacticBoard
            key={step}
            puzzleData={{ ...board, rating: 0, theme: m.kind }}
            ratingLabel="From your game"
            accept={(step === "punish" ? m.punish! : m.good).slice(1)}
            checkMove={checkMove}
            prompt=""
            arrivedBy={step === "punish" ? m.played : undefined}
            nextLabel={step === "punish" ? "Question 2" : "Summary"}
            onResult={handleResult}
            onAdvance={() => goTo(step === "punish" ? "move" : "answer")}
            onRetry={() => { setStartedAt(Date.now()); setStoppedAt(null); setMessage(null); }}
            showAnalysis={studying}
            onAnalyzeClick={study}
            untimed
            quiet
          />
        )}
      </div>
      {studying && (
        <StockfishAnalysis
          key={step}
          fen={step === "punish" ? afterMove! : m.fen}
          orientation={board.fen.includes(" b ") ? "black" : "white"}
          solution={step === "punish" ? m.reply : m.best}
          tried={tried ?? (step === "punish" ? undefined : [m.played])}
          answered={asInGame ? m.reply : undefined}
          onClose={() => setStudying(false)}
        />
      )}
      <div style={{ height: "8px", backgroundColor: "#0a0a14", borderRadius: "999px", overflow: "hidden" }} role="progressbar" aria-label="Session" aria-valuenow={session.first.length} aria-valuemin={0} aria-valuemax={session.size}>
        <div style={{ height: "100%", width: `${(session.first.length / Math.max(1, session.size)) * 100}%`, backgroundColor: "#4ade80", transition: "width 0.4s" }} />
      </div>
    </>
  );
}

// ── What happened ───────────────────────────────────────────────────────────

const MOVES: React.CSSProperties = { fontWeight: 600, lineHeight: 1.6 };

function Answer({ item, color, onStudy, onTry }: { item: Item; color: string; onStudy: () => void; onTry: () => void }) {
  const { boardWidth, isDesktop } = useBoardSize();
  const m = item.moment;
  const lines = useMemo(() => {
    const next = after(m.fen, m.played);
    return {
      better: inWords(m.fen, m.best),
      reply: next ? inWords(next, m.reply) : "",
      others: m.good.filter((g) => g !== m.best[0]).slice(0, 3).map((g) => moveName(m.fen, g)),
      played: inWords(m.fen, [m.played]),
      arrows: [
        { from: m.played.slice(0, 2), to: m.played.slice(2, 4), brush: "red" },
        { from: m.best[0].slice(0, 2), to: m.best[0].slice(2, 4), brush: "blue" },
      ],
    };
  }, [m]);
  return (
    <div style={{ display: "flex", flexDirection: isDesktop ? "row-reverse" : "column", alignItems: isDesktop ? "flex-start" : "center", justifyContent: "center", gap: "1rem" }}>
      {/* The file letters stick out on the right, which would widen the page on a phone. */}
      <div style={{ width: boardWidth, height: boardWidth, overflow: "hidden", flexShrink: 0 }}>
        <ChessBoard fen={m.fen} orientation={color === "White" ? "white" : "black"} draggable={false} boardWidth={boardWidth} customArrows={lines.arrows} />
      </div>
      <div style={{ width: isDesktop ? "220px" : "100%", padding: isDesktop ? 0 : "0 0.9rem", display: "flex", flexDirection: "column", gap: "0.8rem", boxSizing: "border-box" }}>
        <div>
          <div style={{ color: "#fca5a5", fontWeight: 800, fontSize: "1.05rem" }}>You played {lines.played}</div>
          <div style={{ color: "#e2e8f0", fontWeight: 700 }}>Win chance {m.before}% to {m.after}%</div>
          <div style={{ color: "#94a3b8", fontSize: "0.9rem", lineHeight: 1.5, marginTop: "0.2rem" }}>
            {whatHappened(m)}{m.clock !== undefined ? ` You were in time trouble, with ${m.clock} seconds left.` : ""}
          </div>
        </div>
        {lines.reply && (
          <div>
            <div style={{ color: "#94a3b8", fontSize: "0.82rem" }}>How it goes on</div>
            <div style={{ ...MOVES, color: "#fca5a5" }}>{lines.reply}</div>
          </div>
        )}
        <div>
          <div style={{ color: "#94a3b8", fontSize: "0.82rem" }}>Better</div>
          <div style={{ ...MOVES, color: "#93c5fd" }}>{lines.better}</div>
          {lines.others.length > 0 && <div style={{ color: "#94a3b8", fontSize: "0.86rem" }}>Also good: {lines.others.join(", ")}</div>}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem 1rem" }}>
          <button style={QUIET} onClick={onStudy}>Study with engine</button>
          <button style={QUIET} onClick={onTry}>Try it on the board</button>
          {item.game.id.includes("/") && (
            <a href={gameUrl(item.game)} target="_blank" rel="noreferrer" style={{ color: "#93c5fd", fontSize: "0.9rem" }}>Open the game</a>
          )}
        </div>
      </div>
    </div>
  );
}

