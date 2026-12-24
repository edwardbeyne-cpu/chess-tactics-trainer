/** Full backup and restore of everything this browser has saved. */

interface FullBackup {
  format: "ctt-full-backup";
  version: 1;
  exportedAt: string;
  keys: Record<string, string>;
}

/** `unsaved` replaces saved values, for progress the browser refused to store. */
export function buildFullBackup(unsaved: Record<string, string> = {}): string {
  const keys: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    const value = key === null ? null : localStorage.getItem(key);
    if (key !== null && value !== null) keys[key] = value;
  }
  const backup: FullBackup = { format: "ctt-full-backup", version: 1, exportedAt: new Date().toISOString(), keys: { ...keys, ...unsaved } };
  return JSON.stringify(backup, null, 2);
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

/**
 * Replace everything saved here with the backup. If any of it does not fit,
 * the previous data is put back, so a failed restore never costs progress.
 */
export function restoreBackup(backup: FullBackup): boolean {
  const before = JSON.parse(buildFullBackup()) as FullBackup;
  const write = (keys: Record<string, string>) => {
    localStorage.clear();
    for (const [key, value] of Object.entries(keys)) localStorage.setItem(key, value);
  };
  try {
    write(backup.keys);
    return true;
  } catch {
    try { write(before.keys); } catch { /* it fitted a moment ago */ }
    return false;
  }
}
