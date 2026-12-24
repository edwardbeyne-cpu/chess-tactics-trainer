/** Talks to the sync server. Error texts never contain the link or the data. */

import type { Parts } from "./parts";

/** Always on the site's own address, so the browser keeps other sites away from it. */
const API = "/api/sync";
const TIMEOUT_MS = 20_000;

export type Credentials = { profile: string; secret: string };

/**
 * offline   no answer from the sync server (also: there is none on this site)
 * auth      the link is not valid, or was replaced
 * conflict  another device was first; pull and try again
 * busy      too many new links were made today
 * refused   the server does not accept this data
 */
export type ApiProblem = "offline" | "auth" | "conflict" | "busy" | "refused";

export class ApiError extends Error {
  readonly problem: ApiProblem;
  constructor(problem: ApiProblem) {
    super(`sync: ${problem}`);
    this.problem = problem;
  }
}

/** Browsers refuse a request that outlives its page when it is larger than 64 KB. */
export const LAST_REQUEST_LIMIT = 60_000;

const KNOWN_PROBLEMS: Record<string, ApiProblem> = { auth: "auth", conflict: "conflict", busy: "busy", invalid: "refused", "too-large": "refused" };

async function gzip(text: string): Promise<ArrayBuffer | null> {
  if (typeof CompressionStream === "undefined") return null;
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

async function call<T>(path: string, who: Credentials, body: string, last = false): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json", "X-Sync-Secret": who.secret };
  // No waiting before the last request of a page: it might never be sent.
  const packed = last || body.length < 2000 ? null : await gzip(body);
  if (packed) {
    headers["Content-Encoding"] = "gzip";
    // As JSON, a gateway might treat the packed bytes as text and damage them.
    headers["Content-Type"] = "application/octet-stream";
  }
  const giveUp = new AbortController();
  const timer = last ? null : setTimeout(() => giveUp.abort(), TIMEOUT_MS);
  let answer: unknown;
  let ok = false;
  try {
    const res = await fetch(`${API}/profiles${path}`, {
      method: "POST", headers, body: packed ?? body, keepalive: last, signal: giveUp.signal,
      cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
    });
    ok = res.ok;
    // A site without the server answers with a web page, or nothing useful.
    answer = await res.json();
  } catch {
    throw new ApiError("offline");
  } finally {
    if (timer) clearTimeout(timer);
  }
  const fields = (typeof answer === "object" && answer !== null ? answer : {}) as { error?: unknown; now?: unknown };
  if (ok && typeof fields.now === "number") return answer as T;
  throw new ApiError((typeof fields.error === "string" && KNOWN_PROBLEMS[fields.error]) || "offline");
}

/** Same fingerprint as on the server, or null where the browser has no hashing (plain http). */
async function fingerprints(parts: Parts): Promise<Record<string, string>> {
  if (typeof crypto === "undefined" || !crypto.subtle) return {};
  const out: Record<string, string> = {};
  await Promise.all([...parts].map(async ([key, text]) => {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    out[key] = btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, "-").replace(/\//g, "_").slice(0, 22);
  }));
  return out;
}

const CLOCK_TOLERANCE_MS = 10 * 60_000;

/** Beyond some minutes, "the most recent attempt" would mean the wrong thing. */
export function clockIsWrong(serverNow: number): boolean {
  return Math.abs(Date.now() - serverNow) > CLOCK_TOLERANCE_MS;
}

export async function createProfile(who: Credentials): Promise<{ now: number }> {
  return call<{ now: number }>("", who, JSON.stringify({ id: who.profile }));
}

export interface Pulled { rev: number; now: number; parts: Parts }

/** Everything on the server. Parts that match `have` are not sent again. */
export async function pull(who: Credentials, have: Parts): Promise<Pulled> {
  const res = await call<{ rev: number; now: number; parts: Record<string, unknown>; same: string[] }>(
    `/${who.profile}/pull`, who, JSON.stringify({ have: await fingerprints(have) })
  );
  const parts: Parts = new Map(Object.entries(res.parts).map(([key, value]) => [key, JSON.stringify(value)]));
  for (const key of res.same) parts.set(key, have.get(key) ?? "null");
  return { rev: res.rev, now: res.now, parts };
}

export interface Change { put: Parts; drop: string[] }

/** The body is put together by hand because the parts are JSON text already. */
export function pushBody(base: number, change: Change): string {
  const put = [...change.put].map(([key, text]) => `${JSON.stringify(key)}:${text}`).join(",");
  return `{"base":${base},"put":{${put}},"drop":${JSON.stringify(change.drop)}}`;
}

export async function push(who: Credentials, body: string, last = false): Promise<{ rev: number }> {
  return call<{ rev: number; now: number }>(`/${who.profile}/push`, who, body, last);
}

export async function replaceSecret(who: Credentials, next: string): Promise<void> {
  await call(`/${who.profile}/secret`, who, JSON.stringify({ next }));
}
