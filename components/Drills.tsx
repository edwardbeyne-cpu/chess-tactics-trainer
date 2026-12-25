"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { TacticBoard } from "@/components/TacticBoard";
import Explain from "@/components/Explain";
import MissedCard, { inDays, MissedResult, type MissedItem } from "@/components/MissedCard";
import StockfishAnalysis from "@/components/StockfishAnalysis";
import StudyMissed, { type StudyItem } from "@/components/StudyMissed";
import { seconds, Stopwatch } from "@/components/Stopwatch";
import { getAnalysisState, loadAnalysis, subscribeAnalysis, type AnalysisState } from "@/lib/analysis-runner";
import { loadDrills, recordDrill, type DrillLog } from "@/lib/drill-log";
import {
  DRILL_GROUPS, ROUND_SIZE,
  afterResult, afterSkip, drillStats, drillType, findings, fitting, loadPool, loadTags, newRound, nextInRound, readyMissed, recommend, toSolve,
  type DrillPuzzle, type DrillStats, type DrillType, type Evidence, type Findings, type Pool, type Recommendation, type Round, type Tags,
} from "@/lib/drills";
import { getUsername } from "@/lib/profile";
import { sync } from "@/lib/sync/client";
import { rememberStudied, rememberTried, studyOrder, triedMoves } from "@/lib/study-log";
import { daysUntil, loadStore, MISSED_WAIT_DAYS, playerLevel, type WoodpeckerStore } from "@/lib/woodpecker";

const CARD: React.CSSProperties = {
  backgroundColor: "#13132b", border: "1px solid #2e3a5c", borderRadius: "12px", padding: "1rem 1.1rem",
};
const PRIMARY: React.CSSProperties = {
  display: "inline-block", backgroundColor: "#4ade80", color: "#0f0f1a", border: "none", borderRadius: "10px",
  padding: "0.8rem 1.5rem", fontWeight: 800, fontSize: "1rem", textDecoration: "none", cursor: "pointer",
};
const QUIET: React.CSSProperties = {
  display: "inline-block", backgroundColor: "transparent", color: "#cbd5e1", border: "1px solid #3a4a6a", borderRadius: "8px",
  padding: "0.55rem 0.95rem", fontSize: "0.88rem", fontWeight: 600, textDecoration: "none", cursor: "pointer",
};
const H1: React.CSSProperties = { color: "#e2e8f0", fontSize: "1.45rem", fontWeight: 800, margin: "0 0 0.35rem", lineHeight: 1.25 };
const TEXT: React.CSSProperties = { color: "#94a3b8", lineHeight: 1.55, margin: 0 };

export const percent = (part: number, whole: number) => `${Math.round((part / whole) * 100)}%`;
const linkTo = (type: DrillType) => `/app/drills?type=${type.id}`;

interface Data {
  tags: Tags;
  store: WoodpeckerStore;
  drills: DrillLog;
  stats: Map<string, DrillStats>;
  found: Findings;
  gameCount: number | null;
  level: number;
}

function takeData(tags: Tags): Data {
  const analysis = loadAnalysis(getUsername() ?? "");
  const store = loadStore();
  const drills = loadDrills();
  return {
    tags, store, drills, stats: drillStats(drills), found: findings(analysis, store, tags),
    gameCount: analysis?.gameCount ?? null, level: playerLevel(),
  };
}

export default function Drills() {
  const type = drillType(useSearchParams().get("type"));
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    loadTags().then((tags) => setData(takeData(tags))).catch(() => setFailed(true));
  }, []);
  const refresh = useCallback(() => setData((d) => d && takeData(d.tags)), []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const stopAnalysis = subscribeAnalysis((s) => { if (s.phase !== "checking") refresh(); });
    const stopSync = sync.onApplied(refresh); // drilled on another device
    return () => { stopAnalysis(); stopSync(); };
  }, [load, refresh]);
  // Leaving a round early, too, has to show what was drilled in it.
  const shown = type?.id;
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { refresh(); }, [shown, refresh]);

  if (failed) return <NotLoaded onAgain={load} />;
  if (!data) return <div style={{ minHeight: "60vh", display: "grid", placeItems: "center", color: "#94a3b8" }}>Loading…</div>;
  return type
    ? <Drill key={type.id} type={type} data={data} onChange={refresh} />
    : <Overview data={data} />;
}

export function NotLoaded({ onAgain, what = "puzzles" }: { onAgain: () => void; what?: string }) {
  return (
    <div style={{ ...CARD, maxWidth: "480px", margin: "2rem auto 0" }}>
      <p style={{ ...TEXT, marginBottom: "1rem" }}>The {what} couldn&apos;t be loaded. Check your connection.</p>
      <button style={PRIMARY} onClick={onAgain}>Try again</button>
    </div>
  );
}

// ── Overview ────────────────────────────────────────────────────────────────

/** Why a type is worth drilling, in the player's own numbers. */
function reasons(e: Evidence, all: Findings, gameCount: number | null, recommending = false): string[] {
  const out: string[] = [];
  if (e.games && e.games.missed > 0) {
    const what = e.games.mates ? (e.games.tried === 1 ? "checkmate" : "checkmates") : e.games.tried === 1 ? "chance" : "chances";
    out.push(`You missed ${e.games.missed} of ${e.games.tried} ${what} in your last ${gameCount === 1 ? "game" : `${gameCount ?? ""} games`}.`);
  }
  if (e.sets && e.sets.tried >= 6 && e.sets.missed > 0) {
    const right = (t: { tried: number; missed: number }) => (t.tried - t.missed) / t.tried;
    // As a reason to drill something, only when it goes worse than the rest.
    if (!recommending || right(e.sets) < right(all.setsAll)) {
      out.push(`In your sets you got ${percent(right(e.sets), 1)} of these right on the first try. Your average for all puzzles is ${percent(right(all.setsAll), 1)}.`);
    }
  }
  if (e.drills) out.push(`Your drill rating for this is ${e.drills.rating}. Your other drills average ${e.drills.others}.`);
  return out;
}

/** Said when nothing points to a weak spot. */
function noWeakSpot(run: AnalysisState["phase"], checked: boolean): string {
  if (checked) return "Your games and sets don't show a weak spot yet. Forks come up a lot, so they are a good start.";
  if (run === "empty") return "There are no Chess.com games to learn from yet. Forks come up a lot, so they are a good start.";
  if (run === "failed") return "Your games couldn't be checked just now. Forks come up a lot, so they are a good start.";
  return "Your games are still being checked. After that, this shows which tactics you miss most.";
}

function Overview({ data }: { data: Data }) {
  const { found, stats, gameCount } = data;
  const best = useMemo(() => recommend(found, stats), [found, stats]);
  const picked = new Map(best.map((r, i) => [r.type.id, i + 1]));
  return (
    <div style={{ maxWidth: "960px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "1.1rem" }}>
      <div>
        <h1 style={H1}>Drills</h1>
        <p style={TEXT}>One tactic at a time, over and over. Drills don&apos;t change your training sets.</p>
      </div>

      {best.length > 0 ? (
        <Recommended best={best} data={data} />
      ) : (
        <div style={{ ...CARD, borderColor: "#4ade80" }}>
          <div style={{ color: "#e2e8f0", fontWeight: 800, fontSize: "1.1rem", marginBottom: "0.3rem" }}>Start with forks</div>
          <p style={{ ...TEXT, marginBottom: "0.9rem" }}>
            {noWeakSpot(getAnalysisState().phase, gameCount !== null)}
          </p>
          <Link href={linkTo(drillType("fork")!)} style={PRIMARY}>Drill forks</Link>
        </div>
      )}

      <MissedByType stats={stats} />

      {DRILL_GROUPS.map((group) => (
        <section key={group.name}>
          <h2 style={{ color: "#e2e8f0", fontSize: "1.02rem", fontWeight: 800, margin: "0.4rem 0 0.6rem" }}>{group.name}</h2>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 210px), 1fr))", gap: "0.6rem" }}>
            {group.types.map((t) => <TypeCard key={t.id} type={t} stats={stats.get(t.id)} evidence={found.byType.get(t.id)!} rank={picked.get(t.id)} />)}
          </div>
        </section>
      ))}
    </div>
  );
}

/** Where missed puzzles are waiting, the ones that are ready first. */
function MissedByType({ stats }: { stats: Map<string, DrillStats> }) {
  const list = [...stats].flatMap(([id, s]) => {
    const type = drillType(id);
    return type && s.missed.length > 0 ? [{ type, all: s.missed.length, ready: readyMissed(s).length, next: s.missed[0].dueAt }] : [];
  }).sort((a, b) => b.ready - a.ready || a.next - b.next || b.all - a.all);
  if (list.length === 0) return null;
  return (
    <section aria-label="Missed puzzles" style={CARD}>
      <h2 style={{ color: "#e2e8f0", fontSize: "1rem", fontWeight: 800, margin: "0 0 0.2rem" }}>Missed</h2>
      <p style={{ ...TEXT, fontSize: "0.88rem" }}>Study them any time. Each one can be tried again after {MISSED_WAIT_DAYS} days.</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", marginTop: "0.8rem" }}>
        {list.map((m) => (
          <Link key={m.type.id} href={linkTo(m.type)} style={{ ...QUIET, borderColor: m.ready > 0 ? "#b45309" : "#3a4a6a", color: "#e2e8f0" }}>
            {m.type.name}{" "}
            <span style={{ color: m.ready > 0 ? "#fbbf24" : "#94a3b8", fontWeight: 400 }}>
              {m.ready > 0 ? `${m.ready} of ${m.all} ready` : `${m.all}, ready ${inDays(daysUntil(m.next))}`}
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function Recommended({ best, data }: { best: Recommendation[]; data: Data }) {
  const [top, ...rest] = best;
  return (
    <div style={{ ...CARD, borderColor: "#fbbf24", padding: "1.2rem 1.3rem" }}>
      <div style={{ color: "#fbbf24", fontWeight: 700, fontSize: "0.88rem", marginBottom: "0.25rem" }}>Recommended for you</div>
      <h2 style={{ ...H1, fontSize: "1.35rem" }}>{top.type.name}</h2>
      {reasons(top, data.found, data.gameCount, true).map((r) => <p key={r} style={{ ...TEXT, color: "#cbd5e1" }}>{r}</p>)}
      <div style={{ marginTop: "0.9rem" }}><Link href={linkTo(top.type)} style={PRIMARY}>Drill this</Link></div>
      {rest.length > 0 && (
        <div style={{ marginTop: "1.1rem", paddingTop: "0.9rem", borderTop: "1px solid #2e3a5c", display: "grid", gap: "0.7rem" }}>
          {rest.map((r) => (
            <div key={r.type.id} style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "0.4rem 1rem" }}>
              <div style={{ flex: "1 1 240px" }}>
                <div style={{ color: "#e2e8f0", fontWeight: 700 }}>{r.type.name}</div>
                <div style={{ color: "#94a3b8", fontSize: "0.88rem", lineHeight: 1.5 }}>{reasons(r, data.found, data.gameCount, true).join(" ")}</div>
              </div>
              <Link href={linkTo(r.type)} style={QUIET} aria-label={`Drill ${r.type.name}`}>Drill</Link>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TypeCard({ type, stats, evidence, rank }: { type: DrillType; stats?: DrillStats; evidence: Evidence; rank?: number }) {
  const missed = evidence.games?.missed ?? 0;
  return (
    <Link href={linkTo(type)} style={{ ...CARD, padding: "0.8rem 0.95rem", borderColor: rank ? "#fbbf24" : "#2e3a5c", textDecoration: "none", display: "flex", flexDirection: "column", gap: "0.25rem" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem", alignItems: "baseline" }}>
        <span style={{ color: "#e2e8f0", fontWeight: 700 }}>{type.name}</span>
        {stats && <span title="Your rating for this tactic" style={{ color: "#4ade80", fontWeight: 700, fontSize: "0.92rem", fontVariantNumeric: "tabular-nums" }}>{stats.rating}</span>}
      </div>
      <span style={{ color: "#94a3b8", fontSize: "0.84rem", lineHeight: 1.45, flex: 1 }}>{type.what}</span>
      <span style={{ fontSize: "0.8rem", color: missed >= 2 ? "#fbbf24" : "#7c8aa0" }}>
        {stats ? `${stats.recent.clean} of the last ${stats.recent.tried} right on the first try`
          : missed >= 2 ? `Missed ${missed} in your games` : "Not drilled yet"}
      </span>
    </Link>
  );
}

// ── One type ────────────────────────────────────────────────────────────────

function Drill({ type, data, onChange }: { type: DrillType; data: Data; onChange: () => void }) {
  const [pool, setPool] = useState<Pool | null>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState<Round | null>(null);
  const [puzzle, setPuzzle] = useState<DrillPuzzle | null>(null);
  const [served, setServed] = useState(0); // a new board for every puzzle
  const [study, setStudy] = useState<StudyItem[] | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const stats = data.stats.get(type.id);
  const busy = useMemo(() => new Set(data.store.sets.flatMap((s) => s.puzzles.map((p) => p.id))), [data.store]);

  const load = useCallback(() => {
    setFailed(false);
    loadPool(type.id).then(setPool).catch(() => setFailed(true));
  }, [type.id]);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(load, [load]);

  const serve = useCallback((r: Round) => {
    if (!pool) return;
    const drills = loadDrills();
    const rating = drillStats(drills).get(type.id)?.rating ?? data.level;
    let next = r;
    let p = nextInRound(next, pool, rating, busy, drills);
    // A puzzle the board can't set up would stop the round, so pass over it.
    while (p && !toSolve(p)) { next = afterSkip(next, p.id); p = nextInRound(next, pool, rating, busy, drills); }
    setRound(next);
    setPuzzle(p);
    setServed((n) => n + 1);
    if (!p) onChange();
  }, [type.id, data.level, pool, busy, onChange]);

  const start = useCallback((onlyMissed: boolean) => {
    if (!pool) return;
    const now = drillStats(loadDrills()).get(type.id);
    setResult(null);
    serve(newRound(type.id, now, data.level, pool, onlyMissed));
    window.scrollTo({ top: 0 });
  }, [serve, type.id, data.level, pool]);

  /** Those still waiting: one that is ready gets its real try first. */
  const startStudy = useCallback(() => {
    const tried = triedMoves();
    const now = drillStats(loadDrills()).get(type.id);
    setResult(null);
    onChange(); // a page left open overnight: some may be ready by now
    setStudy(studyOrder((now?.missed ?? []).filter((m) => daysUntil(m.dueAt) > 0)).flatMap((m) => {
      const p = pool?.get(m.id);
      const board = p && toSolve(p);
      return board ? [{ key: m.id, label: `Rated ${m.rating}`, ...board, rating: m.rating, theme: type.id, misses: m.misses, tried: tried.get(m.id) }] : [];
    }));
    window.scrollTo({ top: 0 });
  }, [pool, type.id, onChange]);
  const seen = useCallback((item: StudyItem) => rememberStudied(item.key), []);
  const stopStudy = useCallback((n: number) => {
    setStudy(null);
    if (n > 0) setResult(`You studied ${n === 1 ? "one puzzle" : `${n} puzzles`}. Try ${n === 1 ? "it" : "them"} for real ${inDays(MISSED_WAIT_DAYS)}.`);
    onChange();
    window.scrollTo({ top: 0 });
  }, [onChange]);

  const record = useCallback((p: DrillPuzzle, clean: boolean, ms: number) => {
    setSaveFailed(!recordDrill({ type: type.id, id: p.id, rating: p.rating, clean, ms, level: data.level }));
    setRound((r) => r && afterResult(r, p.id, clean, ms));
  }, [type.id, data.level]);

  if (study && study.length > 0) return <StudyMissed items={study} onSeen={seen} onDone={stopStudy} />;

  const playing = round !== null && puzzle !== null;
  const waiting = (stats?.missed ?? []).filter((m) => daysUntil(m.dueAt) > 0).length;
  const missed: MissedItem[] = (stats?.missed ?? []).map((m) => ({ key: m.id, label: `Rated ${m.rating}`, misses: m.misses, dueAt: m.dueAt }));
  return (
    <div style={{ maxWidth: "1100px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "0.9rem" }}>
      <Link href="/app/drills" style={{ color: "#93c5fd", fontSize: "0.9rem", textDecoration: "none", alignSelf: "flex-start" }}>← All drills</Link>
      {!playing && <MissedResult text={result} />}
      {saveFailed && (
        <div role="alert" style={{ backgroundColor: "#2a1215", border: "1px solid #ef4444", borderRadius: "10px", padding: "0.8rem 1rem", color: "#fecaca", fontSize: "0.92rem", lineHeight: 1.5 }}>
          This drill isn&apos;t being saved: this browser&apos;s storage is full or blocked. You can go on, but the results won&apos;t count.
        </div>
      )}
      {failed ? <NotLoaded onAgain={load} />
        : !round ? <Intro type={type} data={data} stats={stats} supply={pool && fitting(pool, stats?.rating ?? data.level)} onStart={() => start(false)} />
        : puzzle ? <Playing key={served} type={type} round={round} puzzle={puzzle} onResult={record} onNext={() => serve(round)} onSkip={() => serve(afterSkip(round, puzzle.id))} />
        : <Finished type={type} round={round} stats={stats} waiting={waiting} onStudy={startStudy} onAgain={() => start(false)} />}
      {!failed && pool && !playing && (
        <MissedCard items={missed} back={stats?.gotBack ?? 0} how="solve it on the first try" onTry={() => start(true)} onStudy={startStudy} />
      )}
    </div>
  );
}

function Intro({ type, data, stats, supply, onStart }: {
  type: DrillType; data: Data; stats?: DrillStats; /** how many fit the rating; null while loading */ supply: number | null; onStart: () => void;
}) {
  const why = reasons(data.found.byType.get(type.id)!, data.found, data.gameCount);
  return (
    <div style={{ ...CARD, padding: "1.4rem 1.4rem" }}>
      <h1 style={H1}>{type.name}</h1>
      <p style={{ ...TEXT, color: "#cbd5e1", fontSize: "1.02rem" }}>{type.what}</p>
      <div style={{ margin: "1rem 0", padding: "0.8rem 1rem", backgroundColor: "#0d1621", border: "1px solid #2e3a5c", borderRadius: "10px" }}>
        <div style={{ color: "#4ade80", fontWeight: 700, fontSize: "0.88rem", marginBottom: "0.2rem" }}>How to spot it</div>
        <p style={{ ...TEXT, color: "#cbd5e1" }}>{type.spot}</p>
      </div>
      {why.map((r) => <p key={r} style={TEXT}>{r}</p>)}
      {stats && (
        <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: "0.8rem", margin: "1rem 0 0" }}>
          <Fact label="Your rating" value={String(stats.rating)} note={stats.rating === stats.startRating ? undefined : `started at ${stats.startRating}`} />
          <Fact label="Right on the first try" value={percent(stats.recent.clean, stats.recent.tried)} note={`of the last ${stats.recent.tried}`} />
          <Fact label="Usual time" value={stats.recent.medianMs === null ? "–" : seconds(stats.recent.medianMs)} />
          <Fact label="Puzzles drilled" value={String(stats.tried)} />
        </dl>
      )}
      <button disabled={supply === null} style={{ ...PRIMARY, marginTop: "1.2rem", opacity: supply === null ? 0.55 : 1 }} onClick={onStart}>Start {ROUND_SIZE} puzzles</button>
      <p style={{ ...TEXT, fontSize: "0.86rem", marginTop: "0.8rem" }}>
        A puzzle you miss goes on your Missed list, to study and to try again after {MISSED_WAIT_DAYS} days.
        {supply !== null && supply < 3 * ROUND_SIZE ? ` There are only ${supply} of these near your level, so they repeat after a few rounds.` : ""}
      </p>
    </div>
  );
}

export function Fact({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div>
      <dt style={{ color: "#94a3b8", fontSize: "0.82rem" }}>{label}</dt>
      <dd style={{ margin: 0, color: "#e2e8f0", fontSize: "1.3rem", fontWeight: 800, fontVariantNumeric: "tabular-nums" }}>{value}</dd>
      {note && <dd style={{ margin: 0, color: "#7c8aa0", fontSize: "0.8rem" }}>{note}</dd>}
    </div>
  );
}

/** One puzzle. A new copy of this is mounted for every puzzle served. */
function Playing({ type, round, puzzle, onResult, onNext, onSkip }: {
  type: DrillType; round: Round; puzzle: DrillPuzzle;
  onResult: (p: DrillPuzzle, clean: boolean, ms: number) => void; onNext: () => void; onSkip: () => void;
}) {
  const [board] = useState(() => toSolve(puzzle)!);
  const earlier = round.carry.includes(puzzle.id);
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [stoppedAt, setStoppedAt] = useState<number | null>(null);
  const [message, setMessage] = useState<{ good: boolean; text: string } | null>(null);
  const [studying, setStudying] = useState(false);
  const [explaining, setExplaining] = useState(false); // after a miss, in place of the board
  const [tried, setTried] = useState<string[] | undefined>();
  const scored = useRef(false); // the first result counts, the rest is practice
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const next = useRef(onNext);
  useEffect(() => { next.current = onNext; }, [onNext]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const stay = () => { if (timer.current) clearTimeout(timer.current); };

  function handleResult(correct: boolean, opts?: { usedHint?: boolean; played?: string[]; lookedUp?: boolean }) {
    const ms = Date.now() - startedAt;
    const usedHint = !!opts?.usedHint;
    setStoppedAt(Date.now());
    if (opts?.played) { setTried(opts.played); rememberTried(puzzle.id, opts.played); }
    if (scored.current) {
      setMessage({ good: correct, text: correct || usedHint ? `That's it. It counts once you solve it ${inDays(MISSED_WAIT_DAYS)}.` : opts?.played ? "Not that one either." : "Time's up." });
    } else {
      scored.current = true;
      onResult(puzzle, correct && !usedHint, ms);
      setMessage(correct && !usedHint ? { good: true, text: earlier ? `${seconds(ms)}. You got it back.` : `${seconds(ms)}. Right first time.` }
        : { good: false, text: `${usedHint ? "Solved with a hint, so it counts as missed." : opts?.lookedUp ? "You looked it up, so it counts as missed." : !opts?.played ? "Time's up, so it counts as missed." : earlier ? "Missed again." : "Missed."} Try it again ${inDays(MISSED_WAIT_DAYS)}.` });
    }
    stay();
    if (correct) timer.current = setTimeout(() => next.current(), 900);
    else setExplaining(true);
  }

  function study() {
    if (!scored.current) handleResult(false, { lookedUp: true }); // the panel shows the answer
    stay();
    setStudying(true);
  }

  const done = round.first.length;
  const counted = round.first.some((f) => f.id === puzzle.id);
  return (
    <>
      <style>{`@media (max-width: 760px) { .drill-status { min-height: 2.8em; } }`}</style>
      <div style={{ ...CARD, padding: "0.8rem 0 1rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.6rem", padding: "0 0.9rem 0.6rem" }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ color: earlier ? "#fbbf24" : "#e2e8f0", fontWeight: 800, fontSize: "0.98rem" }}>
              {type.name} · {counted ? done : done + 1} of {round.size}
            </div>
            {/* Room for two lines, so that the board stays where it is on a phone. */}
            <div aria-live="polite" className="drill-status" style={{ fontSize: "0.86rem", fontWeight: message ? 600 : 400, lineHeight: 1.4, color: message ? (message.good ? "#4ade80" : "#fca5a5") : "#94a3b8" }}>
              {message?.text ?? (earlier ? "You missed this one before" : "Find the best move")}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.7rem", flexShrink: 0 }}>
            <Stopwatch key={startedAt} startedAt={startedAt} stoppedAt={stoppedAt} untimed={false} />
            <button
              onClick={() => { stay(); if (scored.current) onNext(); else if (Date.now() - startedAt > 500) onSkip(); }}
              style={stoppedAt !== null ? { ...PRIMARY, padding: "0.55rem 1rem", fontSize: "0.9rem" } : QUIET}
            >
              {stoppedAt !== null ? "Next" : "Skip"}
            </button>
          </div>
        </div>
        {explaining ? (
          <Explain
            {...board} tried={tried} theme={type.id} onStudy={study}
            onTry={() => { setExplaining(false); setStartedAt(Date.now()); setStoppedAt(null); setMessage(null); }}
          />
        ) : (
          <TacticBoard
            puzzleData={{ ...board, rating: puzzle.rating, theme: type.id }}
            onResult={handleResult}
            onAdvance={() => next.current()}
            onRetry={() => {}}
            onCctUnlocked={() => setStartedAt(Date.now())}
            showAnalysis={studying}
            onAnalyzeClick={study}
            quiet
          />
        )}
      </div>
      {studying && (
        <StockfishAnalysis fen={board.fen} orientation={board.fen.includes(" b ") ? "black" : "white"} solution={board.solution} tried={tried} onClose={() => setStudying(false)} />
      )}
      <div style={{ height: "8px", backgroundColor: "#0a0a14", borderRadius: "999px", overflow: "hidden" }} role="progressbar" aria-label="Round" aria-valuenow={done} aria-valuemin={0} aria-valuemax={round.size}>
        <div style={{ height: "100%", width: percent(done, round.size), backgroundColor: "#4ade80", transition: "width 0.4s" }} />
      </div>
    </>
  );
}

function Finished({ type, round, stats, waiting, onStudy, onAgain }: {
  type: DrillType; round: Round; stats?: DrillStats; /** missed puzzles to study */ waiting: number; onStudy: () => void; onAgain: () => void;
}) {
  const missedNow = round.first.some((f) => !f.clean);
  const fresh = round.first.filter((f) => !f.earlier);
  const clean = fresh.filter((f) => f.clean);
  const earlier = round.first.filter((f) => f.earlier);
  const average = clean.length ? clean.reduce((n, f) => n + f.ms, 0) / clean.length : null;
  const now = stats?.rating ?? round.ratingBefore;
  const change = now - round.ratingBefore;
  return (
    <div style={{ ...CARD, backgroundColor: "#0d2218", borderColor: "#4ade80", padding: "1.4rem 1.4rem" }}>
      <h1 style={{ ...H1, color: "#4ade80" }}>Round done</h1>
      <p style={{ ...TEXT, color: "#cbd5e1" }}>
        {fresh.length > 0 && `${clean.length} of ${fresh.length} right on the first try${average === null ? "" : `, ${seconds(average)} on average`}. `}
        {earlier.length > 0 && `You got back ${earlier.filter((f) => f.clean).length} of ${earlier.length} you had missed before.`}
        {round.first.length === 0 && "No puzzle was played in this round."}
      </p>
      <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: "0.8rem", margin: "1rem 0 1.2rem" }}>
        <Fact label={`${type.name} rating`} value={String(now)} note={change === 0 ? "no change" : `${change > 0 ? "+" : "−"}${Math.abs(change)} this round`} />
        {stats && <Fact label="Since you started" value={`${stats.rating - stats.startRating >= 0 ? "+" : "−"}${Math.abs(stats.rating - stats.startRating)}`} note={`${stats.tried} puzzles`} />}
      </dl>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem" }}>
        {missedNow && waiting > 0 && <button style={PRIMARY} onClick={onStudy}>Study {waiting === 1 ? "the one" : `the ${waiting}`} you missed</button>}
        <button style={missedNow && waiting > 0 ? { ...QUIET, padding: "0.8rem 1.2rem" } : PRIMARY} onClick={onAgain}>Another {ROUND_SIZE}</button>
        <Link href="/app/drills" style={{ ...QUIET, padding: "0.8rem 1.2rem" }}>All drills</Link>
      </div>
    </div>
  );
}
