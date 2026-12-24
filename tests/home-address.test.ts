import { beforeEach, describe, expect, it, vi } from "vitest";
import { installBrowser, type FakeStorage } from "./browser-stub";
import type { SavedCopy } from "@/lib/saved-copies";

// IndexedDB itself is covered by `npm run check:site`; here it is a plain list.
const copies = vi.hoisted(() => ({ list: [] as SavedCopy[] }));
vi.mock("@/lib/saved-copies", async (original) => ({
  ...(await original<typeof import("@/lib/saved-copies")>()),
  listCopies: async () => [...copies.list].sort((a, b) => b.savedAt - a.savedAt),
  setCopyState: async (copy: SavedCopy, state: SavedCopy["state"]) => {
    copies.list = copies.list.map((c) => (c.id === copy.id ? { ...c, state } : c));
  },
}));

import { HOME, WWW, leaveWww, putInPlace, readHandover, receiveWaitingCopies } from "@/lib/home-address";
import { describeKeys, fingerprint } from "@/lib/saved-copies";

let storage: FakeStorage;
const replace = vi.fn();
function visit(url: string) {
  const u = new URL(url);
  Object.assign(globalThis, { location: { origin: u.origin, hostname: u.hostname, pathname: u.pathname, search: u.search, hash: u.hash, replace } });
}
const all = () => Object.fromEntries(Array.from({ length: storage.length }, (_, i) => [storage.key(i)!, storage.getItem(storage.key(i)!)!]));
const copyOf = (keys: Record<string, string>, savedAt = 1): SavedCopy => ({ id: fingerprint(keys), from: "www.chesstacticstrainer.com", savedAt, keys, state: "new" });

beforeEach(() => {
  storage = installBrowser();
  copies.list = [];
  replace.mockClear();
});

describe("leaving www", () => {
  it("hands over once, then goes to the same page on the bare domain", async () => {
    visit(`${WWW}/app/training?a=1#b`);
    storage.setItem("ctt_woodpecker", "mine");
    const send = vi.fn(async () => true);
    expect(await leaveWww(send)).toBe(true);
    expect(send).toHaveBeenCalledWith(fingerprint({ ctt_woodpecker: "mine" }), { ctt_woodpecker: "mine" });
    expect(replace).toHaveBeenCalledWith(`${HOME}/app/training?a=1#b`);
    expect(storage.getItem("ctt_woodpecker")).toBe("mine");

    expect(await leaveWww(send)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);

    storage.setItem("ctt_woodpecker", "trained more in an old tab");
    await leaveWww(send);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("never takes the link to other devices along", async () => {
    visit(`${WWW}/app/training`);
    storage.setItem("ctt_woodpecker", "mine");
    storage.setItem("ctt_sync_link", "secret");
    const send = vi.fn(async () => true);
    await leaveWww(send);
    expect(send).toHaveBeenCalledWith(fingerprint({ ctt_woodpecker: "mine" }), { ctt_woodpecker: "mine" });
  });

  it("stays, with everything as it was, when the handover fails", async () => {
    visit(`${WWW}/app/training`);
    storage.setItem("ctt_woodpecker", "mine");
    expect(await leaveWww(async () => false)).toBe(false);
    expect(replace).not.toHaveBeenCalled();
    expect(all()).toEqual({ ctt_woodpecker: "mine" });
  });

  it.each([
    "http://localhost:3000/app/training", "https://chess-tactics-trainer-v2.vercel.app/", "https://d111.cloudfront.net/",
    HOME, "http://www.chesstacticstrainer.com/", "https://www.chesstacticstrainer.com.evil.example/", `${WWW}/app/training?stay`,
  ])("does nothing on %s", async (url) => {
    visit(url);
    storage.setItem("ctt_woodpecker", "mine");
    const send = vi.fn(async () => true);
    expect(await leaveWww(send)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("arriving on the bare domain", () => {
  it("fills an empty browser", async () => {
    visit(HOME);
    copies.list = [copyOf({ ctt_woodpecker: "www" })];
    await receiveWaitingCopies();
    expect(all()).toEqual({ ctt_woodpecker: "www" });
    expect(copies.list[0].state).toBe("imported");
  });

  it("never touches progress that is already here", async () => {
    visit(HOME);
    storage.setItem("ctt_custom_username", "me");
    copies.list = [copyOf({ ctt_woodpecker: "www" })];
    await receiveWaitingCopies();
    expect(all()).toEqual({ ctt_custom_username: "me" });
    expect(copies.list[0]).toMatchObject({ state: "kept", keys: { ctt_woodpecker: "www" } });
  });

  it("leaves a linked device alone, even when its progress is the same", () => {
    storage.setItem("ctt_a", "1");
    storage.setItem("ctt_sync_link", "secret");
    expect(putInPlace(copyOf({ ctt_a: "1" }))).toBe(false);
    expect(storage.getItem("ctt_sync_link")).toBe("secret");
  });

  it("finishes an import that was cut off half-way", () => {
    const keys = { ctt_a: "1", ctt_b: "2", ctt_c: "3" };
    storage.setItem("ctt_a", "1");
    expect(putInPlace(copyOf(keys))).toBe(true);
    expect(all()).toEqual(keys);
  });

  it("looks at a copy only once, so switching account does not bring it back", async () => {
    visit(HOME);
    copies.list = [{ ...copyOf({ ctt_a: "1" }), state: "seen" }];
    await receiveWaitingCopies();
    expect(all()).toEqual({});
  });

  it("puts the newest of several waiting copies in place and keeps the others", async () => {
    visit(HOME);
    copies.list = [copyOf({ ctt_a: "old" }, 1), copyOf({ ctt_a: "new" }, 2)];
    await receiveWaitingCopies();
    expect(all()).toEqual({ ctt_a: "new" });
    expect(copies.list.map((c) => c.state)).toEqual(["kept", "imported"]);
  });

  it("leaves nothing half-written when the browser is out of space", () => {
    const original = storage.setItem.bind(storage);
    storage.setItem = (k, v) => { if (k === "ctt_woodpecker") throw new Error("QuotaExceededError"); original(k, v); };
    expect(putInPlace(copyOf({ ctt_a: "1", ctt_woodpecker: "big" }))).toBe(false);
    expect(all()).toEqual({});
  });

  it("does nothing on other addresses", async () => {
    visit("http://localhost:3000/");
    copies.list = [copyOf({ ctt_a: "1" })];
    await receiveWaitingCopies();
    expect(all()).toEqual({});
  });
});

describe("the message from www", () => {
  const keys = { ctt_a: "1" };
  const good = { type: "ctt-from-www:data", id: fingerprint(keys), keys };
  it("is accepted when complete", () => expect(readHandover(good)).toEqual({ id: good.id, keys }));
  it.each([
    null, "text", {}, { ...good, type: "other" }, { ...good, keys: null }, { ...good, keys: { ctt_a: 1 } },
    { ...good, keys: { ctt_a: "damaged" } },
  ])("is ignored otherwise: %j", (data) => expect(readHandover(data)).toBeNull());
});

describe("telling two sets of progress apart", () => {
  it("counts mastered puzzles and finds the last training day", () => {
    const puzzles = [
      { attempts: 1, bestTimeMs: 4000, lastAttemptAt: 50 },
      { attempts: 3, bestTimeMs: 25_000, lastAttemptAt: 70 },
      { attempts: 0, bestTimeMs: null, lastAttemptAt: 0 },
    ];
    const store = JSON.stringify({ version: 1, sets: [{ kind: "speed", puzzles }], solvedByDay: {} });
    expect(describeKeys({ ctt_custom_username: "me", ctt_woodpecker: store })).toEqual({ username: "me", mastered: 1, lastTrainedAt: 70 });
    expect(describeKeys({ ctt_woodpecker: "broken" })).toEqual({ username: null, mastered: 0, lastTrainedAt: null });
  });
});
