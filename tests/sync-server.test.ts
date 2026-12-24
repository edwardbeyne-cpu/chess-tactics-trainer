import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { FakeDynamo } from "./fake-dynamo";
import { CLOCK_TOLERANCE_MS } from "@/lib/sync/schema";
import { createSyncHandler, type SyncHandler } from "@/server/sync/handler";
import { DynamoStore } from "@/server/sync/dynamo-store";
import { toLambda } from "@/server/sync/lambda";
import { MemoryStore } from "@/server/sync/memory-store";
import type { SyncStore } from "@/server/sync/store";

const NOW = Date.UTC(2026, 11, 24, 12);
const text = (bytes: number) => randomBytes(bytes).toString("base64url");
const profileId = () => text(16);
const secretText = () => text(32);

const meta = (solved = 1) => ({
  v: 1, epoch: { at: NOW, id: "e1" }, deletedSets: {}, solved: { d_laptop00: { "2026-12-24": solved } }, level: null, settings: {},
});
const layout = (label = "x", n = 3) => ({
  kind: "own", setNumber: 1, createdAt: NOW, label, targetRating: 1500, ratingFloor: 1500, ratingCeiling: 1700,
  puzzles: Array.from({ length: n }, (_, i) => ({
    id: `p${i}`, fen: "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", solution: ["a1a8"], rating: 1500, theme: text(60), source: "lichess",
  })),
});
const progress = (attempts = 1) => ({ cursor: 0, unlockedBlocks: 1, completedAt: null, rows: [["p0", attempts, 1, 4000, NOW, true, NOW, 0, NOW, null, NOW]] });

function client(handle: SyncHandler, id = profileId(), secret = secretText()) {
  const call = async (path: string, body: unknown, over: { secret?: string; method?: string; address?: string; raw?: Uint8Array; gzip?: boolean } = {}) => {
    const res = await handle(new Request(`https://site.test/api/sync/profiles${path}`, {
      method: over.method ?? "POST",
      headers: { ...(over.secret !== "" && { "X-Sync-Secret": over.secret ?? secret }), ...(over.gzip && { "Content-Encoding": "gzip" }) },
      body: (over.method ?? "POST") === "POST" ? (over.raw as BodyInit ?? JSON.stringify(body)) : undefined,
    }), over.address ?? "192.0.2.1");
    return { status: res.status, headers: res.headers, body: await res.json() };
  };
  return {
    id, secret, call,
    create: (over = {}) => call("", { id }, over),
    pull: (have: object = {}, over = {}) => call(`/${id}/pull`, { have }, over),
    push: (base: number, put: object, drop: string[] = [], over = {}) => call(`/${id}/push`, { base, put, drop }, over),
    replace: (next: string, over = {}) => call(`/${id}/secret`, { next }, over),
  };
}

const stores: Array<[string, () => SyncStore]> = [
  ["memory", () => new MemoryStore()],
  ["DynamoDB (simulated)", () => new DynamoStore("table", new FakeDynamo().client)],
];

describe.each(stores)("sync server with %s", (_, makeStore) => {
  const setup = (limits = {}) => {
    const handle = createSyncHandler({ store: makeStore(), now: () => NOW, limits });
    return { handle, me: client(handle) };
  };

  it("stores and returns the shared data", async () => {
    const { me } = setup();
    expect((await me.create()).body).toEqual({ rev: 0, now: NOW });
    expect((await me.pull()).body).toEqual({ rev: 0, now: NOW, same: [], parts: {} });
    const put = { meta: meta(), "layout:own_1_a": layout(), "progress:own_1_a": progress() };
    expect((await me.push(0, put)).body).toEqual({ rev: 1, now: NOW });
    expect((await me.pull()).body).toEqual({ rev: 1, now: NOW, same: [], parts: put });
  });

  it("only sends what the device does not have", async () => {
    const { me } = setup();
    await me.create();
    const put = { meta: meta(), "layout:own_1_a": layout(), "progress:own_1_a": progress() };
    await me.push(0, put);
    const hash = async (v: unknown) => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(v)))).toString("base64url").slice(0, 22);
    const { body } = await me.pull({ meta: await hash(meta(9)), "layout:own_1_a": await hash(put["layout:own_1_a"]), nonsense: "x" });
    expect(body.same).toEqual(["layout:own_1_a"]);
    expect(Object.keys(body.parts).sort()).toEqual(["meta", "progress:own_1_a"]);
  });

  it("accepts a change only on top of the latest one", async () => {
    const { me } = setup();
    await me.create();
    await me.push(0, { meta: meta(1) });
    expect(await me.push(0, { meta: meta(2) })).toMatchObject({ status: 409, body: { error: "conflict" } });
    const together = await Promise.all([2, 3, 4, 5].map((n) => me.push(1, { meta: meta(n) })));
    expect(together.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
    expect((await me.pull()).body.rev).toBe(2);
  });

  it("removes parts, and never leaves half a set", async () => {
    const { me } = setup();
    await me.create();
    await me.push(0, { meta: meta(), "layout:own_1_a": layout(), "progress:own_1_a": progress() });
    expect((await me.push(1, {}, ["progress:own_1_a"])).status).toBe(400);
    expect((await me.push(1, {}, ["meta"])).status).toBe(400);
    expect((await me.push(1, { "layout:own_2_b": layout() })).status).toBe(400);
    expect((await me.push(1, {}, ["progress:own_1_a", "layout:own_1_a"])).body.rev).toBe(2);
    expect(Object.keys((await me.pull()).body.parts)).toEqual(["meta"]);
  });

  it("never removes attempts, whatever an older version of the app asks for", async () => {
    const { me } = setup();
    await me.create();
    const attempts = { "drills:2026-12": [[NOW, "fork", "abc", 1300, 1, 5000]], "moments:2026-12": [[NOW, "live/123456:42", 1, 5000]] };
    await me.push(0, { meta: meta(), ...attempts });
    expect((await me.push(1, { meta: meta(2) }, ["moments:2026-12", "drills:2026-12"])).body).toEqual({ rev: 2, now: NOW });
    expect((await me.pull()).body.parts).toEqual({ meta: meta(2), ...attempts });
  });

  it("needs the right secret, and gives the same answer for a wrong one and an unknown profile", async () => {
    const { handle, me } = setup();
    await me.create();
    await me.push(0, { meta: meta() });
    const wrong = [
      await me.pull({}, { secret: secretText() }), await me.pull({}, { secret: "" }), await me.pull({}, { secret: "short" }),
      await me.push(1, { meta: meta(5) }, [], { secret: secretText() }), await me.replace(secretText(), { secret: secretText() }),
      await client(handle).pull(),
    ];
    for (const r of wrong) expect([r.status, r.body]).toEqual([401, { error: "auth" }]);
    expect((await me.pull()).body.parts.meta).toEqual(meta());
  });

  it("does not let anyone take over an existing profile", async () => {
    const { handle, me } = setup();
    await me.create();
    expect((await client(handle, me.id).create()).status).toBe(409);
    expect((await me.pull()).status).toBe(200);
  });

  it("replaces the secret at once", async () => {
    const { me } = setup();
    await me.create();
    await me.push(0, { meta: meta() });
    const next = secretText();
    expect((await me.replace(next)).status).toBe(200);
    expect((await me.pull()).status).toBe(401);
    expect((await me.push(1, { meta: meta(2) })).status).toBe(401);
    expect((await me.pull({}, { secret: next })).body.parts.meta).toEqual(meta());
  });

  it("limits new profiles per address and per day", async () => {
    const { handle } = setup({ newProfilesPerAddress: 2, newProfilesPerDay: 3 });
    const tries = [];
    for (const address of ["a", "a", "a", "b", "b"]) tries.push((await client(handle).create({ address })).status);
    expect(tries).toEqual([200, 200, 429, 200, 429]);
  });

  it("refuses anything that is not valid training data", async () => {
    const { me } = setup();
    await me.create();
    const set = (l: object, p: object = progress()) => ({ meta: meta(), "layout:own_1_a": l, "progress:own_1_a": p });
    const bad: Array<[string, object]> = [
      ["unknown part", { meta: meta(), other: 1 }],
      ["prototype tricks", JSON.parse('{"meta":{},"__proto__":{"x":1}}')],
      ["unknown field", { meta: { ...meta(), extra: 1 } }],
      ["wrong version", { meta: { ...meta(), v: 2 } }],
      ["unknown setting", { meta: { ...meta(), settings: { ctt_sub_tier: { at: NOW, value: "2" } } } }],
      ["bad setting", { meta: { ...meta(), settings: { ctt_board_theme: { at: NOW, value: "<b>" } } } }],
      ["script link", set({ ...layout(), puzzles: [{ ...layout().puzzles[0], meta: { gameUrl: "javascript:alert(1)" } }] })],
      ["bad position", set({ ...layout(), puzzles: [{ ...layout().puzzles[0], fen: "nonsense" }] })],
      ["repeated puzzle", set({ ...layout(), puzzles: [layout().puzzles[0], layout().puzzles[0]] })],
      ["attempt from the future", set(layout(), { ...progress(), rows: [["p0", 1, 1, 4000, NOW + 3_600_000, null, null, null, null, null, null]] })],
      ["row from an older version", set(layout(), { ...progress(), rows: [["p0", 1, 1, 4000, NOW, null, null, null, null, null]] })],
      ["setting from the future", { meta: { ...meta(), settings: { ctt_board_theme: { at: NOW + 3_600_000, value: "blue" } } } }],
      ["too many puzzles", set(layout("x", 5001))],
      ["not a number", set(layout(), { ...progress(), cursor: "0" })],
      ["markup in a moment", { meta: meta(), "moments:2026-12": [[NOW, "<b>:1", 1, 5000]] }],
      ["moment attempt with a field too many", { meta: meta(), "moments:2026-12": [[NOW, "live/1:1", 1, 5000, 1]] }],
      ["moment attempt in the wrong month", { meta: meta(), "moments:2026-11": [[NOW, "live/1:1", 1, 5000]] }],
      ["moment attempt from the future", { meta: meta(), "moments:2026-12": [[NOW + 3_600_000, "live/1:1", 1, 5000]] }],
    ];
    for (const [why, put] of bad) expect((await me.push(0, put)).status, why).toBe(400);
    expect((await me.push(0, { meta: meta() }, ["../x"])).status).toBe(400);
    expect((await me.call(`/${me.id}/push`, { base: 0, put: { meta: meta() }, drop: [], more: 1 })).status).toBe(400);
    expect((await me.call(`/${me.id}/push`, [])).status).toBe(400);
    expect((await me.pull()).body.rev).toBe(0);
  });

  it("takes dates from a clock that is a few minutes ahead", async () => {
    const { me } = setup();
    await me.create();
    const rows = [["p0", 1, 1, 4000, NOW + CLOCK_TOLERANCE_MS, true, null, null, null, null, null]];
    expect((await me.push(0, { meta: meta(), "layout:own_1_a": layout(), "progress:own_1_a": { ...progress(), rows } })).status).toBe(200);
  });

  it("limits the size of a request, packed or not", async () => {
    const { me } = setup({ bodyBytes: 20_000, unpackedBytes: 50_000 });
    await me.create();
    const packed = (v: unknown) => ({ gzip: true, raw: new Uint8Array(gzipSync(JSON.stringify(v))) });
    expect((await me.push(0, {}, [], packed({ base: 0, put: { meta: meta() }, drop: [] }))).status).toBe(200);
    expect((await me.push(1, { meta: { ...meta(), x: "y".repeat(30_000) } })).status).toBe(413);
    expect((await me.push(1, {}, [], packed({ x: "y".repeat(1_000_000) }))).status).toBe(413);
    expect((await me.push(1, {}, [], { gzip: true, raw: new Uint8Array([1, 2, 3]) })).status).toBe(400);
  });

  it("answers other addresses and methods with 404", async () => {
    const { handle, me } = setup();
    await me.create();
    expect((await me.call(`/${me.id}/pull`, {}, { method: "GET" })).status).toBe(404);
    expect((await me.call(`/${me.id}/erase`, {})).status).toBe(404);
    expect((await handle(new Request("https://site.test/api/other", { method: "POST" }))).status).toBe(404);
  });

  it("never repeats the secret or the data in an error", async () => {
    const { me } = setup();
    await me.create();
    const answers = [await me.create(), await me.push(0, { meta: { private: "note" } }), await me.pull({}, { secret: me.secret.slice(1) })];
    for (const a of answers) expect(Object.keys(a.body)).toEqual(["error"]);
  });
});

describe("sync server on DynamoDB (simulated)", () => {
  const setup = () => {
    const db = new FakeDynamo();
    const handle = createSyncHandler({ store: new DynamoStore("table", db.client), now: () => NOW });
    return { db, me: client(handle) };
  };

  it("stores no secret and no address", async () => {
    const { db, me } = setup();
    await me.create({ address: "192.0.2.77" });
    await me.push(0, { meta: meta() });
    const everything = JSON.stringify([...db.items]);
    expect(everything).not.toContain(me.secret);
    expect(everything).not.toContain("192.0.2.77");
  });

  it("cuts a part that is too large for one item, and cleans up when it shrinks", async () => {
    const { db, me } = setup();
    await me.create();
    const big = layout("big", 5000);
    for (const p of big.puzzles) p.theme = text(75);
    expect((await me.push(0, { meta: meta(), "layout:own_1_a": big, "progress:own_1_a": progress() })).status).toBe(200);
    expect(db.items.has(`PROFILE#${me.id}|PART#layout:own_1_a#1`)).toBe(true);
    expect(db.largestItem).toBeLessThan(400_000);
    db.skipKeys = 2;
    expect((await me.pull()).body.parts["layout:own_1_a"]).toEqual(big);
    await me.push(1, { "layout:own_1_a": layout() });
    expect(db.items.has(`PROFILE#${me.id}|PART#layout:own_1_a#1`)).toBe(false);
    await me.push(2, {}, ["layout:own_1_a", "progress:own_1_a"]);
    expect([...db.items.keys()].filter((k) => k.includes("PART#"))).toEqual([`PROFILE#${me.id}|PART#meta#0`]);
  });

  it("never returns a mixture when a push lands in the middle of a pull", async () => {
    const { db, me } = setup();
    await me.create();
    await me.push(0, { meta: meta(1), "layout:own_1_a": layout("one"), "progress:own_1_a": progress(1) });
    let once = true;
    db.beforeBatchGet = async () => {
      if (!once) return;
      once = false;
      await me.push(1, { meta: meta(2), "progress:own_1_a": progress(2) });
    };
    const { body } = await me.pull();
    expect(body.rev).toBe(2);
    expect([body.parts.meta, body.parts["progress:own_1_a"]]).toEqual([meta(2), progress(2)]);
  });

  it("takes the largest push the app sends in one transaction", async () => {
    const { db, me } = setup();
    await me.create();
    const put: Record<string, object> = { meta: meta() };
    for (let i = 0; i < 39; i++) Object.assign(put, { [`layout:own_${i}_a`]: layout(), [`progress:own_${i}_a`]: progress() });
    expect((await me.push(0, put)).status).toBe(200);
    expect(db.largestTransaction).toBeLessThanOrEqual(100);
    expect(Object.keys((await me.pull()).body.parts)).toHaveLength(79);
  });
});

describe("Lambda entry point", () => {
  it("passes a request through in both encodings, with the caller's address", async () => {
    const seen: string[] = [];
    const inner = createSyncHandler({ store: new MemoryStore(), now: () => NOW });
    const lambda = toLambda((request, address) => { seen.push(address ?? ""); return inner(request, address); });
    const [id, secret] = [profileId(), secretText()];
    const event = (path: string, body: string, base64: boolean, headers = {}) => ({
      rawPath: `/api/sync/profiles${path}`, rawQueryString: "", isBase64Encoded: base64, body,
      headers: { "x-sync-secret": secret, "accept-encoding": "gzip, br", ...headers },
      requestContext: { domainName: "abc.example.test", http: { method: "POST", sourceIp: "192.0.2.9" } },
    });
    const read = (r: { body: string }) => JSON.parse(Buffer.from(r.body, "base64").toString());
    expect(read(await lambda(event("", JSON.stringify({ id }), false)))).toEqual({ rev: 0, now: NOW });
    const packed = gzipSync(JSON.stringify({ base: 0, put: { meta: meta() }, drop: [] })).toString("base64");
    const pushed = await lambda(event(`/${id}/push`, packed, true, { "content-encoding": "gzip" }));
    expect([pushed.statusCode, read(pushed).rev]).toEqual([200, 1]);
    expect((await lambda(event("/x", "{}", false))).statusCode).toBe(404);
    expect(new Set(seen)).toEqual(new Set(["192.0.2.9"]));
  });
});
