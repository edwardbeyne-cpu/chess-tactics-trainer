/**
 * The sync API: standard Request in, standard Response out.
 *
 *   POST /api/sync/profiles               { id }              start sharing
 *   POST /api/sync/profiles/:id/pull      { have }            read what differs
 *   POST /api/sync/profiles/:id/push      { base, put, drop } save changes
 *   POST /api/sync/profiles/:id/secret    { next }            replace the secret
 *
 * The secret comes in a header and nowhere else, so it cannot end up in an
 * access log. Only its hash is stored. Nothing here logs a request, and errors
 * carry a code and no details.
 *
 * The header is not Authorization, because CloudFront removes that one, or puts
 * its own signature there, on the way to a Lambda function.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { isCompletePartList, isPartKey, isValidPart, LIMITS, logOf, MAX_AHEAD_MS } from "../../lib/sync/schema.ts";
import { TooLarge, type Blobs, type PartInfo, type Profile, type SyncStore } from "./store.ts";

const ROUTE = /^\/api\/sync\/profiles(?:\/([\w-]{22})\/(pull|push|secret))?\/?$/;
const PROFILE_ID = /^[\w-]{22}$/;
const SECRET = /^[\w-]{43}$/;
const DAY_MS = 86_400_000;
const READ_TRIES = 6;

export interface ServerLimits {
  /** Request body as sent, and after unpacking. */
  bodyBytes: number;
  unpackedBytes: number;
  partsPerPush: number;
  /** All parts of one profile, as JSON text. */
  profileChars: number;
  newProfilesPerAddress: number;
  newProfilesPerDay: number;
}

const DEFAULTS: ServerLimits = {
  bodyBytes: 4_000_000,
  unpackedBytes: 12_000_000,
  partsPerPush: 80,
  profileChars: 60_000_000,
  newProfilesPerAddress: 10,
  newProfilesPerDay: 300,
};

export interface HandlerOptions {
  store: SyncStore;
  now?: () => number;
  limits?: Partial<ServerLimits>;
}

/** `address` is the caller's network address, only used to limit new profiles. */
export type SyncHandler = (request: Request, address?: string) => Promise<Response>;

type Code = "auth" | "invalid" | "too-large" | "conflict" | "busy" | "exists" | "not-found" | "unavailable";
const STATUS: Record<Code, number> = {
  auth: 401, invalid: 400, "too-large": 413, conflict: 409, busy: 429, exists: 409, "not-found": 404, unavailable: 503,
};

class Refusal extends Error {
  readonly code: Code;
  constructor(code: Code) {
    super(code);
    this.code = code;
  }
}

/** A plain hash is enough: the secret is 256 random bits, which cannot be guessed from a list. */
const hashSecret = (secret: string): string => createHash("sha256").update(secret).digest("base64url");
const fingerprint = (text: string): string => createHash("sha256").update(text).digest("base64url").slice(0, 22);

function readSecret(request: Request): string {
  const secret = request.headers.get("x-sync-secret") ?? "";
  if (!SECRET.test(secret)) throw new Refusal("auth");
  return secret;
}

type BodyLimit = Pick<ServerLimits, "bodyBytes" | "unpackedBytes">;
/** For requests that only carry an id. The first of them comes from people without a profile. */
const SMALL: BodyLimit = { bodyBytes: 1000, unpackedBytes: 1000 };

async function readBody(request: Request, limits: BodyLimit): Promise<Record<string, unknown>> {
  if (Number(request.headers.get("content-length") ?? 0) > limits.bodyBytes) throw new Refusal("too-large");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limits.bodyBytes) {
      await reader.cancel();
      throw new Refusal("too-large");
    }
    chunks.push(value);
  }
  let raw = Buffer.concat(chunks);
  if (request.headers.get("content-encoding") === "gzip") {
    try {
      raw = gunzipSync(raw, { maxOutputLength: limits.unpackedBytes });
    } catch (e) {
      throw new Refusal((e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" ? "too-large" : "invalid");
    }
  }
  let body: unknown;
  try { body = JSON.parse(raw.toString("utf8")); } catch { throw new Refusal("invalid"); }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Refusal("invalid");
  return body as Record<string, unknown>;
}

const onlyKeys = (body: Record<string, unknown>, ...keys: string[]): boolean => Object.keys(body).every((k) => keys.includes(k));
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function createSyncHandler({ store, now = Date.now, limits: custom }: HandlerOptions): SyncHandler {
  const limits = { ...DEFAULTS, ...custom };

  function reply(request: Request, status: number, json: string): Response {
    const headers = new Headers({
      "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    });
    if (json.length < 1000 || !/\bgzip\b/.test(request.headers.get("accept-encoding") ?? "")) return new Response(json, { status, headers });
    headers.set("Content-Encoding", "gzip");
    return new Response(new Uint8Array(gzipSync(json)), { status, headers });
  }

  async function signIn(id: string, secret: string): Promise<Profile> {
    const profile = await store.read(id);
    // An unknown profile takes the same path and gives the same answer as a wrong secret.
    const expected = Buffer.from(profile?.secretHash ?? hashSecret(""));
    const given = Buffer.from(hashSecret(secret));
    const matches = expected.length === given.length && timingSafeEqual(expected, given);
    if (!profile || !matches) throw new Refusal("auth");
    return profile;
  }

  async function create(request: Request, address: string): Promise<object> {
    const secret = readSecret(request);
    const { id, ...rest } = await readBody(request, SMALL);
    if (typeof id !== "string" || !PROFILE_ID.test(id) || Object.keys(rest).length) throw new Refusal("invalid");
    const day = new Date(now()).toISOString().slice(0, 10);
    const forgetAt = now() + 2 * DAY_MS;
    // Hashed with the day: enough to count, useless for following anybody.
    const from = fingerprint(`${day} ${address}`);
    if (!(await store.countUp(`new:${day}:${from}`, limits.newProfilesPerAddress, forgetAt))) throw new Refusal("busy");
    if (!(await store.countUp(`new:${day}`, limits.newProfilesPerDay, forgetAt))) throw new Refusal("busy");
    if (!(await store.create(id, hashSecret(secret), now()))) throw new Refusal("exists");
    return { rev: 0, now: now() };
  }

  async function pull(request: Request, id: string): Promise<string> {
    const secret = readSecret(request);
    const body = await readBody(request, limits);
    const have = body.have;
    if (!onlyKeys(body, "have") || !isRecord(have) || !Object.values(have).every((h) => typeof h === "string")) throw new Refusal("invalid");
    for (let n = 0; n < READ_TRIES; n++) {
      const profile = await signIn(id, secret);
      const keys = Object.keys(profile.parts);
      const same = keys.filter((key) => Object.hasOwn(have, key) && have[key] === profile.parts[key].hash);
      const blobs = await store.readParts(id, profile, keys.filter((key) => !same.includes(key)));
      if (!blobs) continue; // saved again in between
      const parts = [...blobs].map(([key, blob]) => `${JSON.stringify(key)}:${gunzipSync(blob).toString("utf8")}`);
      return `{"rev":${profile.rev},"now":${now()},"same":${JSON.stringify(same)},"parts":{${parts.join(",")}}}`;
    }
    throw new Refusal("unavailable");
  }

  async function push(request: Request, id: string): Promise<object> {
    const profile = await signIn(id, readSecret(request));
    const body = await readBody(request, limits);
    const { base, put, drop } = body;
    if (!onlyKeys(body, "base", "put", "drop") || !Number.isInteger(base) || !isRecord(put) || !Array.isArray(drop)) throw new Refusal("invalid");
    if (!drop.every((key) => typeof key === "string" && isPartKey(key))) throw new Refusal("invalid");
    const changed = Object.entries(put);
    if (changed.length > limits.partsPerPush) throw new Refusal("too-large");
    if (base !== profile.rev) throw new Refusal("conflict");

    const parts: Record<string, PartInfo> = { ...profile.parts };
    // Attempts are only ever added. A page that has been open since before a kind of
    // attempt existed doesn't know those parts, and asks to remove them.
    for (const key of drop as string[]) if (!logOf(key)) delete parts[key];
    const blobs: Blobs = new Map();
    for (const [key, value] of changed) {
      if (!isPartKey(key) || !isValidPart(key, value, now(), MAX_AHEAD_MS)) throw new Refusal("invalid");
      const text = JSON.stringify(value);
      if (text.length > LIMITS.partChars) throw new Refusal("too-large");
      parts[key] = { hash: fingerprint(text), size: text.length };
      blobs.set(key, gzipSync(text));
    }
    if (!isCompletePartList(Object.keys(parts))) throw new Refusal("invalid");
    if (Object.values(parts).reduce((n, p) => n + p.size, 0) > limits.profileChars) throw new Refusal("too-large");
    if (!(await store.write(id, { from: profile, parts, put: blobs, now: now() }))) throw new Refusal("conflict");
    return { rev: profile.rev + 1, now: now() };
  }

  async function replaceSecret(request: Request, id: string): Promise<object> {
    const secret = readSecret(request);
    const profile = await signIn(id, secret);
    const { next, ...rest } = await readBody(request, SMALL);
    if (typeof next !== "string" || !SECRET.test(next) || next === secret || Object.keys(rest).length) throw new Refusal("invalid");
    if (!(await store.replaceSecret(id, profile.secretHash, hashSecret(next), now()))) throw new Refusal("auth");
    return { now: now() };
  }

  return async (request, address = "unknown") => {
    try {
      const route = ROUTE.exec(new URL(request.url).pathname);
      if (!route || request.method !== "POST") throw new Refusal("not-found");
      const [, id, action] = route;
      const result = !id ? await create(request, address)
        : action === "pull" ? await pull(request, id)
        : action === "push" ? await push(request, id)
        : await replaceSecret(request, id);
      return reply(request, 200, typeof result === "string" ? result : JSON.stringify(result));
    } catch (e) {
      // A database error may quote the request, so only its kind gets out.
      const code: Code = e instanceof Refusal ? e.code : e instanceof TooLarge ? "too-large" : "unavailable";
      return reply(request, STATUS[code], JSON.stringify({ error: code }));
    }
  };
}
