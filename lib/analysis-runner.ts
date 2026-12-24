/**
 * Runs the game analysis once at a time and lets any screen follow along.
 *
 * Training waits on this before building Set 1, so it has to survive the
 * awkward cases: two components asking at once, a second tab already doing the
 * work, and a tab that was closed half-way (which used to leave the status on
 * "running" and block every later analysis).
 */

import {
  ANALYSIS_HEARTBEAT_KEY,
  ANALYSIS_VERSION,
  runGameAnalysis,
  type AnalysisProgress,
  type StoredGameAnalysis,
} from "@/lib/game-analysis";

export type AnalysisState =
  | { phase: "idle" }
  | AnalysisProgress
  | { phase: "elsewhere" } // another tab is running it
  | { phase: "done" }
  | { phase: "empty" } // the player has no games to check
  | { phase: "failed" };

const HEARTBEAT_STALE_MS = 15_000;
const REFRESH_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const RETRY_AFTER_MS = 60 * 60 * 1000;
const ATTEMPT_KEY = "ctt_last_auto_analysis";
const ATTEMPT_VERSION_KEY = "ctt_last_auto_analysis_version";

let state: AnalysisState = { phase: "idle" };
let inflight: { username: string; promise: Promise<boolean> } | null = null;
const listeners = new Set<(s: AnalysisState) => void>();

function setState(next: AnalysisState): void {
  state = next;
  for (const l of listeners) l(next);
}

export function getAnalysisState(): AnalysisState {
  return state;
}

export function subscribeAnalysis(listener: (s: AnalysisState) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The stored result for this player, or null if missing or made by an older method. */
export function loadAnalysis(username: string): StoredGameAnalysis | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem("ctt_game_analysis");
    if (!raw) return null;
    const data = JSON.parse(raw) as StoredGameAnalysis;
    if (data?.version !== ANALYSIS_VERSION) return null;
    if (data.username?.toLowerCase() !== username.toLowerCase()) return null;
    return data;
  } catch {
    return null;
  }
}

function runningInAnotherTab(): boolean {
  const beat = Number(localStorage.getItem(ANALYSIS_HEARTBEAT_KEY) ?? 0);
  return Date.now() - beat < HEARTBEAT_STALE_MS;
}

async function waitForOtherTab(): Promise<void> {
  while (runningInAnotherTab()) await new Promise((r) => setTimeout(r, 1000));
}

/** Analyse now. Joins a run already in progress rather than starting a second. */
export function startAnalysis(username: string): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  if (inflight?.username === username) return inflight.promise;
  const previous = inflight?.promise;
  const promise = (async () => {
    await previous; // a different player's run: let it finish first
    if (runningInAnotherTab()) {
      setState({ phase: "elsewhere" });
      await waitForOtherTab();
      if (loadAnalysis(username)) {
        setState({ phase: "done" });
        return true;
      }
    }
    setState({ phase: "fetching" });
    try {
      localStorage.setItem(ATTEMPT_KEY, String(Date.now()));
      localStorage.setItem(ATTEMPT_VERSION_KEY, String(ANALYSIS_VERSION));
    } catch { /* quota */ }
    const ok = await runGameAnalysis(username, "chesscom", setState);
    const noGames = !ok && localStorage.getItem("ctt_analysis_status") === "empty";
    setState({ phase: ok ? "done" : noGames ? "empty" : "failed" });
    return ok;
  })()
    .catch(() => {
      setState({ phase: "failed" });
      return false;
    })
    .finally(() => { if (inflight?.promise === promise) inflight = null; });
  inflight = { username, promise };
  return promise;
}

/** Weekly refresh, and an hourly retry while there is no usable result. */
export function refreshAnalysisIfStale(username: string): void {
  if (typeof window === "undefined") return;
  const existing = loadAnalysis(username);
  const age = existing ? Date.now() - Date.parse(existing.analyzedAt) : Infinity;
  if (existing && age < REFRESH_AFTER_MS) return;
  const lastTry = Number(localStorage.getItem(ATTEMPT_KEY) ?? 0);
  // The first try with a new method starts right away. Later ones wait their turn.
  const triedThisVersion = localStorage.getItem(ATTEMPT_VERSION_KEY) === String(ANALYSIS_VERSION);
  if (triedThisVersion && Date.now() - lastTry < RETRY_AFTER_MS) return;
  void startAnalysis(username);
}
