"use client";

/** The one sync engine of this page, and what the screens need to know about it. */

import { useEffect, useState, useSyncExternalStore } from "react";
import { NOT_LINKED, SyncEngine, type SyncStatus } from "./engine";
import { SYNC_ENABLED } from "./link";
import { readLink } from "./local";
import { SetupError, type SetupProblem } from "./setup";

export const sync = new SyncEngine();

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(sync.subscribe, sync.getStatus, () => NOT_LINKED);
}

/** The current time, often enough for "5 min ago" to stay true. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function isLinked(): boolean {
  return SYNC_ENABLED && readLink() !== null;
}

/** Can this page rearrange untried puzzles without working from an outdated set? */
export function isUpToDate(): boolean {
  return !isLinked() || sync.isCurrent();
}

/** "just now", "5 min ago", or a date. */
export function timeAgo(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) return `today at ${time}`;
  return `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} at ${time}`;
}

const PROBLEMS: Record<SetupProblem, string> = {
  offline: "Couldn't reach the sync service. Check your connection and try again.",
  auth: "This link doesn't work any more. Get a new one in Settings on a device that is already linked.",
  conflict: "Another device was saving at the same time. Try again.",
  busy: "Too many devices were set up today. Try again tomorrow.",
  refused: "The sync service didn't accept this device's data. Nothing was changed.",
  full: "This browser's storage is full or blocked, so nothing was changed.",
  update: "The shared data comes from a newer version of the app. Reload this page and try again.",
  empty: "There is nothing to share yet. Open Training once so your first set gets built.",
  clock: "This device's clock is wrong. Set the time to automatic and try again.",
  "not-ready": "The other device hasn't finished sharing. Open Settings there, wait until it says it's synced, and try again.",
};

export function problemText(e: unknown): string {
  return PROBLEMS[e instanceof SetupError ? e.problem : "offline"];
}
