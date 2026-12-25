/**
 * The engine works in the background for two things: the check of the last 50
 * games that Training is built on (lib/game-analysis.ts) and the search for
 * moments (lib/moment-sync.ts). They never run at the same time, also not in
 * two tabs. The check goes first, because Training waits for it.
 */

/** Written while the check of the games runs, so other tabs can tell running from crashed. */
export const ANALYSIS_HEARTBEAT_KEY = "ctt_analysis_heartbeat";
/** "tab,time,busy" of the tab that looks for moments. busy is 0 while it steps aside. */
const MOMENTS_HEARTBEAT_KEY = "ctt_moments_heartbeat";
const STALE_MS = 15_000;

const tab = Math.random().toString(36).slice(2, 10);
/** In both directions: a time from before the clock was set back is no sign of life. */
const fresh = (time: number) => Math.abs(Date.now() - time) < STALE_MS;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function get(key: string): string {
  try { return localStorage.getItem(key) ?? ""; } catch { return ""; }
}

export function checkIsRunning(): boolean {
  return fresh(Number(get(ANALYSIS_HEARTBEAT_KEY)));
}

/** The check of the games calls this before it starts the engine. */
export async function momentScanStepsAside(): Promise<void> {
  for (;;) {
    const [, time, busy] = get(MOMENTS_HEARTBEAT_KEY).split(",");
    if (busy !== "1" || !fresh(Number(time))) return;
    await wait(100);
  }
}

export function beatMomentScan(busy: boolean): void {
  try { localStorage.setItem(MOMENTS_HEARTBEAT_KEY, `${tab},${Date.now()},${busy ? 1 : 0}`); } catch { /* quota */ }
}

export function endMomentScan(): void {
  try { if (get(MOMENTS_HEARTBEAT_KEY).startsWith(tab)) localStorage.removeItem(MOMENTS_HEARTBEAT_KEY); } catch { /* ignore */ }
}

export function momentScanElsewhere(): boolean {
  const [owner, time] = get(MOMENTS_HEARTBEAT_KEY).split(",");
  return owner !== "" && owner !== tab && fresh(Number(time));
}

/** Take the scan for this tab. False when another tab has it, or took it at the same moment. */
export async function claimMomentScan(): Promise<boolean> {
  if (momentScanElsewhere()) return false;
  beatMomentScan(false);
  await wait(60);
  return get(MOMENTS_HEARTBEAT_KEY).startsWith(tab) || get(MOMENTS_HEARTBEAT_KEY) === "";
}
