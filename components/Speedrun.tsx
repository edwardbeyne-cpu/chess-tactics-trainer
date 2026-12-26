"use client";

/** Speedrun: all of a mastered set in one go. The overview, the run itself, and how it went. The rules are in lib/speedrun.ts. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Chess } from "chess.js";
import { CARD, H1, PRIMARY, QUIET, TEXT } from "@/components/MomentPractice";
import { Stopwatch, seconds } from "@/components/Stopwatch";
import StudyMissed, { type StudyItem } from "@/components/StudyMissed";
import { TacticBoard } from "@/components/TacticBoard";
import { DRILLS_KEY, loadDrills } from "@/lib/drill-log";
import {
  answer, canRun, isCurrent, isOver, isPerfect, loadRun, LONGEST_BREAK_MS, newRun, recordLeftover, recordRun, resume, runRecords, saveRun, score, waitedTooLong,
  type Run, type RunRecord, type Slip,
} from "@/lib/speedrun";
import { recordActivityToday } from "@/lib/storage";
import { sync } from "@/lib/sync/client";
import { loadStore, MASTERY_MS, setName, setsOfKind, summarize, type WoodpeckerPuzzle, type WoodpeckerSet } from "@/lib/woodpecker";

/** In the address while a run is open, so that Back leads to the overview. */
const IN_RUN = "run";
/** How long a result stays on the screen before the next puzzle. */
const RIGHT_MS = 500;
const WRONG_MS = 1800;
/** Buttons that take the place of the board ignore a tap this soon after: it was meant for a square. */
const TOO_SOON_MS = 700;
/** So many out of time in a row: nobody is there. */
const NOBODY_THERE = 3;

const minutes = (ms: number) => `${Math.floor(ms / 60_000)} min ${Math.floor((ms % 60_000) / 1000)} s`;
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

interface Data {
  sets: WoodpeckerSet[];
  records: Map<string, RunRecord>;
  unfinished: Run | null;
}

function takeData(): Data {
  const store = loadStore();
  const sets = [...setsOfKind(store, "speed"), ...setsOfKind(store, "own")];
  return { sets, records: runRecords(loadDrills()), unfinished: loadRun(sets) };
}

const ENDED = "That run is over: it waited for more than an hour, or it went on in another tab.";

interface Finished {
  run: Run;
  set: WoodpeckerSet;
  /** Most right before this one, or null when it was the first. */
  before: number | null;
  saved: boolean;
}

export default function Speedrun() {
  const inRun = useSearchParams().get(IN_RUN) !== null;
  const opened = useRef(false); // a run was opened here
  const [data, setData] = useState<Data | null>(null);
  const [open, setOpen] = useState<{ key: number; set: WoodpeckerSet; run: Run } | null>(null);
  const [finished, setFinished] = useState<Finished | null>(null);
  const [studying, setStudying] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const unsaved = useRef<Run | null>(null); // finished, but the browser had no room for it
  const closedAt = useRef(-Infinity); // when a result last took the board's place by itself

  const refresh = useCallback(() => {
    // Never during a run: recording clears the saved copy of the one that is going on.
    if (!opened.current) {
      if (!unsaved.current) recordLeftover();
      else if (recordRun(unsaved.current)) {
        unsaved.current = null;
        setFinished((f) => f && { ...f, saved: true });
      }
    }
    setData(takeData());
  }, []);
  useEffect(() => {
    // Saved data only exists in the browser, so it is read after mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refresh();
    const onStorage = (e: StorageEvent) => { if (e.key === DRILLS_KEY || e.key === "ctt_woodpecker" || e.key === "ctt_speedrun" || e.key === null) refresh(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refresh);
    const stopSync = sync.onApplied(refresh);
    return () => { window.removeEventListener("storage", onStorage); window.removeEventListener("focus", refresh); stopSync(); };
  }, [refresh]);

  const close = useCallback(() => {
    opened.current = false;
    setOpen(null);
    refresh();
    window.scrollTo({ top: 0 });
  }, [refresh]);
  /** Closes first, or a double click would go back twice. */
  const leave = useCallback(() => { close(); window.history.back(); }, [close]);

  /** The last puzzle is done. The run gets its place in the log at once, whatever the player does next. */
  const finish = useCallback((run: Run, set: WoodpeckerSet) => {
    const before = runRecords(loadDrills()).get(set.id)?.best ?? null;
    const saved = recordRun(run);
    unsaved.current = saved ? null : run;
    setFinished({ run, set, before, saved });
    setStudying(false);
  }, []);

  const start = useCallback((set: WoodpeckerSet, goOn: boolean) => {
    setFinished(null);
    setNotice(null);
    const from = goOn ? loadRun([set]) : null; // read again: this page may have been open for hours, or another tab went on
    if (goOn && !from) { setNotice(ENDED); refresh(); return; }
    const run = from ? resume(from) : newRun(set);
    saveRun(run);
    if (isOver(run)) { finish(run, set); refresh(); return; } // it was the last one that ran out of time
    setOpen({ key: Date.now(), set, run });
    if (!opened.current) window.history.pushState(null, "", `?${IN_RUN}=1`);
    opened.current = true;
    window.scrollTo({ top: 0 });
  }, [finish, refresh]);

  useEffect(() => {
    // The browser's Back button.
    if (!inRun && opened.current) close();
    // Reloaded, or an old address: the overview offers to go on.
    if (inRun && !opened.current) window.history.replaceState(null, "", window.location.pathname);
  }, [inRun, close]);

  const items = useMemo<StudyItem[]>(() => {
    if (!finished) return [];
    const byId = new Map(finished.set.puzzles.map((p, i) => [p.id, { p, i }]));
    return finished.run.slips.flatMap(({ id, how, played }) => {
      const found = byId.get(id);
      if (!found) return [];
      const { fen, solution, rating, theme } = found.p;
      return [{ key: id, label: `#${found.i + 1}`, fen, solution, rating, theme, misses: 1, was: how === "slow" ? "over 10 seconds in this run" : "wrong in this run", tried: played }];
    });
  }, [finished]);

  if (!data) return <div style={{ minHeight: "60vh", display: "grid", placeItems: "center", color: "#94a3b8" }}>Loading…</div>;
  if (open && inRun) {
    return (
      <RunScreen
        key={open.key} set={open.set} first={open.run} onLeave={leave} onStartOver={() => start(open.set, false)}
        onLast={(run) => finish(run, open.set)} onOver={() => { closedAt.current = performance.now(); leave(); }} onEnded={() => { leave(); setNotice(ENDED); }}
      />
    );
  }
  if (studying && items.length > 0) {
    return <StudyMissed items={items} note="Nothing here counts, and your reviews stay as they are." onSeen={() => {}} onDone={() => { setStudying(false); window.scrollTo({ top: 0 }); }} />;
  }

  const { unfinished } = data;
  const unfinishedSet = data.sets.find((s) => s.id === unfinished?.setId);
  const begin = (set: WoodpeckerSet) => {
    if (unfinished && unfinished.at > 0 && !window.confirm(`This ends the run you are in, at ${unfinished.at} of ${unfinished.order.length}. Start a new one?`)) return;
    start(set, false);
  };
  return (
    <div
      style={{ maxWidth: "760px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "1.1rem" }}
      onClickCapture={(e) => { if (performance.now() - closedAt.current < TOO_SOON_MS) { e.stopPropagation(); e.preventDefault(); } }}
    >
      <Link href="/app/training" style={{ color: "#93c5fd", fontSize: "0.9rem", textDecoration: "none", alignSelf: "flex-start" }}>← Training</Link>
      {finished ? <Result finished={finished} onStudy={() => { setStudying(true); window.scrollTo({ top: 0 }); }} onAgain={() => start(finished.set, false)} onSave={refresh} /> : (
        <div>
          <h1 style={H1}>Speedrun</h1>
          <p style={TEXT}>
            Every puzzle of a set you have mastered, once more, in one go. Each in under 10 seconds, without hints. A perfect run earns 💎 Diamond.
            {" "}It&apos;s an extra: your next set doesn&apos;t need it, and your reviews stay as they are.
          </p>
        </div>
      )}

      {notice && <div role="status" style={{ ...CARD, padding: "0.75rem 1rem", color: "#bfdbfe", fontWeight: 600, lineHeight: 1.45 }}>{notice}</div>}

      {unfinished && unfinishedSet && (
        <section style={{ ...CARD, borderColor: "#fbbf24" }}>
          <h2 style={{ color: "#fbbf24", fontSize: "1.05rem", fontWeight: 800, margin: "0 0 0.3rem" }}>Your run is waiting</h2>
          <p style={{ ...TEXT, marginBottom: "0.9rem" }}>
            {`${setName(unfinishedSet)}, ${unfinished.at} of ${unfinished.order.length} done, ${unfinished.slips.length === 0 ? "perfect so far" : `${plural(unfinished.slips.length, "slip")}`}. `}
            {unfinished.open ? "You left with a puzzle on the board, so that one counts as too slow. " : ""}
            {`It waits until ${new Date(unfinished.lastAt + LONGEST_BREAK_MS).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}.`}
          </p>
          <button style={PRIMARY} onClick={() => start(unfinishedSet, true)}>Go on</button>
        </section>
      )}

      {data.sets.map((set) => <SetCard key={set.id} set={set} record={data.records.get(set.id)} onStart={() => begin(set)} />)}
      {data.sets.length === 0 && <p style={TEXT}>Your first set is built when you open Training.</p>}
    </div>
  );
}

function SetCard({ set, record, onStart }: { set: WoodpeckerSet; record?: RunRecord; onStart: () => void }) {
  const sum = summarize(set);
  const ready = canRun(set);
  return (
    <section aria-label={setName(set)} style={{ ...CARD, borderColor: record?.diamond ? "#67e8f9" : "#2e3a5c" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "0.6rem", flexWrap: "wrap" }}>
        <h2 style={{ color: "#e2e8f0", fontSize: "1.1rem", fontWeight: 800, margin: 0, overflowWrap: "anywhere" }}>{setName(set)}{record?.diamond ? " 💎" : ""}</h2>
        <span style={{ color: "#94a3b8", fontSize: "0.88rem" }}>rated {set.ratingFloor}–{set.ratingCeiling}</span>
      </div>
      <p style={{ ...TEXT, margin: "0.35rem 0 0.9rem" }}>
        {record?.diamond ? `Diamond: a perfect run${record.fastestMs !== null ? ` in ${minutes(record.fastestMs)}` : ""}. ` : record ? `Best run: ${record.best} of ${sum.total}. ` : ""}
        {!ready ? `Opens once all ${sum.total} are mastered. ${sum.mastered} so far.` : record ? `${plural(record.runs, "run")} finished.` : sum.total >= 100 ? `${sum.total} puzzles take about ${Math.round(sum.total / 10)} minutes. You can pause between two puzzles.` : "You can pause between two puzzles."}
      </p>
      {ready && <button style={record?.diamond ? QUIET : PRIMARY} onClick={onStart}>{record ? "Run it again" : "Start the speedrun"}</button>}
    </section>
  );
}

function Result({ finished: { run, set, before, saved }, onStudy, onAgain, onSave }: { finished: Finished; onStudy: () => void; onAgain: () => void; onSave: () => void }) {
  const perfect = isPerfect(run);
  const [right, total] = [score(run), run.order.length];
  return (
    <div role="status" style={{ ...CARD, padding: "1.4rem 1.3rem", ...(perfect && { backgroundColor: "#0b2530", borderColor: "#67e8f9" }) }}>
      <h1 style={{ ...H1, ...(perfect && { color: "#67e8f9", fontSize: "1.8rem" }) }}>{perfect ? "💎 Diamond" : `${right} of ${total}`}</h1>
      <p style={{ ...TEXT, color: "#cbd5e1", marginBottom: "1rem" }}>
        {perfect ? `A perfect run of ${setName(set)}: all ${total}, each in under 10 seconds. ` : `${total - right === 1 ? "One slip" : `${total - right} slips`} away from Diamond. `}
        {`Time on the puzzles: ${minutes(run.ms)}.`}
        {!perfect && before !== null ? (right > before ? ` Your best so far, up from ${before}.` : ` Your best is ${before}.`) : ""}
      </p>
      {!saved && <p role="alert" style={{ color: "#fecaca", margin: "0 0 1rem", lineHeight: 1.5 }}>This run could not be saved yet: this browser&apos;s storage is full or blocked. Keep this page open, make some room, and save it then. <button style={{ ...QUIET, padding: "0.4rem 0.8rem", marginTop: "0.5rem" }} onClick={onSave}>Save it now</button></p>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem" }}>
        {run.slips.length > 0 && <button style={PRIMARY} onClick={onStudy}>Study {run.slips.length === 1 ? "that one" : `those ${run.slips.length}`}</button>}
        {!perfect && <button style={QUIET} onClick={onAgain}>Run it again</button>}
        {perfect && <Link href="/app/training" style={{ ...PRIMARY, textDecoration: "none" }}>Back to training</Link>}
      </div>
    </div>
  );
}

// ── The run ─────────────────────────────────────────────────────────────────

/** The right move at this place in the solution, the way players write it. */
function rightMove(p: WoodpeckerPuzzle, index: number): string {
  try {
    const c = new Chess(p.fen);
    const play = (uci: string) => c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    p.solution.slice(0, index).forEach(play);
    const [number, dots] = [c.moveNumber(), c.turn() === "w" ? "." : "..."];
    return `${number}${dots} ${play(p.solution[index]).san}`;
  } catch {
    return "";
  }
}

type Phase = "playing" | "right" | "slip" | "broken" | "paused";

function RunScreen({ set, first, onLast, onOver, onStartOver, onLeave, onEnded }: {
  set: WoodpeckerSet; first: Run; /** the last puzzle is done */ onLast: (run: Run) => void; /** and its result was seen */ onOver: () => void;
  onStartOver: () => void; onLeave: () => void; /** the break was too long, or another tab has the run */ onEnded: () => void;
}) {
  const byId = useMemo(() => new Map(set.puzzles.map((p) => [p.id, p])), [set]);
  const [run, setRun] = useState(first);
  const [at, setAt] = useState(first.at); // the puzzle on the board; the run is one ahead once it is done
  const [phase, setPhase] = useState<Phase>("playing");
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [stoppedAt, setStoppedAt] = useState<number | null>(null);
  const [said, setSaid] = useState("");
  const [pausing, setPausing] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const done = useRef(false); // the first result of a puzzle counts
  const step = useRef(0); // how far the player got in the solution
  const waitsSince = useRef(0);
  const countFrom = useRef(first.at); // time-outs before the last "Go on" don't count: the player is there
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const puzzle = byId.get(run.order[at])!;
  const total = run.order.length;

  const keep = useCallback((next: Run) => { setRun(next); setSaveFailed(!saveRun(next)); }, []);
  const stop = useCallback((at: "broken" | "paused") => { waitsSince.current = performance.now(); setPausing(false); setPhase(at); }, []);

  // On the board: from here on a reload costs this puzzle.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    keep({ ...first, lastAt: Date.now(), open: true });
    recordActivityToday();
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [first, keep]);

  const show = useCallback((from: Run) => {
    done.current = false;
    step.current = 0;
    keep({ ...from, lastAt: Date.now(), open: true });
    setAt(from.at);
    setSaid("");
    setStoppedAt(null);
    setStartedAt(Date.now());
    setPhase("playing");
  }, [keep]);

  const pausingRef = useRef(false);
  useEffect(() => { pausingRef.current = pausing; }, [pausing]);

  const settle = useCallback((result: "right" | Slip, played?: string[]) => {
    if (done.current) return;
    done.current = true;
    const now = Date.now();
    const ms = Math.min(now - startedAt, MASTERY_MS); // more is time that nobody was looking, like a laptop asleep
    if (waitedTooLong(run, now) || (!saveFailed && !isCurrent(run))) { onEnded(); return; }
    const how = result === "right" && ms >= MASTERY_MS ? "slow" : result;
    const next = answer({ ...run, at }, how, ms, how === "missed" ? played : undefined, now);
    keep(next);
    if (isOver(next)) onLast(next);
    setStoppedAt(now);
    setSaid(how === "right" ? seconds(ms) : `${how === "slow" ? "Too slow." : "Wrong."} It was ${rightMove(puzzle, step.current)}.`);
    const firstSlip = how !== "right" && next.slips.length === 1;
    const lastOnes = next.order.slice(Math.max(countFrom.current, next.at - NOBODY_THERE), next.at);
    const nobody = how === "slow" && (document.hidden || (lastOnes.length === NOBODY_THERE && lastOnes.every((id) => next.slips.some((s) => s.id === id && s.how === "slow"))));
    setPhase(how === "right" ? "right" : "slip");
    timer.current = setTimeout(() => {
      if (isOver(next)) onOver();
      else if (firstSlip) stop("broken");
      else if (pausingRef.current || nobody) stop("paused");
      else show(next);
    }, how === "right" ? RIGHT_MS : WRONG_MS);
  }, [run, at, startedAt, puzzle, saveFailed, keep, show, stop, onLast, onOver, onEnded]);

  // Time's up.
  const settleRef = useRef(settle);
  useEffect(() => { settleRef.current = settle; }, [settle]);
  useEffect(() => {
    if (phase !== "playing") return;
    const id = setTimeout(() => settleRef.current("slow"), Math.max(0, startedAt + MASTERY_MS - Date.now()));
    return () => clearTimeout(id);
  }, [phase, startedAt]);

  const goOn = () => { if (waitedTooLong(run) || (!saveFailed && !isCurrent(run))) onEnded(); else { countFrom.current = run.at; show(run); } };

  const right = score(run);
  const waits = phase === "broken" || phase === "paused";
  return (
    <div style={{ maxWidth: "1100px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "0.9rem" }}>
      {saveFailed && (
        <div role="alert" style={{ backgroundColor: "#2a1215", border: "1px solid #ef4444", borderRadius: "10px", padding: "0.7rem 1rem", color: "#fecaca", fontSize: "0.92rem", lineHeight: 1.5 }}>
          This run isn&apos;t being saved: this browser&apos;s storage is full or blocked. Keep this page open.
        </div>
      )}
      <div style={{ backgroundColor: "#13132b", border: `1px solid ${isPerfect(run) ? "#155e75" : "#2e3a5c"}`, borderRadius: "12px", padding: "0.8rem 0 1rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.6rem", padding: "0 0.9rem 0.5rem" }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ color: "#e2e8f0", fontWeight: 800, fontSize: "0.98rem", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
              {Math.min(at + 1, total)} of {total}
              <span style={{ marginLeft: "0.6rem", color: isPerfect(run) ? "#67e8f9" : "#94a3b8", fontWeight: 600 }}>
                {isPerfect(run) ? "💎 perfect" : plural(run.slips.length, "slip")}
              </span>
            </div>
            <div aria-live="polite" style={{ minHeight: "1.3em", fontSize: "0.88rem", fontWeight: 600, color: phase === "right" ? "#4ade80" : "#fca5a5" }}>{said}</div>
          </div>
          {!waits && (
            <div style={{ display: "flex", alignItems: "center", gap: "0.7rem", flexShrink: 0 }}>
              <Stopwatch key={startedAt} startedAt={startedAt} stoppedAt={stoppedAt} untimed={false} />
              <button aria-pressed={pausing} style={{ ...QUIET, padding: "0.5rem 0.8rem", fontSize: "0.88rem", ...(pausing && { borderColor: "#fbbf24", color: "#fbbf24" }) }} onClick={() => setPausing((p) => !p)}>
                {pausing ? "Pausing" : "Pause"}
              </button>
            </div>
          )}
        </div>
        <div style={{ height: "4px", backgroundColor: "#0a0a14", marginBottom: "0.8rem" }}>
          <div style={{ height: "100%", width: `${(run.at / total) * 100}%`, backgroundColor: isPerfect(run) ? "#67e8f9" : "#4ade80", transition: "width 0.3s" }} />
        </div>
        {waits ? (
          <div style={{ padding: "0.4rem 1.2rem 0.4rem" }}>
            <h1 style={H1}>{phase === "broken" ? "No Diamond this time" : "Paused"}</h1>
            <p style={{ ...TEXT, marginBottom: "1rem" }}>
              {phase === "broken"
                ? `${right} right before the first slip. You can go on for your score, or start over in a new order.`
                : `${plural(right, "puzzle")} right so far. The run waits for an hour.`}
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem" }} onClickCapture={(e) => { if (performance.now() - waitsSince.current < TOO_SOON_MS) e.stopPropagation(); }}>
              <button style={PRIMARY} onClick={goOn}>Go on</button>
              {!isPerfect(run) && <button style={QUIET} onClick={onStartOver}>Start over</button>}
              <button style={QUIET} onClick={onLeave}>Leave</button>
            </div>
          </div>
        ) : (
          // Nothing moves any more once the time is up.
          <div style={{ pointerEvents: phase === "playing" ? "auto" : "none" }}>
          <TacticBoard
            key={`${run.startedAt}_${at}`}
            puzzleData={{ fen: puzzle.fen, solution: puzzle.solution, rating: puzzle.rating, theme: puzzle.theme }}
            onResult={(correct, opts) => settle(correct ? "right" : "missed", opts?.played)}
            onAdvance={() => {}}
            onRetry={() => {}}
            onStep={(index) => { step.current = index; }}
            prompt=""
            bare
          />
          </div>
        )}
      </div>
      {pausing && !waits && <p style={{ ...TEXT, fontSize: "0.88rem" }}>The run stops after this puzzle.</p>}
    </div>
  );
}
