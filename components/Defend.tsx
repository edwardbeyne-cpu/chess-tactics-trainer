"use client";

/** Defend: seeing what the opponent is up to, and not blundering. The overview, and the way into a round. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { DefendRoundScreen, DefendStudyScreen } from "@/components/DefendPractice";
import { Fact, NotLoaded, percent } from "@/components/Drills";
import MissedCard, { inDays, MissedResult } from "@/components/MissedCard";
import { CARD, H1, PRIMARY, TEXT } from "@/components/MomentPractice";
import { byKind, DEFEND_ROUND, EXERCISES, exerciseOf, isPlayable, KIND_ANSWER, loadPositions, type Exercise, type Pool, type Position } from "@/lib/defend";
import { DRILLS_KEY, loadDrills, type DrillLog } from "@/lib/drill-log";
import { drillStats, type DrillStats } from "@/lib/drills";
import { studyOrder } from "@/lib/study-log";
import { sync } from "@/lib/sync/client";
import { daysUntil, loadStore, MISSED_WAIT_DAYS, playerLevel } from "@/lib/woodpecker";

interface Data {
  drills: DrillLog;
  stats: Map<string, DrillStats>;
  /** The puzzles of the training sets. */
  busy: Set<string>;
  level: number;
}

function takeData(): Data {
  const drills = loadDrills();
  return { drills, stats: drillStats(drills), busy: new Set(loadStore().sets.flatMap((s) => s.puzzles.map((p) => p.id))), level: playerLevel() };
}

type Mode = "new" | "missed" | "study";

interface Open {
  /** A new number for every round, so each starts fresh. */
  key: number;
  exercise: Exercise;
  mode: Mode;
  pool: Pool;
  data: Data;
  /** What to study. */
  items: Array<{ position: Position; misses: number }>;
}

/** In the address while a round is open, so that Back leads to the overview. */
const IN_ROUND = "round";

export default function Defend() {
  const inRound = exerciseOf(useSearchParams().get(IN_ROUND));
  const opened = useRef(false); // a round was started here
  const [data, setData] = useState<Data | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [result, setResult] = useState<{ id: string; text: string } | null>(null);

  const refresh = useCallback(() => setData(takeData()), []);
  useEffect(() => {
    // Saved data only exists in the browser, so it is read after mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refresh();
    const onStorage = (e: StorageEvent) => { if (e.key === DRILLS_KEY || e.key === null) refresh(); }; // another tab
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refresh); // a new day may have started
    const stopSync = sync.onApplied(refresh); // practiced on another device
    return () => { window.removeEventListener("storage", onStorage); window.removeEventListener("focus", refresh); stopSync(); };
  }, [refresh]);

  /** Reads again first: at midnight the ones that waited have become ready. */
  const start = useCallback((exercise: Exercise, mode: Mode, pool: Pool) => {
    const latest = takeData();
    const waiting = (latest.stats.get(exercise.id)?.missed ?? []).filter((m) => daysUntil(m.dueAt) > 0);
    const items = mode !== "study" ? [] : studyOrder(waiting).flatMap((m) => {
      const position = pool.get(m.id);
      return position && isPlayable(position) ? [{ position, misses: m.misses }] : [];
    });
    setData(latest);
    setResult(null);
    if (mode === "study" && items.length === 0) return;
    setOpen({ key: Date.now(), exercise, mode, pool, data: latest, items });
    if (!opened.current) window.history.pushState(null, "", `?${IN_ROUND}=${exercise.id}`);
    opened.current = true;
    window.scrollTo({ top: 0 });
  }, []);
  const close = useCallback(() => {
    opened.current = false;
    setOpen(null);
    refresh();
    window.scrollTo({ top: 0 });
  }, [refresh]);
  /** Closes first, or a double click would go back twice. */
  const leave = useCallback(() => { close(); window.history.back(); }, [close]);

  useEffect(() => {
    // The browser's Back button, or "Defend" in the menu.
    if (!inRound && opened.current) close();
    // Reloaded, or an old address: there is no round behind it any more. Every finished position is saved.
    if (inRound && !opened.current) window.history.replaceState(null, "", window.location.pathname);
  }, [inRound, close]);

  if (!data) return <div style={{ minHeight: "60vh", display: "grid", placeItems: "center", color: "#94a3b8" }}>Loading…</div>;
  if (open && inRound) {
    const { exercise, pool } = open;
    if (open.mode === "study") {
      return <DefendStudyScreen key={open.key} exercise={exercise} items={open.items} onDone={(n) => {
        leave();
        if (n > 0) setResult({ id: exercise.id, text: `You studied ${n === 1 ? "one position" : `${n} positions`}. Try ${n === 1 ? "it" : "them"} for real ${inDays(MISSED_WAIT_DAYS)}.` });
      }} />;
    }
    return (
      <DefendRoundScreen
        key={open.key} exercise={exercise} pool={pool} busy={open.data.busy} level={open.data.level} onlyMissed={open.mode === "missed"}
        onAgain={() => start(exercise, "new", pool)} onStudy={() => start(exercise, "study", pool)} onExit={leave}
      />
    );
  }
  return (
    <div style={{ maxWidth: "960px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "1.1rem" }}>
      <div>
        <h1 style={H1}>Defend</h1>
        <p style={TEXT}>Most games are lost by a blunder. Practice asking what your opponent is up to before you move. There is no time limit.</p>
      </div>
      <MissedResult text={result?.text ?? null} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 380px), 1fr))", gap: "1.1rem", alignItems: "start" }}>
        {EXERCISES.map((e) => <ExerciseCard key={e.id} exercise={e} data={data} onStart={start} />)}
      </div>
    </div>
  );
}

function ExerciseCard({ exercise, data, onStart }: { exercise: Exercise; data: Data; onStart: (exercise: Exercise, mode: Mode, pool: Pool) => void }) {
  const [pool, setPool] = useState<Pool | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    loadPositions(exercise).then(setPool).catch(() => setFailed(true));
  }, [exercise]);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(load, [load]);

  const stats = data.stats.get(exercise.id);
  // A position that is no longer in the collection can't be shown again.
  const missed = (stats?.missed ?? []).filter((m) => !pool || pool.has(m.id));
  const kinds = useMemo(() => (pool && exercise.kinds.length > 1 ? byKind(data.drills, pool) : []), [pool, exercise, data.drills]);
  return (
    <section aria-label={exercise.name} style={{ display: "flex", flexDirection: "column", gap: "0.8rem" }}>
      <div style={{ ...CARD, padding: "1.3rem" }}>
        <h2 style={{ ...H1, fontSize: "1.25rem" }}>{exercise.name}</h2>
        <p style={{ ...TEXT, color: "#cbd5e1" }}>{exercise.what}</p>
        <p style={{ ...TEXT, marginTop: "0.5rem" }}>{exercise.how}</p>
        {stats && (
          <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(80px, 1fr))", gap: "0.8rem", margin: "1rem 0 0" }}>
            <Fact label="Your rating" value={String(stats.rating)} note={stats.rating === stats.startRating ? undefined : `started at ${stats.startRating}`} />
            <Fact label="Both right" value={percent(stats.recent.clean, stats.recent.tried)} note={`of the last ${stats.recent.tried}`} />
            <Fact label="Positions" value={String(stats.tried)} />
          </dl>
        )}
        {kinds.some((k) => k.tried > 0) && (
          <div style={{ marginTop: "1rem" }}>
            <div style={{ color: "#94a3b8", fontSize: "0.82rem", marginBottom: "0.3rem" }}>Seen and played right, on the first try</div>
            {kinds.map((k) => (
              <div key={k.kind} style={{ display: "flex", justifyContent: "space-between", gap: "1rem", color: "#e2e8f0", fontSize: "0.92rem", lineHeight: 1.7 }}>
                <span>{KIND_ANSWER[k.kind]}</span>
                <span style={{ color: k.tried ? "#e2e8f0" : "#7c8aa0", fontWeight: 700, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{k.tried ? `${k.clean} of ${k.tried}` : "none yet"}</span>
              </div>
            ))}
          </div>
        )}
        {!failed && (
          <button disabled={!pool} aria-label={`${exercise.name} Start ${DEFEND_ROUND} positions`} style={{ ...PRIMARY, marginTop: "1.2rem", opacity: pool ? 1 : 0.55 }} onClick={() => pool && onStart(exercise, "new", pool)}>
            Start {DEFEND_ROUND} positions
          </button>
        )}
      </div>
      {failed && <NotLoaded what="positions" onAgain={load} />}
      {pool && (
        <MissedCard
          items={missed.map((m) => ({ key: m.id, label: `Rated ${m.rating}`, misses: m.misses, dueAt: m.dueAt }))}
          back={stats?.gotBack ?? 0} how="get everything right" onTry={() => onStart(exercise, "missed", pool)} onStudy={() => onStart(exercise, "study", pool)}
        />
      )}
    </section>
  );
}
