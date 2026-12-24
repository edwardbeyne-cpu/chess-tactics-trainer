"use client";

import Link from "next/link";
import { timeAgo, useNow, useSyncStatus } from "@/lib/sync/client";
import type { SyncPhase } from "@/lib/sync/engine";
import { hasSafetyCopies } from "@/lib/sync/local";

const NEEDS_PLAYER: SyncPhase[] = ["auth", "clock", "storage", "update", "paused"];

/** One quiet line on the Progress page. Nothing at all on a device that is not linked. */
export default function SyncLine() {
  const { phase, syncedAt, leftOut } = useSyncStatus();
  const now = useNow();
  if (phase === "off") return null;
  const stopped = NEEDS_PLAYER.includes(phase) || leftOut;
  const text = leftOut ? "One set isn't shared with your other devices."
    : stopped ? "This device stopped syncing."
    : phase === "offline" ? "Offline. Your progress goes to your other devices later."
    : syncedAt ? `Synced with your devices ${timeAgo(syncedAt, now)}.` : "Syncing with your devices…";
  return (
    <p role="status" style={{ color: stopped ? "#fbbf24" : "#64748b", fontSize: "0.82rem", margin: 0, textAlign: "center" }}>
      {text}{" "}
      {hasSafetyCopies() && "A copy of the progress that was replaced is in Settings. "}
      <Link href="/app/settings#devices" style={{ color: "inherit", textDecoration: "underline" }}>{stopped ? "See what to do" : "Devices"}</Link>
    </p>
  );
}
