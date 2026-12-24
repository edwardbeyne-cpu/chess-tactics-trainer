/** Full backup and restore of everything this browser has saved. */

export interface FullBackup {
  format: "ctt-full-backup";
  version: 1;
  exportedAt: string;
  keys: Record<string, string>;
}

/**
 * The link to the player's other devices. Whoever has it can change the
 * progress, so it never goes into a file or a copy.
 */
const PRIVATE_PREFIX = "ctt_sync_";

/** Is this one of the app's own entries, rather than something else's on the same address? */
export function isAppKey(key: string): boolean {
  return key.startsWith("ctt_") || key === "subscription_status";
}

/** Everything saved in this browser for this address, the link to other devices included. */
export function everythingSaved(): Record<string, string> {
  const keys: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    const value = key === null ? null : localStorage.getItem(key);
    if (key !== null && value !== null) keys[key] = value;
  }
  return keys;
}

const withoutLink = (keys: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(keys).filter(([key]) => !key.startsWith(PRIVATE_PREFIX)));

/** Everything saved here that may be copied: all but the link to other devices. */
export function savedKeys(): Record<string, string> {
  return withoutLink(everythingSaved());
}

export function toBackup(keys: Record<string, string>, when = Date.now()): FullBackup {
  return { format: "ctt-full-backup", version: 1, exportedAt: new Date(when).toISOString(), keys };
}

/** `unsaved` replaces saved values, for progress the browser refused to store. */
export function buildFullBackup(unsaved: Record<string, string> = {}): string {
  return JSON.stringify(toBackup({ ...savedKeys(), ...unsaved }), null, 2);
}

export function parseBackup(text: string): FullBackup | null {
  try {
    const parsed = JSON.parse(text) as FullBackup;
    const ok = parsed?.format === "ctt-full-backup" && parsed.keys && typeof parsed.keys === "object" &&
      Object.values(parsed.keys).every((v) => typeof v === "string");
    return ok ? parsed : null;
  } catch {
    return null;
  }
}

/** Large results the app works out again by itself. */
const REBUILDABLE = ["ctt_game_analysis", "ctt_moments", "ctt_threat_detection_game_puzzles", "ctt_analysis_debug"];

/**
 * Replace everything saved here with the backup. When it is too big, results
 * that can be rebuilt are left out. If it still does not fit, the previous
 * data is put back, so a failed restore never costs progress.
 *
 * A device that was linked to others is not linked any more afterwards:
 * syncing would at once bring back the newer data the player is replacing.
 */
export function restoreBackup(backup: FullBackup): boolean {
  const before = everythingSaved();
  const write = (keys: Record<string, string>) => {
    localStorage.clear();
    for (const [key, value] of Object.entries(keys)) localStorage.setItem(key, value);
  };
  const wanted = withoutLink(backup.keys);
  const essential = Object.fromEntries(Object.entries(wanted).filter(([k]) => !REBUILDABLE.includes(k)));
  for (const keys of [wanted, essential]) {
    try {
      write(keys);
      return true;
    } catch { /* try the smaller one */ }
  }
  try { write(before); } catch { /* it fitted a moment ago */ }
  return false;
}
