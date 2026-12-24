"use client";

import { useEffect, useState } from "react";
import { FAST_MS, MASTERY_MS } from "@/lib/woodpecker";

export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

export function Stopwatch({ startedAt, stoppedAt, untimed }: { startedAt: number; stoppedAt: number | null; untimed: boolean }) {
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    if (stoppedAt !== null) return;
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, [stoppedAt]);
  const elapsed = Math.max(0, (stoppedAt ?? now) - startedAt);
  const color = untimed ? "#cbd5e1" : elapsed < MASTERY_MS ? "#4ade80" : elapsed < FAST_MS ? "#93c5fd" : "#fbbf24";
  return (
    <span style={{ color, fontSize: "1.15rem", fontWeight: 800, fontVariantNumeric: "tabular-nums", minWidth: "3.6rem", textAlign: "right" }}>
      {seconds(elapsed)}
    </span>
  );
}
