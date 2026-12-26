"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { TacticBoard } from "@/components/TacticBoard";
import Explain from "@/components/Explain";
import LinePractice, { type LineStage } from "@/components/LinePractice";
import MissedCard, { inDays, MissedResult, times } from "@/components/MissedCard";
import { loadPuzzleSettings, savePuzzleSettings } from "@/components/PuzzleSettingsModal";
import StockfishAnalysis from "@/components/StockfishAnalysis";
import StudyMissed, { type StudyItem } from "@/components/StudyMissed";
import { seconds, Stopwatch } from "@/components/Stopwatch";
import { downloadFile, getDailyTargetSettings, recordActivityToday, updateTacticsRating } from "@/lib/storage";
import { buildFullBackup } from "@/lib/backup";
import { loadDrills } from "@/lib/drill-log";
import { drillType } from "@/lib/drills";
import { getAnalysisState, loadAnalysis, startAnalysis, subscribeAnalysis, type AnalysisState } from "@/lib/analysis-runner";
import { loadDraft, saveDraft } from "@/lib/line";
import { MoveCheck } from "@/lib/moment-check";
import { getUsername } from "@/lib/profile";
import { canRun, runRecords } from "@/lib/speedrun";
import { isLinked, isUpToDate, sync, useSyncStatus } from "@/lib/sync/client";
import { hasSafetyCopies } from "@/lib/sync/local";
import { putBack } from "@/lib/sync/merge";
import { rememberStudied, rememberTried, studyOrder, triedMoves } from "@/lib/study-log";
import {
  BLOCK_SIZE, MISSED_WAIT_DAYS, REVIEW_DAYS,
  activeSet, addOwnGamePuzzles, blockCount, blockOf, blockPuzzles, daysUntil, defaultSet, deleteSet, difficultyAdvice, dueReviews, ensureActiveSets,
  generateSet, gentlerOffer, gotBackCount, importOwnPuzzles, inMissed, isDue, isLearned, keepDifficulty, levelOffer, loadStore, markStudied, matchLevel, missCount, missedPuzzles,
  nextMissed, nextNew, nextUp, puzzleStatus, recordAttempt,
  savingWorks, setMasteryRule, setName, setRule, setsOfKind, shiftDifficulty, skipPuzzle, solvedToday, summarize, timeLimitRestartsReviews,
  unlockedBlocks, untriedLeft,
  type AttemptOutcome, type MasteryRule, type NextUp, type PuzzleRef, type PuzzleStatus, type SetKind, type WoodpeckerPuzzle,
  type WoodpeckerSet, type WoodpeckerStore,
} from "@/lib/woodpecker";

// ── Look ────────────────────────────────────────────────────────────────────

const STATUS: Record<PuzzleStatus, { bg: string; fg: string; label: string }> = {
  new: { bg: "#1e293b", fg: "#94a3b8", label: "Not tried" },
  missed: { bg: "#7f1d1d", fg: "#fecaca", label: "Missed or used a hint" },
  slow: { bg: "#78350f", fg: "#fde68a", label: "Solved, over 30s" },
  fast: { bg: "#1e3a8a", fg: "#bfdbfe", label: "Solved, under 30s" },
  mastered: { bg: "#166534", fg: "#bbf7d0", label: "Mastered" },
};

const CARD: React.CSSProperties = {
  backgroundColor: "#13132b", border: "1px solid #2e3a5c", borderRadius: "12px", padding: "1rem 1.1rem",
};
const PRIMARY: React.CSSProperties = {
  backgroundColor: "#4ade80", color: "#0f0f1a", border: "none", borderRadius: "10px",
  padding: "0.9rem 1.75rem", fontWeight: 800, fontSize: "1rem", cursor: "pointer",
};
const QUIET: React.CSSProperties = {
  backgroundColor: "transparent", color: "#cbd5e1", border: "1px solid #3a4a6a", borderRadius: "8px",
  padding: "0.5rem 0.9rem", fontSize: "0.85rem", fontWeight: 600, cursor: "pointer",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "42.1s", or "2 min 35 s": a calculation puzzle can take a while. */
const took = (ms: number) => (ms < 60_000 ? seconds(ms) : `${Math.floor(ms / 60_000)} min ${Math.floor((ms % 60_000) / 1000)} s`);
const themeLabel = (t: string) => t.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()).trim();

// ── Pieces ──────────────────────────────────────────────────────────────────

function Bar({ value, max, color = "#4ade80" }: { value: number; max: number; color?: string }) {
  return (
    <div style={{ height: "8px", backgroundColor: "#0a0a14", borderRadius: "999px", overflow: "hidden" }}>
      <div style={{ height: "100%", width: `${max ? (value / max) * 100 : 0}%`, backgroundColor: color, transition: "width 0.4s" }} />
    </div>
  );
}

/** Shown on a fresh browser while the games are checked and Set 1 is built. */
function Preparing({ state, building, onSkip }: { state: AnalysisState; building: boolean; onSkip: () => void }) {
  const checking = state.phase === "checking" && state.total > 0;
  return (
    <div style={{ maxWidth: "440px", margin: "clamp(2rem, 14vh, 8rem) auto 0" }}>
      <h1 style={{ color: "#e2e8f0", fontSize: "1.4rem", fontWeight: 800, margin: "0 0 0.5rem" }}>
        {building ? "Picking your 200 puzzles" : "Checking your last 50 games"}
      </h1>
      <p style={{ color: "#94a3b8", lineHeight: 1.55, margin: "0 0 1.1rem" }}>
        {building
          ? "Almost ready."
          : "Stockfish is looking at every move for tactics you missed. The ones it finds go into your set."}
      </p>
      {!building && (
        <>
          <Bar value={checking ? state.done : 0} max={checking ? state.total : 1} />
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "0.7rem", color: "#94a3b8", fontSize: "0.88rem" }}>
            <span>
              {checking ? `${state.done.toLocaleString()} of ${state.total.toLocaleString()} moves`
                : state.phase === "elsewhere" ? "Running in another tab" : "Getting your games"}
            </span>
            <button onClick={onSkip} style={{ ...QUIET, padding: "0.4rem 0.7rem" }}>Start without my games</button>
          </div>
        </>
      )}
    </div>
  );
}

function BlockTabs({ set, shown, onShow }: { set: WoodpeckerSet; shown: number; onShow: (b: number) => void }) {
  const open = unlockedBlocks(set);
  return (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.min(4, blockCount(set))}, 1fr)`, gap: "0.4rem" }}>
      {Array.from({ length: blockCount(set) }, (_, b) => {
        const s = summarize(set, blockPuzzles(set, b));
        const locked = b >= open;
        const active = b === shown;
        return (
          <button
            key={b}
            onClick={() => onShow(b)}
            disabled={locked}
            title={locked ? `Opens once you have tried all of block ${b}` : undefined}
            style={{
              padding: "0.55rem 0.3rem", borderRadius: "10px", cursor: locked ? "default" : "pointer",
              backgroundColor: active ? "#0d2218" : "#0d1621",
              border: `1px solid ${active ? "#4ade80" : "#2e3a5c"}`, opacity: locked ? 0.55 : 1,
            }}
          >
            <div style={{ color: "#e2e8f0", fontWeight: 700, fontSize: "0.85rem" }}>Block {b + 1}</div>
            <div style={{ color: s.mastered === s.total ? "#4ade80" : "#94a3b8", fontSize: "0.78rem", fontVariantNumeric: "tabular-nums" }}>
              {locked ? "Locked" : `${s.mastered}/${s.total}`}
            </div>
          </button>
        );
      })}
    </div>
  );
}

function BlockGrid({ set, block, currentIndex, onPick }: {
  set: WoodpeckerSet; block: number; currentIndex: number; onPick: (i: number) => void;
}) {
  const rule = setRule(set);
  return (
    <div className="wp-grid">
      {blockPuzzles(set, block).map((p, n) => {
        const i = block * BLOCK_SIZE + n;
        const st = STATUS[puzzleStatus(p, rule)];
        const title = [
          `#${i + 1}`, st.label,
          p.bestTimeMs !== null ? `best ${took(p.bestTimeMs)}` : "",
          missCount(p) > 0 ? `missed ${times(missCount(p))}` : "",
          isLearned(p) ? "learned" : p.dueAt != null ? `${inMissed(p, rule) ? "try again" : "review"} ${new Date(p.dueAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : "",
          p.source === "own-game" ? "from your game" : "",
        ].filter(Boolean).join(" · ");
        return (
          <button
            key={p.id}
            onClick={() => onPick(i)}
            title={title}
            aria-label={title}
            style={{
              aspectRatio: "1", minWidth: 0, padding: 0, borderRadius: "5px", cursor: "pointer",
              backgroundColor: st.bg, color: st.fg, fontSize: "0.72rem", fontWeight: 700,
              fontVariantNumeric: "tabular-nums",
              border: i === currentIndex ? "2px solid #ffffff" : p.source === "own-game" ? "1px solid #f59e0b" : "1px solid transparent",
            }}
          >
            {i + 1}
          </button>
        );
      })}
    </div>
  );
}

/** Speed or Calculation, with what waits in each. */
function PickKind({ store, kind, small, onPick }: { store: WoodpeckerStore; kind: SetKind; small: boolean; onPick: (kind: SetKind) => void }) {
  return (
    <div role="group" aria-label="What to train" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.5rem" }}>
      {(["speed", "calculation"] as const).map((k) => {
        const set = defaultSet(store, k);
        const due = dueReviews(store, k).length;
        const left = set ? untriedLeft(set) : 0;
        const on = (kind === "calculation") === (k === "calculation");
        return (
          <button key={k} aria-pressed={on} disabled={!set} onClick={() => onPick(k)} style={{
            textAlign: "left", cursor: "pointer", borderRadius: "12px", padding: small ? "0.5rem 0.8rem" : "0.75rem 0.9rem", minWidth: 0,
            backgroundColor: on ? "#0d2218" : "#13132b", border: `1px solid ${on ? "#4ade80" : "#2e3a5c"}`,
          }}>
            <span style={{ display: "block", color: "#e2e8f0", fontWeight: 800, fontSize: small ? "0.92rem" : "1.05rem" }}>{k === "speed" ? "Speed" : "Calculation"}</span>
            {!small && <span style={{ display: "block", color: "#94a3b8", fontSize: "0.82rem", lineHeight: 1.4 }}>{k === "speed" ? "Fast tactics, under 10s" : "Long lines, no clock"}</span>}
            <span style={{ display: "block", fontSize: "0.82rem", lineHeight: 1.5, color: "#94a3b8", fontVariantNumeric: "tabular-nums" }}>
              {due > 0 && <strong style={{ color: "#fbbf24" }}>{due} due</strong>}
              {due > 0 && left > 0 && " · "}
              {left > 0 ? `${left} new` : due > 0 ? "" : "Nothing due"}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** `small`: next to a puzzle, where the board needs the room. */
function NotSaved({ store, small }: { store: WoodpeckerStore; small: boolean }) {
  return (
    <div role="alert" style={{ backgroundColor: "#2a1215", border: "1px solid #ef4444", borderRadius: "10px", color: "#fecaca", lineHeight: 1.5, ...(small ? { padding: "0.45rem 0.7rem", margin: "0 0.9rem 0.6rem", fontSize: "0.85rem" } : { padding: "0.8rem 1rem", fontSize: "0.92rem" }) }}>
      Your progress isn&apos;t being saved: this browser&apos;s storage is full or blocked. Keep this tab open and download a backup now.
      {!small && " It includes everything from this session."}
      <div style={{ marginTop: small ? "0.3rem" : "0.6rem" }}>
        <button
          style={{ ...QUIET, color: "#ffffff", borderColor: "#ef4444", ...(small && { padding: "0.3rem 0.7rem", fontSize: "0.82rem" }) }}
          onClick={() => downloadFile(
            `chess-trainer-backup-${new Date().toISOString().slice(0, 10)}.json`,
            buildFullBackup({ ctt_woodpecker: JSON.stringify(store) }),
            "application/json"
          )}
        >
          Download backup
        </button>
      </div>
    </div>
  );
}

function Switch({ on, label, note, onChange }: { on: boolean; label: string; note?: string; onChange: (on: boolean) => void }) {
  return (
    <button role="switch" aria-checked={on} onClick={() => onChange(!on)} style={{ display: "inline-flex", alignItems: "center", gap: "0.55rem", background: "none", border: "none", padding: "0.2rem 0", cursor: "pointer", color: "#cbd5e1", fontSize: "0.88rem", textAlign: "left" }}>
      <span aria-hidden style={{ width: "36px", height: "20px", borderRadius: "10px", backgroundColor: on ? "#4ade80" : "#2e3a5c", position: "relative", transition: "background-color 0.2s", flexShrink: 0 }}>
        <span style={{ position: "absolute", top: "3px", left: on ? "19px" : "3px", width: "14px", height: "14px", borderRadius: "7px", backgroundColor: "#ffffff", transition: "left 0.2s" }} />
      </span>
      <span>{label}{note && <span style={{ color: "#94a3b8" }}> {note}</span>}</span>
    </button>
  );
}

// ── Trainer ─────────────────────────────────────────────────────────────────

/** What was trained last in this tab, so that a reload or a look at another page leads back to it. */
const KIND_KEY = "ctt_training_kind";
const lastKind = (): SetKind => { try { return sessionStorage.getItem(KIND_KEY) === "calculation" ? "calculation" : "speed"; } catch { return "speed"; } };

/**
 * "Next" after a line, and what else a second tap could hit, ignore a tap this
 * soon after the screen has changed: it was meant for what was there before.
 */
const TOO_SOON_MS = 700;
/** Tapping on and on this fast is no answer to anything on the screen. */
const SAME_TAP_MS = 300;

type Screen = "loading" | "preparing" | "building" | "start" | "training";

/** A run through one kind of puzzle: missed or too slow and ready again, or never tried. */
type Run = "missed" | "new";

/** For a puzzle that was never missed, but took too long: how long. */
const tooSlow = (p: WoodpeckerPuzzle): string | undefined => (missCount(p) === 0 && p.bestTimeMs !== null ? took(p.bestTimeMs) : undefined);

/** "#60", or "Set 2 #60" when it is not from the set on screen. */
const puzzleLabel = (store: WoodpeckerStore, shown: WoodpeckerSet, { setId, index }: PuzzleRef): string => {
  const from = store.sets.find((s) => s.id === setId);
  return `${from && from.id !== shown.id ? `${setName(from)} ` : ""}#${index + 1}`;
};

/** Tells the player what the attempt did and what happens to the puzzle now. */
function describe(
  o: AttemptOutcome, r: { correct: boolean; usedHint: boolean; isRetry: boolean; ms: number; /** without a move of the player */ how?: "time" | "looked up" }
): { good: boolean; text: string } {
  const again = inDays(o.nextReviewDays ?? MISSED_WAIT_DAYS);
  if (r.isRetry || o.early) {
    // Right after it went wrong, or before its wait is over: practice.
    if (r.usedHint) return { good: false, text: `Solved with a hint. Try it for real ${again}.` };
    if (r.correct) return { good: true, text: `That's it. It counts once you solve it ${again}.` };
    if (r.isRetry && !r.how) return { good: false, text: "Not that one either." };
    return { good: false, text: `${r.how === "time" ? "Time's up." : r.how ? "Studied." : "Not that one."} Try it for real ${again}.` };
  }
  if (!r.correct) {
    const what = r.usedHint ? "Solved with a hint, so it counts as missed."
      : r.how ? `${r.how === "time" ? "Time's up" : "You looked it up"}, so it counts as missed.` : o.misses > 1 ? `Missed ${times(o.misses)} now.` : "Missed.";
    return { good: false, text: `${what} Try it again ${again}.` };
  }
  const t = took(r.ms);
  if (o.gotBack) return { good: true, text: o.misses > 0 ? `${t}. You got it back, after missing it ${times(o.misses)}.` : `${t}. Fast enough this time. Mastered.` };
  if (o.inMissed) return { good: false, text: `${t}. Right, but over 10s. Try it again ${again}.` };
  if (o.wasReview) return { good: true, text: o.nextReviewDays === null ? `${t}. Learned for good.` : `${t}. Next review ${again}.` };
  if (o.newlyMastered) return { good: true, text: `${t}. Mastered. Review ${again}.` };
  return { good: true, text: `${t}. Already mastered.` };
}

export default function WoodpeckerTrainer() {
  const [screen, setScreen] = useState<Screen>("loading");
  const [store, setStore] = useState<WoodpeckerStore | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [current, setCurrent] = useState<NextUp>(null);
  const [serve, setServe] = useState(0); // new board for every puzzle served
  const [startedAt, setStartedAt] = useState(0);
  const [stoppedAt, setStoppedAt] = useState<number | null>(null);
  const [message, setMessage] = useState<{ good: boolean; text: string } | null>(null);
  const [opened, setOpened] = useState<number | null>(null);
  const [studying, setStudying] = useState(false);
  const [explaining, setExplaining] = useState(false); // after a miss, in place of the board
  const [tried, setTried] = useState<string[] | undefined>();
  const [shownBlock, setShownBlock] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisState>({ phase: "idle" });
  const [sessionSolved, setSessionSolved] = useState(0);
  const [run, setRun] = useState<Run | null>(null); // nothing else is served while it is on
  const [missedResult, setMissedResult] = useState<string | null>(null);
  const [toStudy, setToStudy] = useState<StudyItem[] | null>(null);
  const [dailyGoal, setDailyGoal] = useState(20);
  const [movePieces, setMovePieces] = useState(false); // the setting for calculation sets
  const [boardMoves, setBoardMoves] = useState(false); // how the puzzle on the board is solved
  const [switchWaits, setSwitchWaits] = useState(false); // a change of the setting starts with the next puzzle
  const [lineStage, setLineStage] = useState<LineStage>("thinking");
  const [check] = useState(() => new MoveCheck());

  const scoredRef = useRef(false); // the first result counts, the rest is practice
  const solvingRef = useRef(false); // the clock is running: nothing may move under the player
  const runRef = useRef<{ of: Run; tried: number; back: number } | null>(null); // the run, and how it is going
  const openedByMiss = useRef<number | null>(null); // the block a miss opened: shown once the player moves on
  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const changedAt = useRef(0); // when a puzzle came up, or its line went from one stage to the next
  const nextAt = useRef(0); // when "Next" was last pressed after a line
  const boardTouched = useRef(false); // with pieces that move: anything was pressed since the puzzle came up
  const cardRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const skipAnalysisRef = useRef<() => void>(() => {});
  const refreshRef = useRef<() => void>(() => {});

  // ── Boot ──
  useEffect(() => {
    let cancelled = false;
    const unsubscribe = subscribeAnalysis(setAnalysis);

    (async () => {
      let s = loadStore();
      if (setsOfKind(s, "speed").length === 0 && isLinked()) {
        // The sets exist on another device. Fetch them rather than build new ones.
        await sync.sync();
        if (cancelled) return;
        s = loadStore();
      }
      if (setsOfKind(s, "speed").length === 0) {
        const username = getUsername();
        if (username && !loadAnalysis(username)) {
          setAnalysis(getAnalysisState());
          setScreen("preparing");
          const skipped = new Promise<void>((resolve) => { skipAnalysisRef.current = resolve; });
          await Promise.race([startAnalysis(username), skipped]);
        }
        if (cancelled) return;
        setScreen("building");
      }
      await ensureActiveSets(s);
      if (cancelled) return;
      setStore(s);
      setDailyGoal(getDailyTargetSettings().dailyGoal);
      setMovePieces(loadPuzzleSettings().movePieces === true);
      setSelectedId((defaultSet(s, lastKind()) ?? s.sets[0]).id);
      setScreen("start");
    })();

    // Another tab or a linked device saved progress: show it here too.
    const onStorage = (e: StorageEvent) => { if (e.key === "ctt_woodpecker" && e.newValue) refreshRef.current(); };
    window.addEventListener("storage", onStorage);
    const onFocus = () => refreshRef.current(); // a new day may have started
    window.addEventListener("focus", onFocus);
    const stopSync = sync.onApplied(() => refreshRef.current());
    return () => {
      cancelled = true;
      unsubscribe();
      stopSync();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
      if (advanceTimer.current) clearTimeout(advanceTimer.current);
    };
  }, []);

  const set = store?.sets.find((s) => s.id === selectedId) ?? null;
  const puzzleSet = store?.sets.find((s) => s.id === current?.setId) ?? null;
  const puzzle: WoodpeckerPuzzle | null = (current && puzzleSet?.puzzles[current.index]) ?? null;
  // In a calculation set the whole line comes first, unless the player wants the pieces to move or gave the set a time limit.
  const inHead = puzzleSet?.kind === "calculation" && setRule(puzzleSet) === "anySolve";
  const asLine = inHead && !boardMoves;

  const kindShown = set?.kind;
  useEffect(() => {
    if (!kindShown) return;
    try { sessionStorage.setItem(KIND_KEY, kindShown === "calculation" ? "calculation" : "speed"); } catch { /* blocked */ }
  }, [kindShown]);

  // One engine for all lines of a session. It starts while the player is thinking.
  useEffect(() => {
    if (!asLine) return;
    check.warm();
    return () => check.dispose();
  }, [asLine, check]);
  const look = useCallback((fen: string, longer?: boolean) => check.look(fen, longer), [check]);
  const justChanged = () => performance.now() - changedAt.current < TOO_SOON_MS;
  const onLineStage = useCallback((stage: LineStage) => {
    changedAt.current = performance.now();
    setLineStage(stage);
  }, []);

  // ── Serving puzzles ──
  const show = useCallback((next: NextUp) => {
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    scoredRef.current = false;
    solvingRef.current = next !== null;
    openedByMiss.current = null;
    changedAt.current = performance.now();
    boardTouched.current = false;
    setCurrent(next);
    setServe((n) => n + 1);
    setStartedAt(Date.now());
    setStoppedAt(null);
    setMessage(null);
    setOpened(null);
    setStudying(false);
    setExplaining(false);
    setTried(undefined);
    setShownBlock(null);
    const pieces = loadPuzzleSettings().movePieces === true;
    setMovePieces(pieces);
    setBoardMoves(pieces);
    setSwitchWaits(false);
    setLineStage("thinking");
  }, []);

  // On a phone the menu makes room, so that the buttons below the board are on the screen too.
  useEffect(() => {
    if (asLine && window.innerWidth < 700) cardRef.current?.scrollIntoView({ block: "start" });
  }, [asLine, serve]);
  // The board plays the line. By now the card has the warning in it when the result could not be saved.
  useEffect(() => {
    if (asLine && lineStage === "playing" && window.innerWidth < 700) cardRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [asLine, lineStage]);

  /**
   * Always read the saved copy first, so a second tab is never overwritten.
   * While saving fails, the copy in memory is the newer one.
   */
  const latest = useCallback(
    (): WoodpeckerStore => (!savingWorks() && store ? store : loadStore()),
    [store]
  );

  const endRun = useCallback(() => {
    runRef.current = null;
    setRun(null);
    setMissedResult(null);
  }, []);

  const selectSet = useCallback((id: string) => {
    solvingRef.current = false;
    endRun();
    setSelectedId(id);
    setCurrent(null);
    setShownBlock(null);
    setOpened(null);
    setNotice(null);
    setScreen("start");
  }, [endRun]);

  /** The set on screen is gone: another device's progress replaced this one's, or it was removed there. */
  const leaveMissingSet = useCallback((s: WoodpeckerStore) => {
    const next = defaultSet(s, "speed") ?? s.sets[0];
    if (!next) return;
    selectSet(next.id);
    setNotice(hasSafetyCopies()
      ? "The progress here was replaced from another device. Settings has a copy of it."
      : "That set was removed on another device.");
  }, [selectSet]);

  const serveNext = useCallback((s: WoodpeckerStore, setId: string | null) => {
    const active = s.sets.find((x) => x.id === setId);
    if (!active) { leaveMissingSet(s); return; }
    const run = runRef.current;
    const next = run?.of === "missed" ? nextMissed(s, active.kind) : run?.of === "new" ? nextNew(active) : nextUp(s, active);
    show(next);
    if (next) return;
    // That was the last one: back to the start, with how it went.
    endRun();
    setScreen("start");
    window.scrollTo({ top: 0 });
    if (run?.of === "missed" && run.tried > 0) setMissedResult(run.back === run.tried ? `You got ${run.tried === 1 ? "it" : `all ${run.tried}`} back.` : `You got ${run.back} of ${run.tried} back.`);
  }, [show, leaveMissingSet, endRun]);

  /** Everything else that puts a puzzle on the board ends a run, except that new puzzles go on after a look at another one. */
  const begin = useCallback((next: NextUp) => {
    if (runRef.current?.of !== "new") endRun();
    setScreen("training");
    show(next);
  }, [show, endRun]);

  /** Go through one kind of puzzle only: the ones to try again, or new ones. */
  const startRun = useCallback((of: Run) => {
    const s = latest();
    setStore(s);
    runRef.current = { of, tried: 0, back: 0 };
    setRun(of);
    setMissedResult(null);
    if (screen !== "training") setSessionSolved(0);
    setScreen("training");
    serveNext(s, selectedId);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [latest, serveNext, selectedId, screen]);

  /** Study mode, for missed and slow puzzles that still wait. One that is ready gets its real try first. */
  const startStudy = useCallback((only: (ref: PuzzleRef) => boolean = () => true) => {
    if (!set) return;
    const s = latest();
    const tried = triedMoves();
    setStore(s); // a page left open overnight: some may be ready by now
    const waiting = missedPuzzles(s, set.kind).filter((m) => daysUntil(m.dueAt) > 0 && only(m)).map((m) => {
      const p = s.sets.find((x) => x.id === m.setId)!.puzzles[m.index];
      return { ...m, p, id: p.id, lastAt: p.lastAttemptAt };
    });
    const items = studyOrder(waiting).map((m) => {
      const { id, fen, solution, rating, theme } = m.p;
      return { key: `${m.setId}|${id}`, label: puzzleLabel(s, set, m), fen, solution, rating, theme, misses: m.misses, slow: tooSlow(m.p), tried: tried.get(id) };
    });
    if (items.length === 0) return;
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    endRun();
    solvingRef.current = false;
    setCurrent(null);
    setScreen("start");
    setToStudy(items);
    window.scrollTo({ top: 0 });
  }, [set, latest, endRun]);

  const studied = useCallback((item: StudyItem) => {
    const [setId, id] = item.key.split("|");
    const s = latest();
    const index = s.sets.find((x) => x.id === setId)?.puzzles.findIndex((p) => p.id === id) ?? -1;
    if (index >= 0) { markStudied(s, [{ setId, index }]); rememberStudied(id); }
    setStore(s);
  }, [latest]);

  const stopStudy = useCallback((n: number) => {
    setToStudy(null);
    if (n > 0) setMissedResult(`You studied ${n === 1 ? "one puzzle" : `${n} puzzles`}. Try ${n === 1 ? "it" : "them"} for real ${inDays(MISSED_WAIT_DAYS)}.`);
    window.scrollTo({ top: 0 });
  }, []);

  const advance = useCallback(() => {
    const s = latest();
    setStore(s);
    if (openedByMiss.current !== null) {
      setOpened(openedByMiss.current);
      openedByMiss.current = null;
      return;
    }
    serveNext(s, selectedId);
  }, [latest, serveNext, selectedId]);
  const advanceRef = useRef(advance);
  useEffect(() => { advanceRef.current = advance; }, [advance]);

  /**
   * Show what another tab or device saved. During an attempt nothing changes
   * on screen: recording the result reads the saved copy anyway.
   */
  const refresh = useCallback(() => {
    if (!store || solvingRef.current || !savingWorks()) return;
    const s = loadStore();
    setDailyGoal(getDailyTargetSettings().dailyGoal);
    if (current && puzzle) {
      // The puzzle on the board may have another place in the set by now.
      const index = s.sets.find((x) => x.id === current.setId)?.puzzles.findIndex((p) => p.id === puzzle.id) ?? -1;
      if (index < 0) return; // stays until the player moves on
      if (index !== current.index) setCurrent({ ...current, index });
    }
    setStore(s);
    if (!s.sets.some((x) => x.id === selectedId)) leaveMissingSet(s);
  }, [store, current, puzzle, selectedId, leaveMissingSet]);
  useEffect(() => { refreshRef.current = refresh; }, [refresh]);

  // Data from other devices is not even saved here while the clock is running.
  const solving = screen === "training" && puzzle !== null && stoppedAt === null;
  useEffect(() => (solving ? sync.hold() : undefined), [solving]);

  const handleResult = useCallback((correct: boolean, opts?: { usedHint?: boolean; played?: string[]; lookedUp?: boolean }) => {
    if (!current || !puzzle || !puzzleSet) return;
    const ms = Date.now() - startedAt;
    const usedHint = !!opts?.usedHint;
    const isRetry = scoredRef.current;
    scoredRef.current = true;
    setStoppedAt(Date.now());
    if (inHead) saveDraft(null);
    if (opts?.played) { setTried(opts.played); rememberTried(puzzle.id, opts.played); }

    solvingRef.current = false;
    const s = latest();
    const saved = s.sets.find((x) => x.id === current.setId);
    if (!saved) return; // the whole set was removed or replaced elsewhere
    // Swapped out from another tab or device in the meantime: the attempt still counts.
    if (!saved.puzzles.some((p) => p.id === puzzle.id)) putBack(saved, puzzle);
    const index = saved.puzzles.findIndex((p) => p.id === puzzle.id);
    const outcome = recordAttempt(s, { setId: saved.id, index, correct, usedHint, isRetry, solveTimeMs: ms });
    setStore(s);
    if (index !== current.index) setCurrent({ ...current, index });
    if (!outcome) return;
    const how = correct || opts?.played ? undefined : opts?.lookedUp ? "looked up" : "time";
    setMessage(describe(outcome, { correct, usedHint, isRetry, ms, how }));
    if (runRef.current && !isRetry) {
      runRef.current.tried++;
      if (outcome.gotBack) runRef.current.back++;
    }

    // Only first tries at rated puzzles say anything about strength.
    if (puzzleSet.kind === "speed" && puzzle.source === "lichess" && outcome.firstAttempt && !isRetry) {
      updateTacticsRating(puzzle.rating, correct && !usedHint);
    }
    if (correct && !isRetry && !outcome.early) {
      recordActivityToday();
      setSessionSolved((n) => n + 1);
    }
    if (outcome.unlockedBlock && !outcome.setComplete) {
      if (correct && !asLine) {
        setOpened(outcome.unlockedBlock);
        return; // a new block waits for the player
      }
      openedByMiss.current = outcome.unlockedBlock; // first a look at what went wrong
    }
    if (asLine) return; // the board plays the line now, and its summary waits for "Next"
    if (!correct) setExplaining(true);
    else {
      if (advanceTimer.current) clearTimeout(advanceTimer.current);
      advanceTimer.current = setTimeout(() => advanceRef.current(), outcome.newlyMastered || outcome.wasReview ? 1100 : 1400);
    }
  }, [current, puzzle, puzzleSet, startedAt, latest, asLine, inHead]);

  const handleRetry = useCallback(() => {
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    setExplaining(false);
    solvingRef.current = true;
    setStartedAt(Date.now());
    setStoppedAt(null);
    setMessage(null);
  }, []);

  /** From the summary of a line: now with pieces that move. */
  const tryOnBoard = useCallback(() => { setBoardMoves(true); handleRetry(); }, [handleRetry]);

  const switchMovePieces = useCallback((on: boolean) => {
    if (justChanged()) return;
    savePuzzleSettings({ ...loadPuzzleSettings(), movePieces: on });
    setMovePieces(on);
    // A puzzle that has given nothing away yet changes over at once, there and back. Otherwise the next one does.
    const untouched = asLine ? lineStage === "thinking" && !!puzzle && !loadDraft(puzzle.id, puzzle.fen)?.hint : !scoredRef.current && !boardTouched.current;
    if (untouched) { setBoardMoves(on); boardTouched.current = false; }
    setSwitchWaits(!untouched && on !== boardMoves);
  }, [asLine, puzzle, lineStage, boardMoves]);

  const study = useCallback(() => {
    // The panel shows the answer, so an open attempt counts as a miss.
    if (!scoredRef.current) handleResult(false, { lookedUp: true });
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    setStudying(true);
  }, [handleResult]);

  const closeStudy = useCallback(() => setStudying(false), []);

  const skip = useCallback(() => {
    if (!current || !puzzle) return;
    if (scoredRef.current) {
      if (asLine) {
        // Nobody should miss the summary by accident.
        const again = performance.now() - nextAt.current < SAME_TAP_MS;
        nextAt.current = performance.now();
        if (lineStage !== "summary" || again || justChanged()) return;
      }
      advance();
      return;
    }
    // A click meant for "Next" that lands just after the board moved on.
    if (Date.now() - startedAt < 500) return;
    const s = latest();
    const index = s.sets.find((x) => x.id === current.setId)?.puzzles.findIndex((p) => p.id === puzzle.id) ?? -1;
    if (index >= 0) skipPuzzle(s, current.setId, index);
    setStore(s);
    serveNext(s, selectedId);
  }, [current, puzzle, startedAt, latest, advance, serveNext, selectedId, asLine, lineStage]);

  // ── Set actions ──
  const startNextSet = useCallback(async (kind: SetKind) => {
    setBusy(true);
    if (isLinked()) await sync.sync(); // another device may have built it already
    const s = latest();
    const live = activeSet(s, kind);
    const made = live && live.setNumber > (set?.setNumber ?? 0) ? live : await generateSet(s, kind);
    setStore({ ...s });
    setBusy(false);
    selectSet(made.id);
  }, [latest, selectSet, set?.setNumber]);

  const changeDifficulty = useCallback(async (delta: number) => {
    if (!set) return;
    setBusy(true);
    const s = latest();
    const replaced = await shiftDifficulty(s, set.id, delta);
    setStore({ ...s });
    setBusy(false);
    setNotice(replaced
      ? `Swapped ${plural(replaced, "untried puzzle")} for ${delta < 0 ? "easier" : "harder"} ones.`
      : `These are already the ${delta < 0 ? "easiest" : "hardest"} puzzles available.`);
  }, [set, latest]);

  // A swap (here or in another tab) can replace the untried puzzle on the
  // board. Only then does the clock start again.
  const onBoard = useRef<{ serve: number; id: string } | null>(null);
  useEffect(() => {
    if (!puzzle) return;
    const was = onBoard.current;
    onBoard.current = { serve, id: puzzle.id };
    if (was?.serve !== serve || was.id === puzzle.id) return;
    setStartedAt(Date.now());
    setLineStage("thinking"); // the old one may have been with the engine
  }, [serve, puzzle]);

  const climbToLevel = useCallback(async () => {
    if (!set) return;
    setBusy(true);
    const s = latest();
    const replaced = await matchLevel(s, set.id);
    setStore({ ...s });
    setBusy(false);
    if (replaced) setNotice(`Swapped ${plural(replaced, "untried puzzle")}. ${set.kind === "calculation" ? "They start easier now." : "The rest of this set now climbs to your level."}`);
  }, [set, latest]);

  const stayBelowLevel = useCallback(() => {
    if (!set) return;
    const s = latest();
    keepDifficulty(s, set.id);
    setStore({ ...s });
  }, [set, latest]);

  const changeRule = useCallback((rule: MasteryRule) => {
    if (!set) return;
    if (rule === "under10s" && timeLimitRestartsReviews(set) && !window.confirm(
      `Puzzles you solved in over 10 seconds are no longer mastered. You can try each one again ${MISSED_WAIT_DAYS} days after you last did. Continue?`
    )) return;
    const s = latest();
    setMasteryRule(s, set.id, rule);
    setStore(s);
  }, [set, latest]);

  const removeSet = useCallback(() => {
    if (!set || !window.confirm(`Remove "${setName(set)}" and its progress?`)) return;
    const s = latest();
    deleteSet(s, set.id);
    setStore(s);
    selectSet((defaultSet(s, "speed") ?? s.sets[0]).id);
  }, [set, latest, selectSet]);

  const importFile = useCallback(async (file: File) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      setNotice("That file isn't valid JSON.");
      return;
    }
    const s = latest();
    const label = file.name.replace(/\.json$/i, "").replace(/[_-]+/g, " ").trim();
    const res = importOwnPuzzles(s, parsed, { label: label || undefined });
    if (!res.set) {
      setNotice(res.errors[0] ?? "Nothing importable in that file.");
      return;
    }
    setStore(s);
    selectSet(res.set.id);
    setNotice(`Imported ${plural(res.imported, "puzzle")}${res.skipped ? `, skipped ${res.skipped}` : ""}.`);
  }, [latest, selectSet]);

  // A finished check of the games feeds the current set, but only between
  // sessions: puzzles never change while one is being solved.
  const betweenSessions = screen === "start";
  const { phase: syncPhase } = useSyncStatus();
  useEffect(() => {
    // From an outdated set it would swap puzzles that were tried elsewhere.
    if (!betweenSessions || !isUpToDate()) return;
    const s = latest();
    const live = defaultSet(s, "speed");
    const added = live ? addOwnGamePuzzles(s, live.id) : 0;
    if (added === 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStore(s);
    setNotice(`Added ${plural(added, "missed chance")} from your latest games.`);
  }, [betweenSessions, analysis.phase, latest, syncPhase]);

  // ── Render ──
  if (screen === "preparing" || screen === "building") {
    return <Preparing state={analysis} building={screen === "building"} onSkip={() => skipAnalysisRef.current()} />;
  }
  if (!store || !set) {
    return <div style={{ textAlign: "center", color: "#94a3b8", paddingTop: "4rem" }}>Loading…</div>;
  }

  if (toStudy) return <StudyMissed items={toStudy} onSeen={studied} onDone={stopStudy} />;

  const saveFailed = !savingWorks();
  const due = dueReviews(store, set.kind).length;
  const missed = missedPuzzles(store, set.kind);
  const missedDue = missed.filter((m) => daysUntil(m.dueAt) === 0).length;
  const rule = setRule(set);
  const sum = summarize(set);
  const openBlock = unlockedBlocks(set) - 1;
  const openSum = summarize(set, blockPuzzles(set, openBlock));
  const blockDone = (opened ?? 2) - 1;
  const doneSum = summarize(set, blockPuzzles(set, blockDone - 1));
  const notMastered = doneSum.total - doneSum.mastered; // in a block that is done, those were missed or too slow
  const inDoneBlock = (m: PuzzleRef) => m.setId === set.id && blockOf(m.index) === blockDone - 1;
  const toStudyNow = missed.filter((m) => inDoneBlock(m) && daysUntil(m.dueAt) > 0).length;
  const upNext = nextUp(store, set);
  // Every puzzle was tried: what is left of this set waits for its date.
  const waitingHere = missed.filter((m) => m.setId === set.id && daysUntil(m.dueAt) > 0);
  const firstWait = waitingHere.length > 0 ? daysUntil(waitingHere[0].dueAt) : 0;
  const firstBack = waitingHere.filter((m) => daysUntil(m.dueAt) === firstWait).length;
  const onList = puzzle !== null && puzzleSet !== null && inMissed(puzzle, setRule(puzzleSet));
  // Opened from the grid before its wait is over.
  // Also after a miss in a review.
  const waitsFor = onList && puzzle.dueAt != null ? daysUntil(puzzle.dueAt) : 0;
  const isReview = current?.mode === "review" && puzzle !== null;
  const untimed = (puzzleSet ? setRule(puzzleSet) : rule) === "anySolve";
  const left = untriedLeft(set);
  const boardSum = puzzleSet && current ? summarize(puzzleSet, blockPuzzles(puzzleSet, blockOf(current.index))) : openSum;
  const gridBlock = shownBlock ?? (current && current.setId === set.id ? blockOf(current.index) : openBlock);
  const training = screen === "training";
  const themeSaid = puzzle !== null && drillType(puzzle.theme) !== null; // the summary of a line explains it
  const waitForLine = asLine && (lineStage === "checking" || lineStage === "playing");
  const said = asLine && lineStage !== "summary" ? null : message; // the board shows the line first
  const hasNewerSet = setsOfKind(store, set.kind).some((s) => s.setNumber > set.setNumber);

  // A puzzle on the board always wins, so a finished set can still be practised.
  const milestone = set.completedAt && left === 0 && !(training && puzzle) ? "set" : opened !== null ? "block" : null;
  // Not while training: that would change the puzzle on the board.
  const offer = training && !milestone ? null : levelOffer(set);
  const gentler = (training && !milestone) || movePieces ? null : gentlerOffer(set);
  const advice = offer || gentler || set.kind === "own" ? null : difficultyAdvice(set);

  // Calculation puzzles are a separate, slower session with its own reviews.
  const onPuzzle = training && !milestone && puzzle !== null;
  const diamonds = runRecords(loadDrills());
  const name = `${setName(set)}${diamonds.get(set.id)?.diamond ? " 💎" : ""}`;
  const startReviews = () => { endRun(); setSessionSolved(0); begin(upNext); window.scrollTo({ top: 0 }); };
  // The list is shared by the sets of a session, and one of them may have no time limit.
  const listTimed = missed.length > 0 ? missed.some((m) => setRule(store.sets.find((s) => s.id === m.setId)!) === "under10s") : rule === "under10s";
  const pickKind = (
    <PickKind store={store} kind={set.kind} small={onPuzzle} onPick={(kind) => {
      const to = defaultSet(store, kind);
      if (!to || (onPuzzle && justChanged()) || (to.id === set.id && (onPuzzle || !training))) return;
      selectSet(to.id);
      window.scrollTo({ top: 0 });
    }} />
  );

  return (
    <div style={{ maxWidth: "1100px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "0.9rem" }}>
      <style>{`
        .wp-grid { display: grid; grid-template-columns: repeat(25, 1fr); gap: 4px; }
        @media (max-width: 760px) { .wp-grid { grid-template-columns: repeat(10, 1fr); gap: 5px; } }
        @media (max-width: 699px) { .wp-said { min-height: 2.8em; } }
      `}</style>

      {/* On a phone the page scrolls to the puzzle, so then the warning is in there. */}
      {saveFailed && !onPuzzle && <NotSaved store={store} small={false} />}

      {/* Below the puzzle while one is on the board: next to "Next" it would be pressed by accident. */}
      {!onPuzzle && pickKind}

      {!training && <MissedResult text={missedResult} />}

      {/* ── Before starting: the set may be too easy ── */}
      {offer && (
        <div style={{ ...CARD, borderColor: "#fbbf24" }}>
          <div style={{ color: "#fbbf24", fontWeight: 800, marginBottom: "0.3rem" }}>This set is below your level</div>
          <p style={{ color: "#cbd5e1", margin: "0 0 0.9rem", lineHeight: 1.55 }}>
            {`Your Chess.com ${offer.from} rating is ${offer.rating}, and these puzzles stop at ${set.ratingCeiling}. `}
            {`The ${plural(offer.untried, "puzzle")} you haven't tried can go from ${offer.floor} to ${offer.ceiling} instead, a little harder in each block.`}
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem" }}>
            <button disabled={busy} style={{ ...PRIMARY, padding: "0.65rem 1.1rem", fontSize: "0.95rem" }} onClick={() => void climbToLevel()}>
              {busy ? "Swapping…" : "Move up to my level"}
            </button>
            <button disabled={busy} style={QUIET} onClick={stayBelowLevel}>Keep these</button>
          </div>
        </div>
      )}

      {/* ── Before starting: a calculation set from when the pieces moved while solving ── */}
      {gentler && (
        <div style={{ ...CARD, borderColor: "#fbbf24" }}>
          <div style={{ color: "#fbbf24", fontWeight: 800, marginBottom: "0.3rem" }}>Start with easier ones?</div>
          <p style={{ color: "#cbd5e1", margin: "0 0 0.9rem", lineHeight: 1.55 }}>
            {`Calculation has changed: you now enter the whole line before a piece moves, and that is a lot harder. These puzzles are rated ${set.ratingFloor} to ${set.ratingCeiling}. `}
            {`The ${plural(gentler.untried, "puzzle")} you haven't tried can go from ${gentler.floor} to ${gentler.ceiling} instead. What you already did stays.`}
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem" }}>
            <button disabled={busy} style={{ ...PRIMARY, padding: "0.65rem 1.1rem", fontSize: "0.95rem" }} onClick={() => void climbToLevel()}>
              {busy ? "Swapping…" : "Swap them"}
            </button>
            <button disabled={busy} style={QUIET} onClick={stayBelowLevel}>Keep these</button>
          </div>
        </div>
      )}

      {/* ── Start of a session ── */}
      {!(training && puzzle) && !milestone && (
        <div style={{ ...CARD, padding: "1.4rem 1.3rem" }}>
          <h1 style={{ color: "#e2e8f0", fontSize: "1.45rem", fontWeight: 800, margin: "0 0 0.35rem", lineHeight: 1.25 }}>
            {due > 0 && missedDue === due ? `${plural(due, "puzzle")} ready to try again` : due > 0 ? `${plural(due, "review")} due` : upNext ? `${setName(set)}, block ${openBlock + 1}` : `You've tried ${sum.total === 1 ? "it" : `all ${sum.total}`}`}
          </h1>
          <p style={{ color: "#94a3b8", margin: "0 0 1rem", lineHeight: 1.55 }}>
            {due > 0 && upNext
              ? `${missedDue === due ? `You left ${due === 1 ? "it" : "them"} alone for ${MISSED_WAIT_DAYS} days. Now a solve counts.`
                : missedDue > 0 ? `${due - missedDue} you mastered, back to check they stuck, and ${missedDue} to try again.`
                : "Puzzles you mastered, back to check they stuck."}${left > 0 ? ` You also have ${plural(left, "new puzzle")} in block ${openBlock + 1}.` : ""}`
              : upNext
              ? `${plural(left, "puzzle")} you haven't tried. ${rule === "under10s" ? "Solve each one in under 10 seconds." : set.kind === "calculation" && !movePieces ? "See the whole line in your head, then check it. Take as long as you need." : "Take as long as you need."}`
              : waitingHere.length > 0
              ? `${sum.mastered} mastered so far. ${waitingHere.length === 1 ? `The last one is ready ${inDays(firstWait)}.`
                : `${waitingHere.length} wait until you have left them alone for ${MISSED_WAIT_DAYS} days: ${firstBack === waitingHere.length ? "they are" : firstBack === 1 ? "the first is" : `the first ${firstBack} are`} ready ${inDays(firstWait)}.`} Studying one starts its ${MISSED_WAIT_DAYS} days over.`
              : "Everything here is mastered or waiting for its next review."}
          </p>
          {!upNext && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem", alignItems: "center" }}>
              <Link href="/app/drills" style={{ ...PRIMARY, textDecoration: "none" }}>Do some drills</Link>
              {waitingHere.length > 0 && (
                <button style={{ ...QUIET, padding: "0.8rem 1.1rem", fontSize: "0.92rem" }} onClick={() => startStudy((m) => m.setId === set.id)}>
                  Study {waitingHere.length === 1 ? "it" : `the ${waitingHere.length}`} now
                </button>
              )}
            </div>
          )}
          {upNext && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem", alignItems: "center" }}>
              <button style={PRIMARY} onClick={due > 0 ? startReviews : () => startRun("new")}>
                {due > 0 && missedDue === due ? `Try ${due === 1 ? "it" : "them"} now` : due > 0 ? "Start reviews" : openSum.fresh === openSum.total ? "Start training" : "Continue training"}
              </button>
              {due > 0 && left > 0 && (
                <button style={{ ...QUIET, padding: "0.8rem 1.1rem", fontSize: "0.92rem" }} onClick={() => startRun("new")}>
                  Continue training
                </button>
              )}
              {missedDue > 0 && missedDue < due && (
                <button style={{ ...QUIET, padding: "0.8rem 1.1rem", fontSize: "0.92rem" }} onClick={() => startRun("missed")}>
                  Only the {missedDue === 1 ? "one" : missedDue} to try again
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── Milestones ── */}
      {milestone && (
        <div style={{ ...CARD, backgroundColor: "#0d2218", borderColor: "#4ade80", padding: "1.4rem 1.3rem" }}>
          <h1 style={{ color: "#4ade80", fontSize: "1.45rem", fontWeight: 800, margin: "0 0 0.35rem" }}>
            {milestone === "set" ? `${setName(set)} complete` : `Block ${blockDone} ${notMastered > 0 ? "done" : "mastered"}`}
          </h1>
          <p style={{ color: "#cbd5e1", margin: "0 0 1rem", lineHeight: 1.55 }}>
            {milestone === "set"
              ? `${sum.mastered} of ${sum.total} mastered${sum.mastered < sum.total ? `, ${sum.total - sum.mastered} on your list to try again` : ""}. ${due > 0 ? `${plural(due, "review")} due today.` : "Reviews keep coming back on schedule."} Click any square to practice it.${canRun(set) && !diamonds.get(set.id)?.diamond ? " For 💎 Diamond, do all of them in one perfect run." : ""}`
              : `${notMastered > 0 ? `${doneSum.mastered} mastered, ${notMastered} ${rule === "under10s" ? "missed or too slow" : "missed"}. ` : ""}Block ${opened} is open: ${plural(openSum.fresh, "new puzzle")}. ${doneSum.mastered === 0 ? `The last block comes back once it has waited ${MISSED_WAIT_DAYS} days` : `What you mastered comes back for review from tomorrow${notMastered > 0 ? `, the rest once it has waited ${MISSED_WAIT_DAYS} days` : ""}`}.`}
          </p>
          {milestone === "block" ? (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem", alignItems: "center" }}>
              <button style={PRIMARY} onClick={() => startRun("new")}>Start block {opened}</button>
              {toStudyNow > 0 && (
                <button style={{ ...QUIET, padding: "0.8rem 1.1rem", fontSize: "0.92rem" }} onClick={() => startStudy(inDoneBlock)}>
                  Study the {toStudyNow === 1 ? "one" : toStudyNow} to try again
                </button>
              )}
            </div>
          ) : (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem", alignItems: "center" }}>
              {!hasNewerSet && set.kind !== "own" && (
                <button style={PRIMARY} disabled={busy} onClick={() => startNextSet(set.kind)}>
                  {busy ? "Building…" : `Build ${set.kind === "speed" ? "Set" : "Calculation"} ${set.setNumber + 1}`}
                </button>
              )}
              {due > 0 && <button style={{ ...QUIET, padding: "0.8rem 1.1rem", fontSize: "0.92rem" }} disabled={busy} onClick={startReviews}>Start reviews</button>}
              {canRun(set) && <Link href="/app/speedrun" style={{ ...QUIET, padding: "0.8rem 1.1rem", fontSize: "0.92rem", textDecoration: "none" }}>Speedrun</Link>}
            </div>
          )}
        </div>
      )}

      {/* ── Board ── */}
      {training && !milestone && puzzle && puzzleSet && current && (
        <div ref={cardRef} style={{ ...CARD, padding: "0.8rem 0 1rem" }}>
          {saveFailed && <NotSaved store={store} small />}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.6rem", padding: "0 0.9rem 0.6rem" }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ color: isReview ? "#fbbf24" : "#e2e8f0", fontWeight: 800, fontSize: "0.98rem" }}>
                {isReview ? (run === "missed" ? `Try again · ${missedDue} left` : `Review · ${due} left`) : `Block ${blockOf(current.index) + 1} · #${current.index + 1}`}
              </div>
              <div aria-live="polite" className={asLine ? "wp-said" : undefined} style={{ fontSize: "0.86rem", fontWeight: said ? 600 : 400, lineHeight: 1.4, color: said ? (said.good ? "#4ade80" : "#fca5a5") : "#94a3b8" }}>
                {said?.text ?? (message ? "Playing it on the board."
                  : waitsFor > 0 ? `Ready ${inDays(waitsFor)}. Trying it now starts the ${MISSED_WAIT_DAYS} days over.`
                  : isReview ? `${onList ? `Solve it${untimed ? "" : " in under 10s"} to master it` : `Check ${(puzzle.reviewStage ?? 0) + 1} of ${REVIEW_DAYS.length}`}${missCount(puzzle) > 0 ? ` · missed ${times(missCount(puzzle))} before` : ""}`
                  : puzzle.attempts === 0 ? `New puzzle · ${boardSum.fresh} left to try in this block` : "Already mastered. A miss still counts.")}
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "0.7rem", flexShrink: 0 }}>
              {/* No clock next to a line: there is no hurry. */}
              {!asLine && <Stopwatch key={`${serve}_${startedAt}`} startedAt={startedAt} stoppedAt={stoppedAt} untimed={untimed} />}
              <button
                onClick={skip}
                style={{
                  ...(stoppedAt !== null ? { ...PRIMARY, padding: "0.55rem 1rem", fontSize: "0.9rem" } : { ...QUIET, padding: "0.55rem 0.9rem" }),
                  visibility: waitForLine ? "hidden" : "visible",
                }}
              >
                {stoppedAt !== null ? "Next" : "Skip"}
              </button>
            </div>
          </div>

          {asLine ? (
            <LinePractice
              key={`${current.setId}_${puzzle.id}_${serve}`}
              puzzle={puzzle}
              look={look}
              onResult={handleResult}
              onStage={onLineStage}
              onStudy={study}
              onTry={tryOnBoard}
              onNext={skip}
            />
          ) : explaining ? (
            <Explain fen={puzzle.fen} solution={puzzle.solution} tried={tried} theme={puzzle.theme} onStudy={study} onTry={handleRetry} />
          ) : (
            <div onPointerDownCapture={() => { boardTouched.current = true; }} onClickCapture={() => { boardTouched.current = true; }}>
              <TacticBoard
                key={`${current.setId}_${puzzle.id}_${serve}`}
                puzzleData={{ fen: puzzle.fen, solution: puzzle.solution, rating: puzzle.rating, theme: puzzle.theme }}
                ratingLabel={puzzle.source === "own-game" ? "From your game" : undefined}
                onResult={handleResult}
                onAdvance={() => advanceRef.current()}
                onRetry={handleRetry}
                onCctUnlocked={() => setStartedAt(Date.now())}
                showAnalysis={studying}
                onAnalyzeClick={study}
                untimed={inHead}
                quiet
              />
            </div>
          )}

          {inHead && (
            // Gone while the line is played: the card is short then, and the switch would be where "That's my line" was.
            <div style={{ padding: "0.7rem 0.9rem 0", visibility: waitForLine ? "hidden" : "visible" }}>
              <Switch on={movePieces} label="Move the pieces as I go" note={switchWaits ? "(from the next puzzle)" : undefined} onChange={switchMovePieces} />
            </div>
          )}

          {/* Only once the attempt is over: naming the theme or best move is a spoiler. */}
          {stoppedAt !== null && !(asLine && themeSaid && !puzzle.meta) && (
            <div style={{ padding: "0.8rem 0.9rem 0", color: "#94a3b8", fontSize: "0.88rem", display: "flex", flexWrap: "wrap", gap: "0.3rem 1rem" }}>
              {!(asLine && themeSaid) && <span>Theme: <strong style={{ color: "#e2e8f0" }}>{themeLabel(puzzle.theme)}</strong></span>}
              {puzzle.meta?.youPlayed && <span>In your game you played <strong style={{ color: "#fca5a5" }}>{puzzle.meta.youPlayed}</strong></span>}
              {puzzle.meta?.best && <span>Best was <strong style={{ color: "#4ade80" }}>{puzzle.meta.best}</strong></span>}
              {puzzle.meta?.gameUrl && (
                <a href={puzzle.meta.gameUrl} target="_blank" rel="noreferrer" style={{ color: "#93c5fd" }}>Open the game</a>
              )}
            </div>
          )}
        </div>
      )}

      {studying && puzzle && (
        <StockfishAnalysis
          key={serve}
          fen={puzzle.fen}
          orientation={puzzle.fen.includes(" b ") ? "black" : "white"}
          solution={puzzle.solution}
          tried={tried}
          triedName={asLine ? "Your line" : undefined}
          onClose={closeStudy}
        />
      )}

      {onPuzzle && pickKind}

      {/* ── Progress through the set ── */}
      <div style={CARD}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "0.6rem", flexWrap: "wrap", marginBottom: "0.55rem" }}>
          <span style={{ color: "#e2e8f0", fontWeight: 800 }}>
            {name}
            <span style={{ color: "#94a3b8", fontWeight: 400, fontSize: "0.85rem", marginLeft: "0.5rem" }}>
              {set.kind === "own" ? "from your games" : `rated ${set.ratingFloor}–${set.ratingCeiling}`}
            </span>
          </span>
          <span style={{ color: "#94a3b8", fontSize: "0.88rem", fontVariantNumeric: "tabular-nums" }}>
            <strong style={{ color: "#4ade80" }}>{sum.mastered}</strong> of {sum.total} mastered · {solvedToday(store)} of {dailyGoal} solved today
            {training && sessionSolved > 0 ? ` · ${sessionSolved} this session` : ""}
          </span>
        </div>
        <Bar value={sum.mastered} max={sum.total} />
        <div style={{ margin: "0.9rem 0 0.8rem" }}>
          <BlockTabs set={set} shown={gridBlock} onShow={setShownBlock} />
        </div>
        <BlockGrid
          set={set}
          block={gridBlock}
          currentIndex={training && current?.setId === set.id ? current.index : -1}
          onPick={(i) => {
            begin({ setId: set.id, index: i, mode: isDue(set.puzzles[i]) ? "review" : "practice" });
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
        />
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.35rem 0.9rem", marginTop: "0.75rem", color: "#94a3b8", fontSize: "0.78rem" }}>
          {(Object.keys(STATUS) as PuzzleStatus[])
            .filter((k) => rule === "under10s" || (k !== "slow" && k !== "fast"))
            .map((k) => (
              <span key={k} style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}>
                <span style={{ width: "11px", height: "11px", borderRadius: "3px", backgroundColor: STATUS[k].bg }} />
                {STATUS[k].label}
              </span>
            ))}
          {set.puzzles.some((p) => p.source === "own-game") && (
            <span style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}>
              <span style={{ width: "11px", height: "11px", borderRadius: "3px", border: "1px solid #f59e0b" }} />
              From your games
            </span>
          )}
        </div>

        {set.kind !== "own" && sum.fresh > 0 && (
          <div style={{
            marginTop: "0.9rem", paddingTop: "0.8rem", borderTop: "1px solid #1e2a3a",
            display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.6rem", color: "#94a3b8", fontSize: "0.86rem",
          }}>
            <span style={{ flex: "1 1 220px", color: advice ? "#fbbf24" : "#94a3b8" }}>
              {advice === "easier" ? `You're missing more than half on the first try. Easier puzzles would ${set.kind === "calculation" ? "teach you more" : "build speed faster"}.`
                : advice === "harder" ? "You're solving nearly all of these on the first try. Time for harder ones?"
                : "Wrong difficulty? This swaps puzzles you haven't tried yet."}
            </span>
            <button disabled={busy} style={QUIET} onClick={() => changeDifficulty(-100)}>Easier</button>
            <button disabled={busy} style={QUIET} onClick={() => changeDifficulty(100)}>Harder</button>
          </div>
        )}
        {notice && <div role="status" style={{ marginTop: "0.6rem", color: "#93c5fd", fontSize: "0.86rem" }}>{notice}</div>}
      </div>

      <MissedCard
        title={listTimed ? "Missed or too slow" : "Missed"}
        items={missed.map((m) => ({ key: `${m.setId}_${m.index}`, label: puzzleLabel(store, set, m), misses: m.misses, slow: tooSlow(store.sets.find((s) => s.id === m.setId)!.puzzles[m.index]), dueAt: m.dueAt }))}
        back={gotBackCount(store, set.kind)}
        how={listTimed ? "solve it in under 10 seconds" : "solve it without help"}
        onTry={() => startRun("missed")}
        onStudy={() => startStudy()}
      />

      {/* ── Other sets ── */}
      {/* Open once there is an earlier set to go back to. */}
      <details style={CARD} open={setsOfKind(store, "speed").length > 1}>
        <summary style={{ color: "#e2e8f0", fontWeight: 700, cursor: "pointer" }}>All sets</summary>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", marginTop: "0.8rem" }}>
          {(["speed", "calculation", "own"] as SetKind[]).flatMap((k) => setsOfKind(store, k)).map((s) => {
            const t = summarize(s);
            return (
              <button
                key={s.id}
                onClick={() => selectSet(s.id)}
                aria-pressed={s.id === set.id}
                style={{ ...QUIET, borderColor: s.id === set.id ? "#4ade80" : "#3a4a6a", color: "#e2e8f0" }}
              >
                {setName(s)}{diamonds.get(s.id)?.diamond ? " 💎" : ""} <span style={{ color: "#94a3b8", fontWeight: 400 }}>{t.mastered}/{t.total}</span>
              </button>
            );
          })}
        </div>
        <p style={{ color: "#94a3b8", fontSize: "0.85rem", lineHeight: 1.5, margin: "0.8rem 0 0" }}>
          <Link href="/app/speedrun" style={{ color: "#93c5fd" }}>Speedrun</Link>: a mastered set once more in one go. A perfect run earns 💎 Diamond.
        </p>
        <p style={{ color: "#94a3b8", fontSize: "0.85rem", lineHeight: 1.5, margin: "0.8rem 0" }}>
          Calculation sets are harder puzzles with longer lines and no time limit.
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
          <button style={QUIET} onClick={() => fileRef.current?.click()}>Import puzzles from a file</button>
          <button style={QUIET} onClick={() => changeRule(rule === "under10s" ? "anySolve" : "under10s")}>
            {rule === "under10s" ? `${setName(set)}: remove the time limit` : `${setName(set)}: require under 10 seconds`}
          </button>
          {set.kind === "own" && <button style={{ ...QUIET, color: "#fca5a5" }} onClick={removeSet}>Remove {setName(set)}</button>}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importFile(f);
            e.target.value = "";
          }}
        />
      </details>
    </div>
  );
}
