"use client";

/** The list of missed puzzles, the same for the training sets and for a drill. In the sets, slow ones are on it too. */

import { useState } from "react";
import { daysUntil, MISSED_WAIT_DAYS } from "@/lib/woodpecker";

export interface MissedItem {
  key: string;
  label: string;
  misses: number;
  /** Never missed, but too slow: how long it took, like "14.2s". */
  slow?: string;
  dueAt: number;
}

const PRIMARY: React.CSSProperties = {
  backgroundColor: "#4ade80", color: "#0f0f1a", border: "none", borderRadius: "10px",
  padding: "0.65rem 1.1rem", fontWeight: 800, fontSize: "0.95rem", cursor: "pointer",
};
const QUIET: React.CSSProperties = {
  backgroundColor: "transparent", color: "#e2e8f0", border: "1px solid #3a4a6a", borderRadius: "10px",
  padding: "0.65rem 1.1rem", fontWeight: 700, fontSize: "0.95rem", cursor: "pointer",
};

/** More than this would push everything below it off a phone. */
const SHOWN = 12;

export const inDays = (n: number) => (n <= 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`);
export const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);

export default function MissedCard({ title = "Missed", items, back, how, onTry, onStudy }: {
  title?: string;
  /** Soonest first. */
  items: MissedItem[];
  /** How many were missed once and solved after the wait. */
  back: number;
  /** What it takes to get one back: "solve it in under 10 seconds". */
  how: string;
  onTry: () => void;
  onStudy: () => void;
}) {
  const [all, setAll] = useState(false);
  if (items.length === 0 && back === 0) return null;
  const listed = all || items.length <= SHOWN + 3 ? items : items.slice(0, SHOWN);
  const ready = items.filter((m) => daysUntil(m.dueAt) === 0).length;
  const waiting = items.length - ready;
  const groups = [...new Set(listed.map((m) => daysUntil(m.dueAt)))];
  return (
    <section aria-label={title} style={{ backgroundColor: "#13132b", border: "1px solid #2e3a5c", borderRadius: "12px", padding: "1rem 1.1rem" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "0.6rem", flexWrap: "wrap" }}>
        <h2 style={{ color: "#e2e8f0", fontSize: "1rem", fontWeight: 800, margin: 0 }}>{title}</h2>
        <span style={{ color: "#94a3b8", fontSize: "0.88rem", fontVariantNumeric: "tabular-nums" }}>
          {items.length} to get back{back > 0 && <> · <strong style={{ color: "#4ade80" }}>{back}</strong> got back</>}
        </span>
      </div>
      <p style={{ color: "#94a3b8", fontSize: "0.88rem", lineHeight: 1.5, margin: "0.35rem 0 0" }}>
        {items.length === 0
          ? "You got back every puzzle you ever missed here."
          : `Study these as much as you like. Once you have left one alone for ${MISSED_WAIT_DAYS} days, ${how} to get it back.`}
      </p>
      {items.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem", marginTop: "0.8rem" }}>
          {ready > 0 && <button style={PRIMARY} onClick={onTry}>Try the {ready} that {ready === 1 ? "is" : "are"} ready</button>}
          {waiting > 0 && <button style={ready > 0 ? QUIET : PRIMARY} onClick={onStudy}>Study {waiting === 1 ? "the one" : `the ${waiting}`} still waiting</button>}
        </div>
      )}
      {groups.map((d) => (
        <div key={d} style={{ marginTop: "0.8rem" }}>
          <div style={{ color: d === 0 ? "#fbbf24" : "#94a3b8", fontSize: "0.8rem", fontWeight: 700, marginBottom: "0.35rem" }}>
            {d === 0 ? "Ready to try" : `Ready ${inDays(d)}`}
          </div>
          <ul style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem", listStyle: "none", margin: 0, padding: 0 }}>
            {listed.filter((m) => daysUntil(m.dueAt) === d).map((m) => (
              <li key={m.key} style={{
                border: `1px solid ${d === 0 ? "#b45309" : "#2e3a5c"}`, borderRadius: "8px", padding: "0.3rem 0.55rem",
                backgroundColor: "#0d1621", color: "#e2e8f0", fontSize: "0.82rem", fontVariantNumeric: "tabular-nums",
              }}>
                {m.label}{" "}
                <span style={{ color: m.misses >= 3 ? "#fca5a5" : "#94a3b8", marginLeft: "0.2rem" }}>{m.slow ? `took ${m.slow}` : `missed ${times(m.misses)}`}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {listed.length < items.length && (
        <button style={{ background: "none", border: "none", padding: 0, marginTop: "0.8rem", color: "#93c5fd", fontSize: "0.88rem", cursor: "pointer" }} onClick={() => setAll(true)}>
          Show all {items.length}
        </button>
      )}
    </section>
  );
}

/** How a run through the list went. At the top of the page, where it is seen on a phone too. */
export function MissedResult({ text }: { text: string | null }) {
  return text && (
    <div role="status" style={{ backgroundColor: "#0d1a2b", border: "1px solid #1e3a5c", borderRadius: "10px", padding: "0.75rem 1rem", color: "#bfdbfe", fontSize: "0.95rem", fontWeight: 600, lineHeight: 1.45 }}>
      {text}
    </div>
  );
}
