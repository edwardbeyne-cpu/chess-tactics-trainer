/**
 * Whole copies of someone's progress, kept apart from the live data.
 *
 * They live in IndexedDB because a second full copy would not fit in
 * localStorage, and because restoring a backup or switching account empties
 * localStorage. Copies are only ever added, never deleted.
 */

import { restoreBackup, savedKeys, toBackup } from "@/lib/backup";
import { isMastered, setRule, type WoodpeckerStore } from "@/lib/woodpecker";

export interface SavedCopy {
  /** Fingerprint of `keys`, so the same data is never stored twice. */
  id: string;
  from: string;
  savedAt: number;
  keys: Record<string, string>;
  /**
   * new       arrived, not looked at yet
   * imported  put in place, because nothing was saved here
   * kept      left aside, because this address has its own progress
   * seen      the player has been told
   */
  state: "new" | "imported" | "kept" | "seen";
}

const DB_NAME = "ctt_saved_copies";
const STORE = "copies";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Resolves once the browser confirms the change is on disk. */
async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode, { durability: "strict" });
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("The browser refused to save a copy."));
    });
  } finally {
    db.close();
  }
}

/** Newest first. */
export async function listCopies(): Promise<SavedCopy[]> {
  const copies = await run<SavedCopy[]>("readonly", (store) => store.getAll());
  return copies.sort((a, b) => b.savedAt - a.savedAt);
}

/** Does nothing when this exact data is already kept. */
export async function addCopy(copy: SavedCopy): Promise<void> {
  if ((await listCopies()).some((c) => c.id === copy.id)) return;
  await run("readwrite", (store) => store.put(copy));
}

export async function setCopyState(copy: SavedCopy, state: SavedCopy["state"]): Promise<void> {
  await run("readwrite", (store) => store.put({ ...copy, state }));
}

/** Identifies a set of saved keys (cyrb53). For recognising data, not for security. */
export function fingerprint(keys: Record<string, string>): string {
  const text = JSON.stringify(Object.entries(keys).sort(([a], [b]) => (a < b ? -1 : 1)));
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${text.length}-${(h2 >>> 0).toString(16)}${(h1 >>> 0).toString(16)}`;
}

export interface CopySummary {
  username: string | null;
  mastered: number;
  lastTrainedAt: number | null;
}

/** What a player needs to tell two sets of progress apart. */
export function describeKeys(keys: Record<string, string>): CopySummary {
  const summary: CopySummary = { username: keys.ctt_custom_username || null, mastered: 0, lastTrainedAt: null };
  try {
    const store = JSON.parse(keys.ctt_woodpecker ?? "null") as WoodpeckerStore | null;
    for (const set of store?.sets ?? []) {
      for (const p of set.puzzles) {
        if (isMastered(p, setRule(set))) summary.mastered++;
        if (p.lastAttemptAt > (summary.lastTrainedAt ?? 0)) summary.lastTrainedAt = p.lastAttemptAt;
      }
    }
  } catch { /* unreadable: the username alone still helps */ }
  return summary;
}

/**
 * Make a copy the live data. What is here now becomes a copy first, so this
 * can always be undone. Returns false when nothing was changed; after true,
 * reload the page at once.
 */
export async function switchToCopy(copy: SavedCopy): Promise<boolean> {
  try {
    await setCopyState(copy, "seen");
    let kept = "";
    // The app is still running. If it saved something while the copy was being
    // written, copy again: from the last look to the switch nothing can get in.
    for (let keys = savedKeys(); fingerprint(keys) !== kept; keys = savedKeys()) {
      kept = fingerprint(keys);
      if (Object.keys(keys).length === 0) break;
      await addCopy({ id: kept, from: window.location.hostname, savedAt: Date.now(), keys, state: "seen" });
    }
    if (restoreBackup(toBackup(copy.keys, copy.savedAt))) return true;
    await setCopyState(copy, copy.state);
  } catch { /* the browser refused to keep a copy, so nothing was replaced */ }
  return false;
}
