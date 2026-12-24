/**
 * One home for saved progress: https://chesstacticstrainer.com.
 *
 * A browser keeps progress per exact address, and www used to serve the app
 * too, so progress may sit there. Opening www now goes like this:
 *
 *   1. www shows a hidden frame of the bare domain (/from-www) and posts it
 *      everything www has saved.
 *   2. The frame stores that as one copy (see saved-copies.ts) and confirms.
 *   3. www sends the visitor to the bare domain.
 *   4. There, before the app starts, the copy is put in place if nothing is
 *      saved yet. If something is, it is left alone and the player is told.
 *
 * www's own data is never changed or deleted, apart from a note of what was
 * handed over. If any step fails, the visitor simply stays on www with
 * everything as it was, and the next visit tries again. On any other address
 * (localhost, vercel.app, cloudfront.net) none of this runs.
 */

import { everythingSaved, isAppKey, restoreBackup, savedKeys, toBackup } from "@/lib/backup";
import { addCopy, fingerprint, listCopies, setCopyState, type SavedCopy } from "@/lib/saved-copies";

export const HOME = "https://chesstacticstrainer.com";
export const WWW = "https://www.chesstacticstrainer.com";

/** On www: fingerprint of the data that was last handed over. */
const HANDED_OVER_KEY = "ctt_handed_over";

const READY = "ctt-from-www:ready";
const DATA = "ctt-from-www:data";
const STORED = "ctt-from-www:stored";
const FAILED = "ctt-from-www:failed";

const FRAME_TIMEOUT_MS = 10_000;
const STORE_TIMEOUT_MS = 20_000;
/** IndexedDB can hang in some browsers. The app must still open. */
const LOOKUP_TIMEOUT_MS = 4_000;

export function isWww(): boolean {
  return window.location.origin === WWW;
}

export function isHome(): boolean {
  return window.location.origin === HOME;
}

// ── On www ──────────────────────────────────────────────────────────────────

/**
 * True when the browser is on its way to the bare domain. False means the app
 * should open here. Adding ?stay to a www link skips the move, which is the way
 * back to www's own data if it is ever needed.
 */
export async function leaveWww(send = sendToHome): Promise<boolean> {
  if (!isWww() || new URLSearchParams(window.location.search).has("stay")) return false;

  let keys: Record<string, string> = {};
  let alreadySent: string | null = null;
  try {
    keys = savedKeys();
    alreadySent = keys[HANDED_OVER_KEY] ?? null;
    delete keys[HANDED_OVER_KEY];
  } catch { /* storage is blocked, so there is nothing to take along */ }

  // Compared with the data itself rather than a yes/no flag: an older tab may
  // have gone on training here after the move.
  const id = fingerprint(keys);
  if (Object.keys(keys).length > 0 && alreadySent !== id) {
    if (!(await send(id, keys))) return false;
    try { localStorage.setItem(HANDED_OVER_KEY, id); } catch { /* sent again next time, and recognised there */ }
  }
  const { pathname, search, hash } = window.location;
  window.location.replace(HOME + pathname + search + hash);
  return true;
}

function sendToHome(id: string, keys: Record<string, string>): Promise<boolean> {
  return new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.src = `${HOME}/from-www`;
    frame.title = "Moving your progress";
    frame.hidden = true;

    let timer = window.setTimeout(() => finish(false), FRAME_TIMEOUT_MS);
    function finish(ok: boolean) {
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      frame.remove();
      resolve(ok);
    }
    function onMessage(e: MessageEvent) {
      if (e.origin !== HOME || e.source !== frame.contentWindow) return;
      if (e.data?.type === READY) {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => finish(false), STORE_TIMEOUT_MS);
        frame.contentWindow?.postMessage({ type: DATA, id, keys }, HOME);
      } else if (e.data?.id === id && e.data.type === STORED) {
        finish(true);
      } else if (e.data?.id === id && e.data.type === FAILED) {
        finish(false);
      }
    }
    window.addEventListener("message", onMessage);
    document.body.append(frame);
  });
}

// ── In the frame, on the bare domain ────────────────────────────────────────

/** Null unless the message is complete and undamaged. */
export function readHandover(data: unknown): { id: string; keys: Record<string, string> } | null {
  const d = data as { type?: unknown; id?: unknown; keys?: unknown } | null;
  if (d?.type !== DATA || typeof d.id !== "string" || !d.keys || typeof d.keys !== "object") return null;
  const keys = d.keys as Record<string, string>;
  if (!Object.values(keys).every((v) => typeof v === "string")) return null;
  return fingerprint(keys) === d.id ? { id: d.id, keys } : null;
}

/** Listen for www's data. Only stores it; the app puts it in place when it starts. */
export function receiveFromWww(): () => void {
  if (!isHome() || window.parent === window) return () => {};
  async function onMessage(e: MessageEvent) {
    if (e.origin !== WWW || e.source !== window.parent) return;
    const handover = readHandover(e.data);
    if (!handover) return;
    let type = STORED;
    try {
      await addCopy({ ...handover, from: new URL(WWW).hostname, savedAt: Date.now(), state: "new" });
    } catch {
      type = FAILED;
    }
    window.parent.postMessage({ type, id: handover.id }, WWW);
  }
  window.addEventListener("message", onMessage);
  window.parent.postMessage({ type: READY }, WWW);
  return () => window.removeEventListener("message", onMessage);
}

// ── On the bare domain, before the app starts ───────────────────────────────

/**
 * Put www's progress in place, but only if that cannot lose anything: every
 * entry already saved here must be identical in the copy. That is true when
 * nothing is saved yet, and also when an earlier attempt was cut off half-way.
 * A link to other devices is never in a copy, so a linked device is left alone.
 */
export function putInPlace(copy: SavedCopy): boolean {
  const here = Object.entries(everythingSaved()).filter(([key]) => isAppKey(key));
  if (!here.every(([key, value]) => copy.keys[key] === value)) return false;
  return restoreBackup(toBackup(copy.keys, copy.savedAt));
}

/** Deal with anything that arrived from www. Never throws, never hangs. */
export async function receiveWaitingCopies(): Promise<void> {
  if (!isHome()) return;
  try {
    const copies = await Promise.race([
      listCopies(),
      new Promise<SavedCopy[]>((resolve) => setTimeout(() => resolve([]), LOOKUP_TIMEOUT_MS)),
    ]);
    // Newest first, so if several are waiting the latest progress wins the empty spot.
    for (const copy of copies.filter((c) => c.state === "new")) {
      await setCopyState(copy, putInPlace(copy) ? "imported" : "kept");
    }
  } catch { /* the copy stays "new" and is picked up next time */ }
}
