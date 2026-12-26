"use client";

/** Where you stand: the set, upcoming reviews, and what your games show. */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import ImprovementCharts from "@/components/ImprovementCharts";
import SyncLine from "@/components/SyncLine";
import { getAnalysisState, loadAnalysis, startAnalysis, subscribeAnalysis, type AnalysisState } from "@/lib/analysis-runner";
import type { GamePhase, StoredGameAnalysis } from "@/lib/game-analysis";
import { getAvatar, getRatings, getUsername, saveLatestRatings, type PlatformRatings } from "@/lib/profile";
import { dayNumber, type TimeClass } from "@/lib/rating-history";
import { getTacticsRatingData, type TacticsRatingData } from "@/lib/storage";
import { loadDrills } from "@/lib/drill-log";
import { runRecords } from "@/lib/speedrun";
import { sync } from "@/lib/sync/client";
import { SYNC_ENABLED } from "@/lib/sync/link";
import {
  blockCount, blockPuzzles, defaultSet, dueReviews, learnedCount, loadStore, reviewForecast, setsOfKind, summarize,
  unlockedBlocks, type WoodpeckerStore,
} from "@/lib/woodpecker";

const CARD: React.CSSProperties = {
  backgroundColor: "#13132b", border: "1px solid #2e3a5c", borderRadius: "12px", padding: "1.1rem 1.2rem",
};
const H2: React.CSSProperties = { color: "#e2e8f0", fontSize: "1.1rem", fontWeight: 800, margin: "0 0 0.7rem" };
const MUTED: React.CSSProperties = { color: "#94a3b8", fontSize: "0.9rem", lineHeight: 1.55 };
const FORECAST_DAYS = 7;

interface Snapshot {
  username: string;
  avatar: string | null;
  ratings: PlatformRatings | null;
  puzzle: TacticsRatingData;
  today: number;
  store: WoodpeckerStore;
  analysis: StoredGameAnalysis | null;
}

function takeSnapshot(): Snapshot {
  const username = getUsername() ?? "";
  return {
    username,
    avatar: getAvatar(),
    ratings: getRatings(),
    puzzle: getTacticsRatingData(),
    today: dayNumber(Date.now()),
    store: loadStore(),
    analysis: loadAnalysis(username),
  };
}

export default function Progress() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [run, setRun] = useState<AnalysisState>({ phase: "idle" });
  const refresh = useCallback(() => setSnap(takeSnapshot()), []);

  useEffect(() => {
    // Saved data only exists in the browser, so it is read after mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refresh();
    setRun(getAnalysisState());
    const stop = subscribeAnalysis((s) => {
      setRun(s);
      if (s.phase === "done") refresh();
    });
    window.addEventListener("focus", refresh);
    const stopSync = sync.onApplied(refresh);
    return () => { stop(); stopSync(); window.removeEventListener("focus", refresh); };
  }, [refresh]);

  // The charts read the newest games, so they can be ahead of the saved ratings.
  const onLatest = useCallback((latest: Partial<Record<TimeClass, number>>) => {
    saveLatestRatings(latest);
    refresh();
  }, [refresh]);

  if (!snap) return null;
  return (
    <div style={{ maxWidth: "720px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "1rem" }}>
      <Profile snap={snap} />
      <ImprovementCharts key={snap.username} username={snap.username} store={snap.store} rating={snap.puzzle} today={snap.today} onLatest={onLatest} />
      <Training store={snap.store} />
      <Games analysis={snap.analysis} run={run} onAgain={() => void startAnalysis(snap.username)} />
      {SYNC_ENABLED && <SyncLine />}
    </div>
  );
}

function Profile({ snap }: { snap: Snapshot }) {
  const facts: Array<[string, number | null]> = [
    ["Puzzle level", snap.puzzle.tacticsRating],
    ["Rapid", snap.ratings?.rapid ?? null],
    ["Blitz", snap.ratings?.blitz ?? null],
    ["Bullet", snap.ratings?.bullet ?? null],
  ];
  return (
    <div style={CARD}>
      <div style={{ display: "flex", alignItems: "center", gap: "0.8rem", marginBottom: "1rem" }}>
        {snap.avatar && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={snap.avatar} alt="" width={44} height={44} style={{ borderRadius: "10px" }} />
        )}
        <h1 style={{ color: "#e2e8f0", fontSize: "1.35rem", fontWeight: 800, margin: 0, overflowWrap: "anywhere" }}>{snap.username}</h1>
      </div>
      <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(90px, 1fr))", gap: "0.8rem", margin: 0 }}>
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt style={{ color: "#94a3b8", fontSize: "0.82rem" }}>{label}</dt>
            <dd style={{ margin: 0, color: "#e2e8f0", fontSize: "1.4rem", fontWeight: 800, fontVariantNumeric: "tabular-nums" }}>{value ?? "–"}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Training({ store }: { store: WoodpeckerStore }) {
  const set = defaultSet(store, "speed");
  if (!set) {
    return (
      <div style={CARD}>
        <h2 style={H2}>Training</h2>
        <p style={{ ...MUTED, margin: "0 0 1rem" }}>Your first 200 puzzles are built when you open Training.</p>
        <TrainLink label="Open Training" />
      </div>
    );
  }
  const sum = summarize(set);
  const open = unlockedBlocks(set);
  const forecast = reviewForecast(store, FORECAST_DAYS);
  const peak = Math.max(1, ...forecast);
  const finished = setsOfKind(store, "speed").filter((s) => s.completedAt).length;
  const records = runRecords(loadDrills());
  const diamonds = setsOfKind(store, "speed").filter((s) => records.get(s.id)?.diamond).length;
  const today = new Date();
  return (
    <div style={CARD}>
      <h2 style={H2}>Set {set.setNumber}</h2>
      <p style={{ ...MUTED, margin: "0 0 0.8rem" }}>
        <strong style={{ color: "#4ade80" }}>{sum.mastered}</strong> of {sum.total} mastered, {learnedCount(store)} learned for good
        {finished > 0 ? `, ${finished} ${finished === 1 ? "set" : "sets"} completed` : ""}{diamonds > 0 ? `, ${diamonds} with 💎 Diamond` : ""}.
      </p>
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${blockCount(set)}, 1fr)`, gap: "0.5rem" }}>
        {Array.from({ length: blockCount(set) }, (_, b) => {
          const s = summarize(set, blockPuzzles(set, b));
          return (
            <div key={b} style={{ opacity: b < open ? 1 : 0.5 }}>
              <div style={{ height: "8px", borderRadius: "999px", backgroundColor: "#0a0a14", overflow: "hidden" }}>
                <div style={{ height: "100%", width: `${(s.mastered / s.total) * 100}%`, backgroundColor: "#4ade80" }} />
              </div>
              <div style={{ color: "#94a3b8", fontSize: "0.8rem", marginTop: "0.3rem" }}>
                Block {b + 1}<br />{b < open ? `${s.mastered}/${s.total}` : "Locked"}
              </div>
            </div>
          );
        })}
      </div>

      <h3 style={{ color: "#e2e8f0", fontSize: "0.95rem", fontWeight: 700, margin: "1.3rem 0 0.6rem" }}>Reviews this week</h3>
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${FORECAST_DAYS}, 1fr)`, gap: "0.4rem", alignItems: "end" }}>
        {forecast.map((n, i) => {
          const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
          return (
            <div key={i} style={{ textAlign: "center" }}>
              <div style={{ color: n ? "#e2e8f0" : "#64748b", fontSize: "0.85rem", fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{n}</div>
              <div style={{ height: `${4 + (n / peak) * 44}px`, borderRadius: "4px", margin: "0.2rem 0", backgroundColor: n ? (i === 0 ? "#fbbf24" : "#3b82f6") : "#1e293b" }} />
              <div style={{ color: "#94a3b8", fontSize: "0.76rem" }}>
                {i === 0 ? "Today" : day.toLocaleDateString(undefined, { weekday: "short" })}
              </div>
            </div>
          );
        })}
      </div>
      <div style={{ marginTop: "1.2rem" }}><TrainLink label={dueReviews(store, "speed").length > 0 ? "Start reviews" : "Continue training"} /></div>
    </div>
  );
}

function TrainLink({ label }: { label: string }) {
  return (
    <Link href="/app/training" style={{ display: "inline-block", backgroundColor: "#4ade80", color: "#0f0f1a", fontWeight: 800, borderRadius: "10px", padding: "0.75rem 1.5rem", textDecoration: "none" }}>
      {label}
    </Link>
  );
}

const PHASES: Array<[GamePhase, string]> = [["opening", "Opening"], ["middlegame", "Middlegame"], ["endgame", "Endgame"]];

function FoundBar({ found, missed }: { found: number; missed: number }) {
  return (
    <div style={{ height: "8px", borderRadius: "999px", overflow: "hidden", backgroundColor: "#b45309" }}>
      <div style={{ height: "100%", width: `${(found / (found + missed)) * 100}%`, backgroundColor: "#4ade80" }} />
    </div>
  );
}

function ChanceRow({ label, found, missed }: { label: string; found: number; missed: number }) {
  const total = found + missed;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(7rem, 1.2fr) 2fr minmax(5.5rem, auto)", gap: "0.7rem", alignItems: "center", padding: "0.3rem 0" }}>
      <span style={{ color: "#e2e8f0", fontSize: "0.9rem" }}>{label}</span>
      <FoundBar found={found} missed={missed} />
      <span style={{ color: "#94a3b8", fontSize: "0.85rem", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{found} of {total}</span>
    </div>
  );
}

function Games({ analysis, run, onAgain }: { analysis: StoredGameAnalysis | null; run: AnalysisState; onAgain: () => void }) {
  const running = run.phase === "fetching" || run.phase === "checking" || run.phase === "elsewhere";
  const status = run.phase === "checking"
    ? `Checking your games: ${run.done.toLocaleString()} of ${run.total.toLocaleString()} moves`
    : running ? "Getting your games…"
    : run.phase === "empty" ? "No standard games found on this account yet."
    : run.phase === "failed" ? "The last check didn't finish. Chess.com may be unreachable." : null;

  const motifs = (analysis?.motifs ?? []).filter((m) => m.found + m.missed > 0);
  const found = motifs.reduce((n, m) => n + m.found, 0);
  const total = motifs.reduce((n, m) => n + m.found + m.missed, 0);
  const phases = PHASES.filter(([k]) => analysis?.phases && analysis.phases[k].found + analysis.phases[k].missed > 0);

  return (
    <div style={CARD}>
      <h2 style={H2}>Tactics in your games</h2>
      {status && <p role="status" style={{ ...MUTED, color: run.phase === "failed" ? "#fca5a5" : "#93c5fd", margin: "0 0 0.8rem" }}>{status}</p>}
      {!analysis && !status && <p style={{ ...MUTED, margin: "0 0 0.8rem" }}>Your games haven&apos;t been checked yet.</p>}

      {analysis && (
        <>
          <p style={{ ...MUTED, margin: "0 0 1rem" }}>
            In your last {analysis.gameCount} games
            {analysis.record ? ` (${analysis.record.wins} won, ${analysis.record.losses} lost, ${analysis.record.draws} drawn)` : ""},
            one move was clearly best {total} times. You found it <strong style={{ color: "#e2e8f0" }}>{found}</strong> times
            {total > 0 ? ` (${Math.round((found / total) * 100)}%)` : ""}.
          </p>

          {motifs.length > 0 && (
            <>
              <h3 style={{ color: "#e2e8f0", fontSize: "0.95rem", fontWeight: 700, margin: "0 0 0.3rem" }}>Chances you found, by tactic</h3>
              {motifs.map((m) => <ChanceRow key={m.pattern} label={m.pattern} found={m.found} missed={m.missed} />)}
            </>
          )}
          {phases.length > 0 && (
            <>
              <h3 style={{ color: "#e2e8f0", fontSize: "0.95rem", fontWeight: 700, margin: "1.1rem 0 0.3rem" }}>By stage of the game</h3>
              {phases.map(([k, label]) => <ChanceRow key={k} label={label} {...analysis.phases![k]} />)}
            </>
          )}

          {analysis.missedTactics.length > 0 && (
            <details style={{ marginTop: "1.1rem" }}>
              <summary style={{ color: "#e2e8f0", fontWeight: 700, fontSize: "0.95rem", cursor: "pointer" }}>
                {analysis.missedTactics.length} missed chances
              </summary>
              <ul style={{ listStyle: "none", padding: 0, margin: "0.6rem 0 0" }}>
                {analysis.missedTactics.map((m, i) => (
                  <li key={i} style={{ display: "flex", flexWrap: "wrap", gap: "0.2rem 0.8rem", padding: "0.45rem 0", borderTop: "1px solid #1e2a3a", color: "#94a3b8", fontSize: "0.88rem" }}>
                    <span style={{ color: "#e2e8f0", minWidth: "9.5rem" }}>{m.pattern}</span>
                    <span>Move {m.moveNumber}: played {m.playedSan}, best {m.bestSan}</span>
                    {m.gameUrl && <a href={m.gameUrl} target="_blank" rel="noreferrer" style={{ color: "#93c5fd", marginLeft: "auto" }}>Open the game</a>}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <p style={{ color: "#64748b", fontSize: "0.82rem", margin: "1rem 0 0" }}>
            Checked {new Date(analysis.analyzedAt).toLocaleDateString()}. Repeats weekly. Positions you were already winning easily aren&apos;t counted.
          </p>
        </>
      )}
      {!running && (
        <button
          onClick={onAgain}
          style={{ marginTop: "0.9rem", backgroundColor: "transparent", color: "#cbd5e1", border: "1px solid #3a4a6a", borderRadius: "8px", padding: "0.55rem 1rem", fontWeight: 600, fontSize: "0.88rem", cursor: "pointer" }}
        >
          {analysis ? "Check my latest games" : "Check my games"}
        </button>
      )}
    </div>
  );
}
