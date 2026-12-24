"use client";

/**
 * Training and results on one timeline: puzzles mastered, puzzle rating and
 * Chess.com rating, stacked with the same dates underneath each other.
 *
 * They are separate panels on purpose. The three numbers have different
 * scales, and on one plot with two axes any pair of lines can be made to
 * "move together" by stretching an axis.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { TacticsRatingData } from "@/lib/storage";
import {
  TIME_CLASSES, dayFromIso, dayNumber, formatDay, monthOfDay, savedRatingHistory, updateRatingHistory,
  type DayPoint, type RatingHistory, type TimeClass,
} from "@/lib/rating-history";
import type { WoodpeckerStore } from "@/lib/woodpecker";

const INK = "#e2e8f0";
const MUTED = "#94a3b8";
const GRID = "#262a4d";
const SURFACE = "#13132b";
const COLORS = { mastered: "#00a888", puzzle: "#338ced", chess: "#e76624" };
const CLASS_LABEL: Record<TimeClass, string> = { rapid: "Rapid", blitz: "Blitz", bullet: "Bullet" };

type Range = "training" | "90" | "365" | "all";
const RANGES: Array<[Range, string]> = [["training", "Since I started"], ["90", "90 days"], ["365", "1 year"], ["all", "All time"]];

const PANEL_H = 112;
const PAD = { left: 44, right: 14, top: 10, bottom: 8 };

/** Value on `day`: the latest point at or before it. */
export function valueAt(points: DayPoint[], day: number): number | null {
  let found: number | null = null;
  for (const [d, v] of points) {
    if (d > day) break;
    found = v;
  }
  return found;
}

/** Running total of puzzles mastered for the first time. */
export function masteredOverTime(store: WoodpeckerStore): DayPoint[] {
  const perDay = new Map<number, number>();
  for (const set of store.sets) {
    for (const p of set.puzzles) {
      if (p.masteredAt) perDay.set(dayNumber(p.masteredAt), (perDay.get(dayNumber(p.masteredAt)) ?? 0) + 1);
    }
  }
  let total = 0;
  return Array.from(perDay).sort((a, b) => a[0] - b[0]).map(([day, n]) => [day, (total += n)]);
}

function niceScale(values: number[], minSpan: number, fromZero: boolean): { lo: number; hi: number; ticks: number[] } {
  let lo = fromZero ? 0 : Math.min(...values);
  let hi = Math.max(...values, fromZero ? 1 : -Infinity);
  // A few points of rating must not look like a mountain.
  if (hi - lo < minSpan) {
    const extra = (minSpan - (hi - lo)) / 2;
    if (fromZero) hi = minSpan;
    else { lo -= extra; hi += extra; }
  }
  const step = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find((s) => (hi - lo) / s <= 3) ?? 1000;
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let t = lo; t <= hi; t += step) ticks.push(t);
  return { lo, hi, ticks };
}

function monthTicks(from: number, to: number, width: number): Array<{ day: number; label: string }> {
  const out: Array<{ day: number; label: string }> = [];
  const span = to - from;
  if (span <= 45) {
    const step = Math.max(1, Math.ceil(span / Math.max(2, Math.floor(width / 80))));
    for (let d = from; d <= to; d += step) out.push({ day: d, label: formatDay(d, { month: "short", day: "numeric" }) });
    return out;
  }
  const start = new Date(from * 86_400_000);
  const year = start.getUTCFullYear();
  let month = start.getUTCMonth() + 1;
  const every = Math.max(1, Math.ceil(span / 30.4 / Math.max(2, Math.floor(width / 62))));
  for (;;) {
    const day = Date.UTC(year, month, 1) / 86_400_000;
    if (day > to) break;
    const m = new Date(day * 86_400_000).getUTCMonth();
    out.push({ day, label: formatDay(day, m === 0 || span > 400 ? { month: "short", year: "2-digit" } : { month: "short" }) });
    month += every;
  }
  return out;
}

interface PanelSpec {
  key: keyof typeof COLORS;
  title: string;
  points: DayPoint[];
  area: boolean;
  minSpan: number;
  empty: string;
}

function Panel({ spec, from, to, width, hover, started }: {
  spec: PanelSpec; from: number; to: number; width: number; hover: number | null; started: number | null;
}) {
  const color = COLORS[spec.key];
  // Carry the last value in from before the range and out to today.
  const before = valueAt(spec.points, from);
  const inside = spec.points.filter(([d]) => d >= from && d <= to);
  const line: DayPoint[] = [];
  if (before !== null && inside[0]?.[0] !== from) line.push([from, before]);
  line.push(...inside);
  const lastValue = line.at(-1)?.[1];
  if (lastValue !== undefined && line.at(-1)![0] < to) line.push([to, lastValue]);

  const plotW = width - PAD.left - PAD.right;
  const plotH = PANEL_H - PAD.top - PAD.bottom;
  const x = (d: number) => PAD.left + ((d - from) / Math.max(1, to - from)) * plotW;

  if (line.length === 0) {
    return <div style={{ height: PANEL_H, display: "grid", placeItems: "center", color: MUTED, fontSize: "0.85rem", textAlign: "center", padding: "0 1rem" }}>{spec.empty}</div>;
  }
  const { lo, hi, ticks } = niceScale(line.map((p) => p[1]), spec.minSpan, spec.area);
  const y = (v: number) => PAD.top + (1 - (v - lo) / (hi - lo)) * plotH;
  // Steps, not slopes: a rating stays put until the next game, and the line
  // then always passes through the value shown when pointing at a day.
  const path = line.map(([d, v], i) => (i === 0 ? `M${x(d)},${y(v)}` : `H${x(d)}V${y(v)}`)).join("");
  const end = line.at(-1)!;
  const at = hover === null ? null : valueAt(line, hover);

  return (
    <svg width={width} height={PANEL_H} aria-hidden style={{ display: "block" }}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth={1} />
          <text x={PAD.left - 7} y={y(t) + 3.5} textAnchor="end" fill={MUTED} fontSize={11} style={{ fontVariantNumeric: "tabular-nums" }}>{t.toLocaleString()}</text>
        </g>
      ))}
      {started !== null && started > from && started < to && (
        <line x1={x(started)} x2={x(started)} y1={0} y2={PANEL_H} stroke={MUTED} strokeWidth={1.5} strokeDasharray="6 4" />
      )}
      {spec.area && <path d={`${path}V${y(lo)}H${x(line[0][0])}Z`} fill={color} opacity={0.12} />}
      <path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {hover === null && <circle cx={x(end[0])} cy={y(end[1])} r={4} fill={color} stroke={SURFACE} strokeWidth={2} />}
      {hover !== null && (
        <>
          <line x1={x(hover)} x2={x(hover)} y1={0} y2={PANEL_H} stroke={INK} strokeWidth={1} opacity={0.5} />
          {at !== null && <circle cx={x(hover)} cy={y(at)} r={4.5} fill={color} stroke={SURFACE} strokeWidth={2} />}
        </>
      )}
    </svg>
  );
}

function change(now: number | null, then: number | null): number | null {
  return now === null || then === null ? null : now - then;
}

function Tile({ label, value, delta, since }: { label: string; value: number | null; delta: number | null; since: string }) {
  return (
    <div>
      <div style={{ color: MUTED, fontSize: "0.82rem" }}>{label}</div>
      <div style={{ color: INK, fontSize: "clamp(1.25rem, 5.5vw, 1.6rem)", fontWeight: 800, lineHeight: 1.2 }}>{value === null ? "–" : value.toLocaleString()}</div>
      <div style={{ color: delta !== null && delta > 0 ? "#4ade80" : MUTED, fontSize: "0.82rem", fontWeight: delta ? 600 : 400 }}>
        {delta === null ? "" : `${delta > 0 ? "▲ +" : delta < 0 ? "▼ −" : ""}${Math.abs(delta)} ${since}`}
      </div>
    </div>
  );
}

const EMPTY: RatingHistory = { points: { rapid: [], blitz: [], bullet: [] }, complete: false };

export default function ImprovementCharts({ username, store, rating, today, onLatest }: {
  username: string;
  store: WoodpeckerStore;
  rating: TacticsRatingData;
  /** Day number, from the same moment as the data. */
  today: number;
  /** Called with the newest Chess.com ratings once the download is complete. */
  onLatest: (latest: Partial<Record<TimeClass, number>>) => void;
}) {
  const [range, setRange] = useState<Range>("training");
  const [picked, setPicked] = useState<TimeClass | null>(null);
  const [history, setHistory] = useState<RatingHistory>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [hover, setHover] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [spoken, setSpoken] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);

  const mastered = useMemo(() => masteredOverTime(store), [store]);
  const puzzle = useMemo<DayPoint[]>(
    () => (rating.tacticsRatingHistory ?? []).map((h): DayPoint => [Math.min(today, dayFromIso(h.date)), h.rating]).sort((a, b) => a[0] - b[0]),
    [rating, today]
  );
  const started = useMemo(() => {
    const first = [mastered[0]?.[0], puzzle[0]?.[0]].filter((d): d is number => d !== undefined);
    return first.length ? Math.min(...first) : null;
  }, [mastered, puzzle]);

  // Some weeks from before training started, so there is a "before" to compare.
  const from = useMemo(() => {
    if (range === "90") return today - 90;
    if (range === "365") return today - 365;
    if (range === "all") {
      const firsts = [started, ...TIME_CLASSES.map((c) => history.points[c][0]?.[0])].filter((d): d is number => d != null);
      return firsts.length ? Math.min(...firsts) : today - 90;
    }
    const day = started ?? today;
    return Math.min(today - 30, day - Math.max(30, Math.round((today - day) / 4)));
  }, [range, started, today, history]);

  // One month more than shown, to find the rating the period started with.
  const fromMonth = range === "all" ? "" : monthOfDay(from - 31);
  useEffect(() => {
    const stop = new AbortController();
    const show = (h: RatingHistory) => { if (!stop.signal.aborted) setHistory(h); };
    show(savedRatingHistory(username));
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    void updateRatingHistory(username, fromMonth, show, stop.signal).then((h) => {
      if (stop.signal.aborted) return;
      show(h);
      setLoading(false);
      if (h.complete) {
        onLatest(Object.fromEntries(
          TIME_CLASSES.flatMap((c) => { const last = h.points[c].at(-1); return last ? [[c, last[1]]] : []; })
        ));
      }
    });
    return () => stop.abort();
  }, [username, fromMonth, attempt, onLatest]);

  // A tapped value stays until the player taps somewhere else.
  useEffect(() => {
    const away = (e: PointerEvent) => { if (!boxRef.current?.contains(e.target as Node)) setHover(null); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, []);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The time control played most in this period, unless the player chose one.
  const inRange = (c: TimeClass) => history.points[c].filter(([d]) => d >= from).length;
  const available = TIME_CLASSES.filter((c) => history.points[c].length > 0);
  const main = picked ?? [...available].sort((a, b) => inRange(b) - inRange(a))[0] ?? "rapid";
  const chess = history.points[main];

  const compareDay = range === "training" ? started ?? from : from;
  const since = range === "training" ? (started === null ? "in 30 days" : "since you started") : range === "all" ? "in total" : range === "365" ? "in a year" : "in 90 days";
  const masteredNow = mastered.at(-1)?.[1] ?? 0;
  const puzzleNow = puzzle.length ? rating.tacticsRating : null;
  const chessNow = chess.at(-1)?.[1] ?? null;
  // The first history entry is the rating AFTER day one, so any period that
  // includes day one is measured from the starting rating.
  const puzzleThen = puzzle.length && compareDay <= puzzle[0][0] ? rating.tacticsRatingStart ?? null : valueAt(puzzle, compareDay);
  // Only a game from before the period is a fair starting point. Without one
  // there is no change to report, except over the complete history.
  const chessThen = valueAt(chess, range === "training" && started !== null ? compareDay - 1 : compareDay)
    ?? (range === "all" && history.complete ? chess[0]?.[1] ?? null : null);

  const panels: PanelSpec[] = [
    { key: "mastered", title: "Puzzles mastered", points: mastered, area: true, minSpan: 10, empty: "Starts with the first puzzle you master." },
    { key: "puzzle", title: "Puzzle rating", points: puzzle, area: false, minSpan: 60, empty: "Starts with your first training day." },
    {
      key: "chess", title: `Chess.com ${CLASS_LABEL[main].toLowerCase()} rating`, points: chess, area: false, minSpan: 60,
      empty: loading ? "Getting your Chess.com history…" : history.complete ? "No rated games in this period." : "Couldn't reach Chess.com. Your training data is still shown.",
    },
  ];
  const ticks = width ? monthTicks(from, today, width - PAD.left - PAD.right) : [];
  const xOf = (d: number) => PAD.left + ((d - from) / Math.max(1, today - from)) * (width - PAD.left - PAD.right);

  const move = (clientX: number) => {
    const box = boxRef.current?.getBoundingClientRect();
    if (!box || !width) return;
    const share = (clientX - box.left - PAD.left) / (width - PAD.left - PAD.right);
    setHover(Math.round(from + Math.max(0, Math.min(1, share)) * (today - from)));
  };

  // One row per week or month for the table, newest first.
  const rows = useMemo(() => {
    const step = today - from > 200 ? 30 : 7;
    const days: number[] = [];
    for (let d = today; d >= from; d -= step) days.push(d);
    return days;
  }, [from, today]);

  const chip = (on: boolean): React.CSSProperties => ({
    backgroundColor: on ? "#0d2218" : "transparent", color: on ? INK : MUTED, border: `1px solid ${on ? "#4ade80" : "#3a4a6a"}`,
    borderRadius: "999px", padding: "0.4rem 0.8rem", fontSize: "0.82rem", fontWeight: 600, cursor: "pointer",
  });

  return (
    <section aria-label="Your improvement" style={{ backgroundColor: SURFACE, border: "1px solid #2e3a5c", borderRadius: "12px", padding: "1.1rem 1.2rem" }}>
      <h2 style={{ color: INK, fontSize: "1.1rem", fontWeight: 800, margin: "0 0 0.8rem" }}>Your improvement</h2>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem", marginBottom: "1.1rem" }}>
        {RANGES.map(([key, label]) => (
          <button key={key} aria-pressed={range === key} style={chip(range === key)} onClick={() => { setRange(key); setHover(null); }}>{label}</button>
        ))}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "0.7rem", marginBottom: "1.2rem" }}>
        <Tile label="Mastered" value={masteredNow} delta={change(masteredNow, valueAt(mastered, today - 7) ?? 0)} since="this week" />
        <Tile label="Puzzle rating" value={puzzleNow} delta={change(puzzleNow, puzzleThen)} since={since} />
        <Tile label={`${CLASS_LABEL[main]} rating`} value={chessNow} delta={change(chessNow, chessThen)} since={since} />
      </div>

      <div
        ref={boxRef}
        tabIndex={0}
        role="img"
        aria-label="Puzzles mastered, puzzle rating and Chess.com rating over the same dates. Use the left and right arrow keys to read values, or open the table below."
        onPointerMove={(e) => move(e.clientX)}
        onPointerDown={(e) => move(e.clientX)}
        onPointerLeave={(e) => { if (e.pointerType !== "touch") setHover(null); }}
        onPointerCancel={() => setHover(null)}
        onBlur={() => setHover(null)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          const step = Math.max(1, Math.round((today - from) / 60)) * (e.key === "ArrowLeft" ? -1 : 1);
          const day = Math.max(from, Math.min(today, (hover ?? today) + step));
          setHover(day);
          setSpoken([
            formatDay(day, { month: "long", day: "numeric", year: "numeric" }),
            ...panels.map((s) => `${s.title}: ${valueAt(s.points, day) ?? "none yet"}`),
          ].join(". "));
        }}
        style={{ position: "relative", touchAction: "pan-y", outlineOffset: "4px" }}
      >
        {panels.map((spec) => {
          const v = hover === null ? null : valueAt(spec.points, hover);
          return (
            <div key={spec.key} style={{ marginBottom: "0.5rem" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", minHeight: "1.5rem", fontSize: "0.88rem" }}>
                <span style={{ width: "14px", height: "3px", borderRadius: "2px", backgroundColor: COLORS[spec.key] }} />
                <span style={{ color: INK, fontWeight: 700 }}>{spec.title}</span>
                {hover !== null && (
                  <span style={{ marginLeft: "auto", color: MUTED }}>
                    {formatDay(hover, { month: "short", day: "numeric", ...(today - from > 365 ? { year: "2-digit" } : {}) })}{" "}
                    <strong style={{ color: INK }}>{v === null ? "–" : v.toLocaleString()}</strong>
                  </span>
                )}
              </div>
              {width > 0 && <Panel spec={spec} from={from} to={today} width={width} hover={hover} started={started} />}
            </div>
          );
        })}
        {width > 0 && (
          <svg width={width} height={started !== null && started > from && started < today ? 38 : 20} aria-hidden style={{ display: "block" }}>
            {ticks.map((t) => {
              const x = xOf(t.day);
              return x > width - 24 ? null : (
                <text key={t.day} x={Math.max(x, PAD.left)} y={13} textAnchor={x < PAD.left + 14 ? "start" : "middle"} fill={MUTED} fontSize={11}>{t.label}</text>
              );
            })}
            {started !== null && started > from && started < today && (
              <text x={Math.min(Math.max(xOf(started), PAD.left + 45), width - 60)} y={32} textAnchor="middle" fill={INK} fontSize={11.5} fontWeight={600}>
                Started {formatDay(started, { month: "short", day: "numeric" })}
              </text>
            )}
          </svg>
        )}
      </div>

      {/* Outside the chart: text inside role="img" is not read out. */}
      <div aria-live="polite" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)" }}>{spoken}</div>

      {available.length > 1 && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.4rem", marginTop: "0.8rem" }}>
          <span style={{ color: MUTED, fontSize: "0.82rem", marginRight: "0.2rem" }}>Chess.com rating:</span>
          {available.map((c) => (
            <button key={c} aria-pressed={c === main} style={chip(c === main)} onClick={() => setPicked(c)}>{CLASS_LABEL[c]}</button>
          ))}
        </div>
      )}
      {loading && chess.length > 0 && <p role="status" style={{ color: MUTED, fontSize: "0.82rem", margin: "0.7rem 0 0" }}>Loading more Chess.com history…</p>}
      {!loading && !history.complete && (
        <p role="status" style={{ color: "#fbbf24", fontSize: "0.85rem", margin: "0.7rem 0 0" }}>
          Some Chess.com history couldn&apos;t be loaded.{" "}
          <button onClick={() => setAttempt((n) => n + 1)} style={{ background: "none", border: "none", padding: 0, color: "#93c5fd", font: "inherit", textDecoration: "underline", cursor: "pointer" }}>
            Try again
          </button>
        </p>
      )}

      <details style={{ marginTop: "0.9rem" }}>
        <summary style={{ color: "#93c5fd", fontSize: "0.88rem", cursor: "pointer" }}>Show as a table</summary>
        <div style={{ overflowX: "auto", marginTop: "0.5rem" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem", color: INK, fontVariantNumeric: "tabular-nums" }}>
            <thead>
              <tr style={{ color: MUTED, textAlign: "right" }}>
                <th style={{ textAlign: "left", fontWeight: 600, padding: "0.3rem 0" }}>Date</th>
                <th style={{ fontWeight: 600 }}>Mastered</th>
                <th style={{ fontWeight: 600 }}>Puzzle</th>
                <th style={{ fontWeight: 600 }}>{CLASS_LABEL[main]}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d} style={{ textAlign: "right", borderTop: `1px solid ${GRID}` }}>
                  <td style={{ textAlign: "left", padding: "0.35rem 0" }}>{formatDay(d, { month: "short", day: "numeric", year: "numeric" })}</td>
                  <td>{valueAt(mastered, d) ?? 0}</td>
                  <td>{valueAt(puzzle, d) ?? "–"}</td>
                  <td>{valueAt(chess, d) ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
