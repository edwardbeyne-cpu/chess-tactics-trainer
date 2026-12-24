/** Full backup and restore of everything this browser has saved. */

export interface FullBackup {
  format: "ctt-full-backup";
  version: 1;
  exportedAt: string;
  keys: Record<string, string>;
}

/** Is this one of the app's own entries, rather than something else's on the same address? */
export function isAppKey(key: string): boolean {
  return key.startsWith("ctt_") || key === "subscription_status";
}

/** Everything saved in this browser for this address. */
export function savedKeys(): Record<string, string> {
  const keys: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    const value = key === null ? null : localStorage.getItem(key);
    if (key !== null && value !== null) keys[key] = value;
  }
  return keys;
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
const REBUILDABLE = ["ctt_game_analysis", "ctt_threat_detection_game_puzzles", "ctt_analysis_debug"];

/**
 * Replace everything saved here with the backup. When it is too big, results
 * that can be rebuilt are left out. If it still does not fit, the previous
 * data is put back, so a failed restore never costs progress.
 */
export function restoreBackup(backup: FullBackup): boolean {
  const before = JSON.parse(buildFullBackup()) as FullBackup;
  const write = (keys: Record<string, string>) => {
    localStorage.clear();
    for (const [key, value] of Object.entries(keys)) localStorage.setItem(key, value);
  };
  const essential = Object.fromEntries(Object.entries(backup.keys).filter(([k]) => !REBUILDABLE.includes(k)));
  for (const keys of [backup.keys, essential]) {
    try {
      write(keys);
      return true;
    } catch { /* try the smaller one */ }
  }
  try { write(before.keys); } catch { /* it fitted a moment ago */ }
  return false;
}
