/** Several devices, each with its own storage and engine, against the real server code. */
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeStorage } from "./browser-stub";
import { buildFullBackup, parseBackup, restoreBackup } from "@/lib/backup";
import { loadDrills, recordDrill } from "@/lib/drill-log";
import { drillStats } from "@/lib/drills";
import { loadAttempts, recordAttempt } from "@/lib/moment-log";
import { standings } from "@/lib/moment-practice";
import { getTacticsRatingData, updateTacticsRating } from "@/lib/storage";
import { SyncEngine } from "@/lib/sync/engine";
import { linkUrl, parseLink } from "@/lib/sync/link";
import { copyAsFile, readLink, readLocal, safetyCopies } from "@/lib/sync/local";
import { wasTried } from "@/lib/sync/merge";
import { completeJoin, previewJoin, replaceLink, SetupError, turnOn, type Side } from "@/lib/sync/setup";
import * as wp from "@/lib/woodpecker";
import { createSyncHandler } from "@/server/sync/handler";
import { MemoryStore } from "@/server/sync/memory-store";

const FAST = 5_000;
/** Right, but too slow to master: the puzzle can still be mastered the same day. */
/** Solved again, and quicker: that counts, and shows which attempt was kept. */
const FASTER = { solveTimeMs: 3_000 };
/** More with SYNC_SEEDS=40 when the merge rules change. */
const SEEDS = Array.from({ length: Number(process.env.SYNC_SEEDS ?? 3) }, (_, i) => i + 1);
const SLOW = 20_000;

let serverStore: MemoryStore;
let requests: string[] = [];
/** Runs inside the next request to this path, for things that happen at an awkward moment. */
let during: { path: string; run: () => Promise<void> | void } | null = null;
let loseAnswer: string | null = null;
let serverClock = 0;

class Device {
  readonly storage = new FakeStorage();
  engine = new SyncEngine();
  online = true;

  on<T>(work: () => T): T {
    Object.assign(globalThis, {
      localStorage: this.storage, window: globalThis,
      fetch: async (url: string, init: RequestInit) => {
        if (!this.online) throw new TypeError("offline");
        const path = url.slice(url.lastIndexOf("/") + 1);
        requests.push(path);
        if (during?.path === path) { const { run } = during; during = null; await run(); }
        const handle = createSyncHandler({ store: serverStore, now: () => Date.now() + serverClock });
        const response = await handle(new Request(`https://site.test${url}`, init), "192.0.2.1");
        if (loseAnswer === path) { loseAnswer = null; throw new TypeError("connection lost"); }
        return response;
      },
    });
    return work();
  }

  async sync() { await this.on(() => this.engine.sync()); return this.phase; }
  get phase() { return this.engine.getStatus().phase; }
  get store() { return this.on(() => wp.loadStore()); }
  get set() { return wp.defaultSet(this.store, "speed")!; }

  /** Close the page and open it again. */
  reload() { this.engine = new SyncEngine(); }

  async build(username = "tester", level = 1700) {
    this.storage.setItem("ctt_custom_username", username);
    this.storage.setItem("ctt_tactics_rating", JSON.stringify({
      tacticsRating: level, tacticsRatingStart: level, tacticsRatingHistory: [], totalPuzzlesRated: 40, lastMilestoneAt: level,
    }));
    await this.on(async () => wp.ensureActiveSets(wp.loadStore()));
    return this;
  }

  attempt(setId: string, puzzleId: string, over: Partial<wp.AttemptInput> = {}) {
    pass(1);
    return this.on(() => {
      const store = wp.loadStore();
      const index = store.sets.find((s) => s.id === setId)!.puzzles.findIndex((p) => p.id === puzzleId);
      return wp.recordAttempt(store, { setId, index, correct: true, usedHint: false, isRetry: false, solveTimeMs: FAST, ...over })!;
    });
  }

  train(count: number, over: Partial<wp.AttemptInput> = {}) {
    for (let n = 0; n < count; n++) {
      const store = this.store;
      const next = wp.nextUp(store, wp.defaultSet(store, "speed")!)!;
      this.attempt(next.setId, store.sets.find((s) => s.id === next.setId)!.puzzles[next.index].id, over);
    }
  }

  drill(type: string, count: number, clean = true) {
    for (let n = 0; n < count; n++) {
      pass(1);
      this.on(() => recordDrill({ type, id: `${type}${loadDrills().log.length}${Math.round(Math.random() * 1e6)}`, rating: 1300, clean, ms: 5000, level: 1357 }));
    }
  }
  get drills() { return this.on(() => loadDrills().log); }

  redo(id: string, clean = true) { pass(1); this.on(() => recordAttempt(id, clean, 5000)); }
  get moments() { return this.on(loadAttempts); }

  async share() {
    await this.on(() => turnOn(this.engine));
    return this.on(() => ({ ...readLink()! }));
  }

  async join(from: Device, keep?: Side) {
    const { profile, secret } = from.on(() => readLink()!);
    const preview = await this.on(() => previewJoin({ profile, secret }));
    await this.on(() => completeJoin(this.engine, preview, keep ?? preview.suggested));
    return preview;
  }

  /** Everything that should be the same on every device. */
  shared() {
    const doc = this.on(() => readLocal(readLink()!.device, Date.now()));
    const solved = Object.fromEntries(Object.entries(doc.solved).filter(([, days]) => Object.keys(days).length).sort());
    return JSON.parse(JSON.stringify({ ...doc, solved, sets: [...doc.sets].sort((a, b) => (a.id < b.id ? -1 : 1)) }));
  }
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Do something on a device whose clock is this far ahead of the real time. */
async function withClock<T>(ahead: number, work: () => T): Promise<Awaited<T>> {
  vi.setSystemTime(Date.now() + ahead);
  serverClock = -ahead;
  try {
    return await work();
  } finally {
    vi.setSystemTime(Date.now() - ahead);
    serverClock = 0;
  }
}

const pass = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);
const mastered = (d: Device) => wp.summarize(d.set).mastered;
const today = (d: Device) => wp.solvedToday(d.store);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 24, 10, 0));
  serverStore = new MemoryStore();
  requests = [];
  during = loseAnswer = null;
  serverClock = 0;
});
afterEach(() => { vi.useRealTimers(); });

async function pair() {
  const laptop = await new Device().build();
  laptop.train(10);
  await laptop.share();
  const phone = new Device();
  await phone.join(laptop);
  return { laptop, phone };
}

describe("linking", () => {
  it("gives a new device everything: sets, progress, level, name and settings", async () => {
    const laptop = await new Device().build();
    laptop.train(10);
    laptop.on(() => updateTacticsRating(1900, true));
    laptop.storage.setItem("ctt_daily_target", '{"dailyGoal":35}');
    laptop.storage.setItem("ctt_board_theme", "purple");
    await laptop.share();
    const phone = new Device();
    const preview = await phone.join(laptop);
    expect(preview.plan).toBe("take");
    expect(phone.shared()).toEqual(laptop.shared());
    expect(phone.set.puzzles).toHaveLength(200);
    expect(mastered(phone)).toBe(10);
    expect(phone.storage.getItem("ctt_custom_username")).toBe("tester");
    expect(phone.storage.getItem("ctt_daily_target")).toBe('{"dailyGoal":35}');
    expect(phone.storage.getItem("ctt_board_theme")).toBe("purple");
    expect(JSON.parse(phone.storage.getItem("ctt_tactics_rating")!).tacticsRating).toBeGreaterThan(1700);
    expect(phone.storage.getItem("ctt_sub_tier")).toBe("2");
    expect(phone.on(safetyCopies)).toEqual([]);
  });

  it("keeps puzzles that were imported on a device before anything was trained there", async () => {
    const laptop = await new Device().build();
    laptop.train(2);
    await laptop.share();
    const mini = await new Device().build();
    mini.on(() => wp.importOwnPuzzles(wp.loadStore(), [
      { PuzzleId: "g1", FEN: "6k1/5ppp/8/8/8/8/1r3PPP/R5K1 b - - 0 1", Moves: "b2b7 a1a8", Rating: 1500 },
    ]));
    expect((await mini.join(laptop)).plan).toBe("take");
    await laptop.sync();
    for (const d of [mini, laptop]) expect(d.store.sets.map((s) => s.kind).sort()).toEqual(["calculation", "own", "speed"]);
    expect(mini.set.id).toBe(laptop.set.id);
  });

  it("asks when both sides have a Set 1 of their own, and suggests the one with more progress", async () => {
    const laptop = await new Device().build();
    laptop.train(12);
    await laptop.share();
    const mini = await new Device().build();
    mini.train(3);
    const before = mini.storage.getItem("ctt_woodpecker");
    const { profile, secret } = laptop.on(() => readLink()!);
    const preview = await mini.on(() => previewJoin({ profile, secret }));
    expect(preview).toMatchObject({ plan: "ask", suggested: "shared", here: { mastered: 3, sets: ["Set 1"] }, there: { mastered: 12 } });
    expect(mini.storage.getItem("ctt_woodpecker")).toBe(before); // looking changes nothing
    expect(mini.on(readLink)).toBeNull();
  });

  it("keeps the shared progress when chosen, and this device's as a backup that can be restored", async () => {
    const laptop = await new Device().build();
    laptop.train(12);
    await laptop.share();
    const mini = await new Device().build();
    mini.train(3);
    const own = mini.set.id;
    mini.storage.setItem("ctt_srs", "extra tool data");
    await mini.join(laptop, "shared");
    expect(mini.shared()).toEqual(laptop.shared());
    expect(mini.store.sets.some((s) => s.id === own)).toBe(false);
    expect(today(mini)).toBe(12);

    const backup = parseBackup(mini.on(() => copyAsFile(safetyCopies()[0])))!;
    expect(JSON.stringify(backup)).not.toContain(mini.on(readLink)!.secret);
    expect(mini.on(() => restoreBackup(backup))).toBe(true);
    expect(mini.set.id).toBe(own);
    expect(mastered(mini)).toBe(3);
    expect(mini.storage.getItem("ctt_srs")).toBe("extra tool data");
    expect(mini.on(readLink)).toBeNull(); // or the next sync would undo the restore
  });

  it("can keep this device's progress instead, for every linked device, with copies on both sides", async () => {
    const { laptop, phone } = await pair();
    laptop.online = false;
    laptop.train(2); // not shared yet when the other side is chosen
    const mini = await new Device().build();
    mini.train(30);
    const preview = await mini.join(laptop, "here");
    expect(preview.suggested).toBe("here");
    laptop.online = true;
    for (const d of [laptop, phone, mini, laptop, phone]) await d.sync();
    for (const d of [laptop, phone]) {
      expect(d.shared()).toEqual(mini.shared());
      expect(d.set.id).toBe(mini.set.id);
      expect(today(d)).toBe(30);
    }
    const kept = JSON.parse(laptop.on(safetyCopies)[0].keys.ctt_woodpecker) as wp.WoodpeckerStore;
    expect(kept.sets[0].puzzles.filter(wasTried)).toHaveLength(12);
    expect(mini.on(safetyCopies)).toHaveLength(1);
  });

  it("changes nothing when there is no room for the safety copy", async () => {
    const laptop = await new Device().build();
    laptop.train(5);
    await laptop.share();
    const mini = await new Device().build();
    mini.train(3);
    const before = savedAll(mini);
    const write = mini.storage.setItem.bind(mini.storage);
    mini.storage.setItem = (k, v) => { if (k === "ctt_sync_backup") throw new Error("QuotaExceededError"); write(k, v); };
    for (const side of ["shared", "here"] as const) {
      await expect(mini.join(laptop, side)).rejects.toMatchObject({ problem: "full" } satisfies Partial<SetupError>);
      expect(savedAll(mini)).toEqual(before);
    }
  });

  it("merges a computer that was set up from a backup, without counting its solves twice", async () => {
    const laptop = await new Device().build();
    laptop.train(10);
    const backup = laptop.on(() => parseBackup(buildFullBackup())!);
    const mini = new Device();
    mini.on(() => restoreBackup(backup));
    mini.train(4);
    laptop.train(2, { correct: false });
    await laptop.share();
    const preview = await mini.join(laptop);
    expect(preview.plan).toBe("merge");
    await laptop.sync();
    expect(laptop.shared()).toEqual(mini.shared());
    expect(today(laptop)).toBe(14);
    expect(today(mini)).toBe(14);
    expect(mini.on(safetyCopies)).toEqual([]);
  });

  it("can stop and link again without losing or double counting anything", async () => {
    const { laptop, phone } = await pair();
    phone.train(3);
    await phone.sync();
    phone.on(() => phone.engine.unlink());
    expect(phone.phase).toBe("off");
    expect(mastered(phone)).toBe(13);
    phone.train(2);
    laptop.train(1, { correct: false });
    await laptop.sync();
    const preview = await phone.join(laptop);
    expect(preview.plan).toBe("merge");
    await laptop.sync();
    expect(today(laptop)).toBe(15);
    expect(today(phone)).toBe(15);
    expect(phone.shared()).toEqual(laptop.shared());
  });

  it.each(["only on the laptop", "on both devices"])("does not double any day's count when sync is stopped %s and turned on again", async (where) => {
    const { laptop, phone } = await pair();
    phone.train(5);
    await phone.sync();
    await laptop.sync();
    if (where === "on both devices") phone.on(() => phone.engine.unlink());
    laptop.on(() => laptop.engine.unlink());
    pass(60);
    await laptop.share();
    expect(today(laptop)).toBe(15);
    laptop.train(1);
    phone.train(2);
    expect((await phone.join(laptop)).plan).toBe("merge");
    for (const d of [laptop, phone]) await d.sync();
    expect([today(laptop), today(phone)]).toEqual([18, 18]);
    expect(phone.shared()).toEqual(laptop.shared());
  });

  it("keeps the settings of the linked devices when a device is linked again", async () => {
    const { laptop, phone } = await pair();
    phone.storage.setItem("ctt_board_theme", "classic");
    phone.storage.setItem("ctt_daily_target", '{"dailyGoal":20}');
    await phone.sync();
    phone.on(() => phone.engine.unlink());
    phone.storage.setItem("ctt_piece_style", "neo"); // the others have none, so this one is kept
    pass(86_400);
    await laptop.sync();
    laptop.storage.setItem("ctt_board_theme", "purple");
    laptop.storage.setItem("ctt_daily_target", '{"dailyGoal":50}');
    await laptop.sync();
    pass(86_400);
    expect((await phone.join(laptop)).plan).toBe("merge");
    await laptop.sync();
    const settings = (d: Device) => ["ctt_board_theme", "ctt_daily_target", "ctt_piece_style"].map((k) => d.storage.getItem(k));
    for (const d of [laptop, phone]) expect(settings(d)).toEqual(["purple", '{"dailyGoal":50}', "neo"]);
    pass(60);
    phone.storage.setItem("ctt_board_theme", "green"); // from here on, the later change wins again
    await phone.sync();
    await laptop.sync();
    expect(laptop.storage.getItem("ctt_board_theme")).toBe("green");
  });

  it("does not start sharing before there is a set to share", async () => {
    await expect(new Device().share()).rejects.toMatchObject({ problem: "empty" });
    expect(requests).toEqual([]);
  });

  it("puts the secret only behind the # of the link", () => {
    Object.assign(globalThis, { window: { location: { origin: "https://site.test" } } });
    const who = { profile: "p".repeat(22), secret: "s".repeat(43) };
    const url = new URL(linkUrl(who));
    expect([url.pathname, url.search]).toEqual(["/app/link", ""]);
    expect(parseLink(url.href)).toEqual(who);
    expect(parseLink(` ${url.hash} `)).toEqual(who);
    for (const other of ["", "tester", "https://site.test/app/link", `${who.profile}.short`]) expect(parseLink(other)).toBeNull();
  });
});

const savedAll = (d: Device) => Object.fromEntries(Array.from({ length: d.storage.length }, (_, i) => [d.storage.key(i), d.storage.getItem(d.storage.key(i)!)]));

describe("training on linked devices", () => {
  it("shows on one device what was trained on another", async () => {
    const { laptop, phone } = await pair();
    laptop.train(5);
    await laptop.sync();
    await phone.sync();
    expect(mastered(phone)).toBe(15);
    expect(today(phone)).toBe(15);
    expect(wp.nextUp(phone.store, phone.set)).toEqual(wp.nextUp(laptop.store, laptop.set));
  });

  it("combines a day trained offline on both, puzzle by puzzle", async () => {
    const { laptop, phone } = await pair();
    laptop.online = phone.online = false;
    const [a, b, c] = phone.set.puzzles.slice(20).map((p) => p.id);
    const id = phone.set.id;
    laptop.attempt(id, a);
    phone.attempt(id, a, { correct: false }); // later, so this is the truth about a
    phone.attempt(id, b, { correct: false });
    laptop.attempt(id, b);                    // later, so this is the truth about b
    laptop.attempt(id, c);
    expect(await laptop.sync()).toBe("offline");
    laptop.online = phone.online = true;
    await laptop.sync();
    await phone.sync();
    await laptop.sync();
    expect(laptop.shared()).toEqual(phone.shared());
    const status = (puzzleId: string) => wp.puzzleStatus(laptop.set.puzzles.find((p) => p.id === puzzleId)!, "under10s");
    expect([a, b, c].map(status)).toEqual(["missed", "mastered", "mastered"]);
    expect(today(laptop)).toBe(13);
  });

  it("opens the next block when the devices finished one together", async () => {
    const { laptop, phone } = await pair();
    const id = laptop.set.id;
    laptop.set.puzzles.slice(0, 30).forEach((p) => laptop.attempt(id, p.id));
    phone.set.puzzles.slice(30, 50).forEach((p) => phone.attempt(id, p.id));
    await laptop.sync();
    await phone.sync();
    await laptop.sync();
    expect(wp.unlockedBlocks(laptop.set)).toBe(2);
    expect(wp.unlockedBlocks(phone.set)).toBe(2);
  });

  it("retries when another device saves first", async () => {
    const { laptop, phone } = await pair();
    laptop.train(1);
    phone.set.puzzles.slice(30, 32).forEach((p) => phone.attempt(phone.set.id, p.id));
    during = { path: "push", run: async () => { await phone.on(() => new SyncEngine().sync()); laptop.on(() => {}); } };
    // The phone's sync shares the tab lock in this process, so go around it.
    const locks = vi.spyOn(navigator.locks, "request").mockImplementation(((_: string, __: object, work: () => unknown) => work()) as never);
    await laptop.sync();
    locks.mockRestore();
    await phone.sync();
    expect(mastered(laptop)).toBe(13);
    expect(laptop.shared()).toEqual(phone.shared());
  });

  it("sends a few kilobytes per puzzle and nothing when nothing changed", async () => {
    const { laptop } = await pair();
    requests = [];
    await laptop.sync();
    expect(requests).toEqual(["pull"]);
    laptop.train(1);
    await laptop.on(() => laptop.engine.sync(false));
    expect(requests).toEqual(["pull", "push"]);
  });

  it("keeps later settings and the newest game analysis", async () => {
    const { laptop, phone } = await pair();
    const analysis = (day: number) => JSON.stringify({
      version: 2, platform: "chesscom", username: "tester", analyzedAt: new Date(2026, 11, day).toISOString(), gameCount: day,
      missedTactics: [], strengths: [], weaknesses: [], recommendation: "",
    });
    laptop.storage.setItem("ctt_game_analysis", analysis(20));
    laptop.storage.setItem("ctt_cct_mode", "enforced");
    laptop.on(() => laptop.engine.tick());
    laptop.storage.setItem("ctt_cct_mode", "off");
    laptop.on(() => laptop.engine.tick());
    pass(60);
    phone.storage.setItem("ctt_game_analysis", analysis(23));
    phone.storage.setItem("ctt_cct_mode", "suggested");
    await phone.sync();
    await laptop.sync();
    await phone.sync();
    for (const d of [laptop, phone]) {
      expect(d.storage.getItem("ctt_cct_mode")).toBe("suggested");
      expect(JSON.parse(d.storage.getItem("ctt_game_analysis")!).gameCount).toBe(23);
    }
  });

  it("does not bring back a set removed on another device", async () => {
    const { laptop, phone } = await pair();
    const imported = laptop.on(() => wp.importOwnPuzzles(wp.loadStore(), [
      { PuzzleId: "g1", FEN: "6k1/5ppp/8/8/8/8/1r3PPP/R5K1 b - - 0 1", Moves: "b2b7 a1a8", Rating: 1500 },
    ]).set!);
    await laptop.sync();
    await phone.sync();
    expect(phone.store.sets.some((s) => s.id === imported.id)).toBe(true);
    phone.on(() => wp.deleteSet(wp.loadStore(), imported.id));
    laptop.train(1);
    await laptop.sync();
    await phone.sync();
    await laptop.sync();
    for (const d of [laptop, phone]) expect(d.store.sets.some((s) => s.id === imported.id)).toBe(false);
  });

  it("numbers two next sets that were built separately", async () => {
    const { laptop, phone } = await pair();
    await laptop.on(() => wp.generateSet(wp.loadStore(), "speed"));
    pass(5);
    await phone.on(() => wp.generateSet(wp.loadStore(), "speed"));
    await laptop.sync();
    await phone.sync();
    await laptop.sync();
    expect(wp.setsOfKind(laptop.store, "speed").map((s) => s.setNumber)).toEqual([1, 2, 3]);
    expect(laptop.shared()).toEqual(phone.shared());
  });
});

describe("the date a puzzle was first mastered", () => {
  const dateOf = (d: Device, setId: string, id: string) => d.store.sets.find((s) => s.id === setId)!.puzzles.find((p) => p.id === id)!.masteredAt;

  it("is the same on every device, and stays the first one after a review", async () => {
    const { laptop, phone } = await pair();
    const setId = laptop.set.id;
    const { id, masteredAt } = laptop.set.puzzles[0];
    pass(3 * 86_400);
    laptop.attempt(setId, id);
    await laptop.sync();
    await phone.sync();
    const mini = new Device();
    await mini.join(laptop);
    await laptop.sync();
    for (const d of [laptop, phone, mini]) expect(dateOf(d, setId, id)).toBe(masteredAt);
  });

  it("is the earliest one when two devices mastered it before they synced", async () => {
    const { laptop, phone } = await pair();
    for (const [kind, solveTimeMs] of [["speed", FAST], ["calculation", SLOW]] as const) {
      const set = laptop.store.sets.find((s) => s.kind === kind)!;
      const id = set.puzzles[20].id;
      laptop.attempt(set.id, id, { solveTimeMs });
      const first = Date.now();
      pass(2 * 86_400);
      phone.attempt(set.id, id, { solveTimeMs });
      await phone.sync();
      await laptop.sync();
      await phone.sync();
      for (const d of [laptop, phone]) expect(dateOf(d, set.id, id), kind).toBe(first);
    }
  });

  it("does not come back from another device after the time limit took it away", async () => {
    const { laptop, phone } = await pair();
    const setId = laptop.set.id;
    const id = laptop.set.puzzles[20].id;
    const rule = (value: wp.MasteryRule) => { pass(1); laptop.on(() => wp.setMasteryRule(wp.loadStore(), setId, value)); };
    rule("anySolve");
    laptop.attempt(setId, id, { solveTimeMs: SLOW });
    await laptop.sync();
    await phone.sync();
    for (const d of [laptop, phone]) expect(dateOf(d, setId, id)).toBe(Date.now());
    rule("under10s");
    laptop.attempt(setId, id, { correct: false });
    for (const d of [laptop, phone, laptop, phone]) await d.sync();
    for (const d of [laptop, phone]) expect(dateOf(d, setId, id)).toBeUndefined();
    const applied = vi.fn();
    phone.engine.onApplied(applied);
    requests = [];
    for (const d of [laptop, phone]) await d.sync();
    expect(requests).toEqual(["pull", "pull"]); // they agree, so it is quiet
    expect(applied).not.toHaveBeenCalled();
  });
});

describe("a puzzle on the board", () => {
  it("is never disturbed: pulled data waits until the attempt is over", async () => {
    const { laptop, phone } = await pair();
    await laptop.on(() => wp.shiftDifficulty(wp.loadStore(), laptop.set.id, -100));
    await laptop.sync();
    const applied = vi.fn();
    phone.engine.onApplied(applied);
    const before = phone.storage.getItem("ctt_woodpecker");
    const board = phone.set.puzzles[15]; // untried, so the laptop's change swapped it out
    const release = phone.on(() => phone.engine.hold());
    await phone.sync();
    expect(phone.storage.getItem("ctt_woodpecker")).toBe(before);
    expect(applied).not.toHaveBeenCalled();
    phone.attempt(phone.set.id, board.id);
    phone.on(release);
    expect(applied).toHaveBeenCalledOnce();
    expect(phone.set.ratingFloor).toBe(1350);
    expect(phone.set.puzzles.find((p) => p.id === board.id)).toMatchObject({ attempts: 1, solves: 1 });
    expect(phone.set.puzzles).toHaveLength(200);
    await phone.sync();
    await laptop.sync();
    expect(laptop.shared()).toEqual(phone.shared());
  });

  it("does not stop earlier results from being sent", async () => {
    const { laptop, phone } = await pair();
    phone.train(1);
    laptop.train(1, { correct: false });
    await laptop.sync();
    const release = phone.on(() => phone.engine.hold());
    await phone.sync();
    await laptop.sync();
    expect(today(laptop)).toBe(11);
    phone.on(release);
    expect(phone.shared()).toEqual(laptop.shared());
  });
});

describe("when the browser refuses to save", () => {
  it("leaves memory and storage alone", async () => {
    const { laptop, phone } = await pair();
    laptop.train(3);
    await laptop.sync();
    const inMemory = phone.store;
    const next = wp.nextUp(inMemory, phone.set)!;
    phone.storage.full = true;
    phone.on(() => wp.recordAttempt(inMemory, { ...next, correct: true, usedHint: false, isRetry: false, solveTimeMs: FAST }));
    expect(wp.savingWorks()).toBe(false);
    const before = phone.storage.getItem("ctt_woodpecker");
    expect(await phone.sync()).toBe("storage");
    phone.storage.full = false; // room again, but memory is still the newer one
    expect(await phone.sync()).toBe("storage");
    expect(phone.storage.getItem("ctt_woodpecker")).toBe(before);
    phone.on(() => wp.saveStore(inMemory));
    expect(await phone.sync()).toBe("ok");
    expect(mastered(phone)).toBe(13);
  });

  it("does not report success when pulled data could not be stored", async () => {
    const { laptop, phone } = await pair();
    laptop.train(3);
    await laptop.sync();
    phone.storage.full = true;
    expect(await phone.sync()).toBe("storage");
    phone.storage.full = false;
    phone.on(() => wp.saveStore(wp.loadStore()));
    expect(await phone.sync()).toBe("ok");
    expect(mastered(phone)).toBe(13);
  });
});

describe("the link", () => {
  it("can be replaced, which shuts out the old one", async () => {
    const { laptop, phone } = await pair();
    await laptop.on(() => replaceLink(laptop.engine));
    expect(laptop.phase).toBe("ok");
    phone.train(1);
    expect(await phone.sync()).toBe("auth");
    expect(mastered(phone)).toBe(11); // still trains, just not in step
    await phone.join(laptop);
    await laptop.sync();
    expect(mastered(laptop)).toBe(11);
    expect(today(laptop)).toBe(11);
  });

  it("survives losing the server's answer while it is replaced", async () => {
    const { laptop } = await pair();
    loseAnswer = "secret";
    await expect(laptop.on(() => replaceLink(laptop.engine))).rejects.toMatchObject({ problem: "offline" });
    laptop.reload();
    laptop.train(1);
    expect(await laptop.sync()).toBe("ok");
    expect(laptop.on(readLink)).not.toHaveProperty("nextSecret");
    const phone = new Device();
    await phone.join(laptop);
    expect(mastered(phone)).toBe(11);
  });

  it("is never part of a backup file, nor of an error", async () => {
    const { laptop } = await pair();
    const { secret } = laptop.on(() => readLink()!);
    expect(laptop.on(() => buildFullBackup())).not.toContain(secret);
    laptop.online = false;
    const error = await laptop.on(() => replaceLink(laptop.engine)).catch((e: Error) => e);
    expect(`${(error as Error).stack}`).not.toContain(secret);
  });
});

describe("odd situations", () => {
  it("stops when this device's clock is wrong, before anything is merged", async () => {
    const { laptop, phone } = await pair();
    laptop.train(1);
    await laptop.sync();
    serverClock = 3_600_000;
    const before = phone.storage.getItem("ctt_woodpecker");
    expect(await phone.sync()).toBe("clock");
    expect(phone.storage.getItem("ctt_woodpecker")).toBe(before);
  });

  it("keeps what was trained after a clock that was hours ahead was corrected", async () => {
    const { laptop, phone } = await pair();
    const ids = phone.set.puzzles.slice(10, 40).map((p) => p.id);
    phone.online = false;
    await withClock(5 * HOUR, () => {
      for (const id of ids) phone.attempt(phone.set.id, id);
      phone.on(() => updateTacticsRating(1700, false));
      phone.storage.setItem("ctt_board_theme", "green");
      phone.on(() => phone.engine.tick());
      phone.storage.setItem("ctt_board_theme", "blue");
      phone.on(() => phone.engine.tick()); // notes the time of the change
      phone.storage.setItem("ctt_game_analysis", JSON.stringify({
        version: 2, platform: "chesscom", username: "tester", analyzedAt: new Date().toISOString(), gameCount: 7,
        missedTactics: [], strengths: [], weaknesses: [], recommendation: "",
      }));
    });
    phone.online = true;
    pass(1800);
    // Some again before the next sync, the others after it.
    for (const id of ids.slice(0, 15)) phone.attempt(phone.set.id, id, FASTER);
    expect(await phone.sync()).toBe("ok");
    for (const id of ids.slice(15)) phone.attempt(phone.set.id, id, FASTER);
    expect(await phone.sync()).toBe("ok");
    await laptop.sync();
    for (const d of [phone, laptop]) {
      expect([mastered(d), today(d)]).toEqual([40, 70]);
      expect(d.set.puzzles.filter((p) => p.bestTimeMs === FASTER.solveTimeMs)).toHaveLength(30);
    }
    // What the laptop does next is later, and has to win.
    pass(60);
    laptop.attempt(laptop.set.id, ids[0], { correct: false });
    laptop.on(() => updateTacticsRating(2300, true));
    laptop.storage.setItem("ctt_board_theme", "purple");
    const rating = laptop.on(() => getTacticsRatingData().tacticsRating);
    await laptop.sync();
    await phone.sync();
    for (const d of [laptop, phone]) {
      expect(mastered(d)).toBe(39);
      expect(d.on(() => getTacticsRatingData().tacticsRating)).toBe(rating);
      expect(d.storage.getItem("ctt_board_theme")).toBe("purple");
      expect(JSON.parse(d.storage.getItem("ctt_game_analysis")!)).toMatchObject({ gameCount: 7 });
    }
  });

  it("stops before sharing anything when the clock goes wrong while the page is open", async () => {
    const { laptop, phone } = await pair();
    const id = phone.set.puzzles[30].id;
    await withClock(5 * HOUR, async () => {
      phone.attempt(phone.set.id, id);
      await phone.on(() => phone.engine.sync(false)); // like the timer: straight to the push
      expect(phone.phase).toBe("clock");
    });
    pass(60);
    laptop.attempt(laptop.set.id, laptop.set.puzzles[31].id);
    expect(await laptop.sync()).toBe("ok");
    expect(await phone.sync()).toBe("ok");
    phone.attempt(phone.set.id, id, FASTER);
    await phone.sync();
    await laptop.sync();
    for (const d of [laptop, phone]) {
      expect(mastered(d)).toBe(12);
      expect(d.set.puzzles.find((p) => p.id === id)!.bestTimeMs).toBe(FASTER.solveTimeMs);
    }
  });

  it("goes by the order of events when one clock is 9 minutes fast and another 9 minutes slow", async () => {
    const { laptop, phone } = await pair();
    const setId = laptop.set.id;
    for (const [n, correct] of [true, false, true].entries()) {
      const id = laptop.set.puzzles[30 + n].id;
      pass(20);
      await withClock(9 * MINUTE, async () => {
        await laptop.sync();
        laptop.attempt(setId, id);
        laptop.on(() => updateTacticsRating(1700, false));
        expect(await laptop.sync()).toBe("ok");
      });
      pass(20);
      const rating = await withClock(-9 * MINUTE, async () => {
        await phone.sync();
        phone.attempt(setId, id, { correct, ...FASTER });
        phone.on(() => updateTacticsRating(2300, true));
        const after = phone.on(() => getTacticsRatingData().tacticsRating);
        expect(await phone.sync()).toBe("ok");
        expect(await phone.sync()).toBe("ok");
        return after;
      });
      await withClock(9 * MINUTE, () => laptop.sync());
      for (const d of [laptop, phone]) {
        expect(d.set.puzzles.find((p) => p.id === id)!.bestTimeMs).toBe(correct ? FASTER.solveTimeMs : null);
        expect(d.on(() => getTacticsRatingData().tacticsRating)).toBe(rating);
      }
    }
  });

  it("dates results from a wrong clock back to now", async () => {
    const { laptop, phone } = await pair();
    const real = Date.now();
    const id = phone.set.puzzles[30].id;
    pass(300 * 86_400);
    phone.attempt(phone.set.id, id);
    vi.setSystemTime(real);
    expect(await phone.sync()).toBe("ok");
    pass(60);
    await laptop.sync();
    laptop.attempt(laptop.set.id, id, { correct: false });
    await laptop.sync();
    await phone.sync();
    expect(phone.set.puzzles.find((p) => p.id === id)!.bestTimeMs).toBeNull();
  });

  it("leaves everything alone while this device's clock is years behind", async () => {
    const { laptop, phone } = await pair();
    phone.train(2);
    const real = Date.now();
    vi.setSystemTime(new Date(2001, 0, 1));
    serverClock = real - Date.now();
    const before = phone.storage.getItem("ctt_woodpecker");
    phone.on(() => { phone.engine.tick(); phone.engine.flush(); });
    expect(await phone.sync()).toBe("clock");
    expect(phone.storage.getItem("ctt_woodpecker")).toBe(before);
    await expect(new Device().join(laptop)).rejects.toMatchObject({ problem: "clock" });
    const other = await new Device().build();
    await expect(other.share()).rejects.toMatchObject({ problem: "clock" });
    expect(other.on(readLink)).toBeNull();
    vi.setSystemTime(real + 60_000);
    serverClock = 0;
    await phone.sync();
    await laptop.sync();
    expect(mastered(laptop)).toBe(12);
  });

  it("treats a site without the server as offline", async () => {
    const { laptop } = await pair();
    laptop.reload();
    laptop.on(() => { globalThis.fetch = async () => new Response("<!doctype html><p>Not found</p>", { status: 404 }); });
    await laptop.engine.sync();
    expect(laptop.phase).toBe("offline");
  });

  it("does not touch data written by a newer version", async () => {
    const { laptop, phone } = await pair();
    laptop.train(1);
    await laptop.sync();
    const before = phone.storage.getItem("ctt_woodpecker");
    phone.on(() => {
      const real = globalThis.fetch;
      globalThis.fetch = async (...args) => new Response((await (await real(...args)).text()).replace('"v":1', '"v":2'));
    });
    await phone.engine.sync();
    expect(phone.phase).toBe("update");
    expect(phone.storage.getItem("ctt_woodpecker")).toBe(before);
  });

  it("keeps a set it cannot share on this device, and shares the rest", async () => {
    const { laptop, phone } = await pair();
    phone.on(() => {
      const store = wp.loadStore();
      store.sets.push({ ...structuredClone(store.sets[1]), id: "own_1_odd", kind: "own", puzzles: [{ ...store.sets[1].puzzles[0], fen: "not a position" }] });
      wp.saveStore(store);
    });
    phone.train(2);
    expect(await phone.sync()).toBe("ok");
    expect(phone.engine.getStatus().leftOut).toBe(true);
    await laptop.sync();
    expect(mastered(laptop)).toBe(12);
    laptop.train(1);
    await laptop.sync();
    await phone.sync();
    expect(mastered(phone)).toBe(13);
    expect(phone.store.sets.some((s) => s.id === "own_1_odd")).toBe(true);
    expect(laptop.store.sets.some((s) => s.id === "own_1_odd")).toBe(false);
  });

  it("notices a change made while the page was still opening", async () => {
    const { laptop, phone } = await pair();
    laptop.reload();
    await laptop.sync();
    laptop.train(1); // before the first look at what is saved
    laptop.on(() => laptop.engine.tick(Date.now()));
    pass(5);
    laptop.on(() => laptop.engine.tick(Date.now()));
    await vi.waitFor(() => expect(requests.at(-1)).toBe("push"));
    await phone.sync();
    expect(mastered(phone)).toBe(11);
  });

  it("takes the shared data when this browser lost its training data but not the link", async () => {
    const { laptop, phone } = await pair();
    phone.train(2);
    await phone.sync();
    phone.storage.removeItem("ctt_woodpecker");
    phone.reload();
    await phone.sync();
    await laptop.sync();
    expect(phone.shared()).toEqual(laptop.shared());
    expect(today(phone)).toBe(12);
  });

  it("sends the last changes when the page closes, in a request small enough to outlive it", async () => {
    const { laptop, phone } = await pair();
    await phone.sync();
    phone.set.puzzles.forEach((p) => phone.attempt(phone.set.id, p.id));
    let sent: RequestInit | undefined;
    phone.on(() => {
      const real = globalThis.fetch;
      globalThis.fetch = (url, init) => { sent = init; return real(url as string, init); };
      phone.engine.flush();
    });
    expect(sent?.keepalive).toBe(true);
    expect(new Blob([sent!.body as string]).size).toBeLessThan(60_000);
    await vi.waitFor(() => expect(requests.at(-1)).toBe("push"));
    await laptop.sync();
    expect(mastered(laptop)).toBe(200);
  });

  it("does not let two tabs of one device undo each other", async () => {
    const { laptop, phone } = await pair();
    const secondTab = new SyncEngine();
    await laptop.on(() => secondTab.sync());
    for (let n = 0; n < 4; n++) {
      laptop.train(1);
      phone.train(1, { correct: false });
      await phone.sync();
      await laptop.on(() => Promise.all([laptop.engine.sync(false), secondTab.sync(false)]));
      laptop.on(() => secondTab.flush());
    }
    await phone.sync();
    await laptop.sync();
    expect(laptop.shared()).toEqual(phone.shared());
    requests = [];
    await laptop.on(async () => { await laptop.engine.sync(false); await secondTab.sync(false); });
    expect(requests.filter((r) => r === "push")).toEqual([]);
  });
});

describe("weeks of random training on three devices", () => {
  it.each(SEEDS)("loses nothing and ends the same everywhere (player %i)", async (seed) => {
    let x = seed * 7919;
    const rand = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
    const first = await new Device().build();
    first.train(5);
    await first.share();
    const devices = [first, new Device(), new Device()];
    await devices[1].join(first);
    await devices[2].join(first);

    /** The last attempt at every puzzle, and all clean solves, as they happened. */
    const newest = new Map<string, { at: number; attempts: number; best: number | null }>();
    const solves: Record<string, number> = { ...first.store.solvedByDay };
    const note = (set: wp.WoodpeckerSet, p: wp.WoodpeckerPuzzle) => newest.set(`${set.id}|${p.id}`, { at: p.lastAttemptAt, attempts: p.attempts, best: p.bestTimeMs });
    for (const s of first.store.sets) for (const p of s.puzzles) if (wasTried(p)) note(s, p);
    const blocks = new Map<string, number>();

    for (let step = 0; step < 260; step++) {
      const d = devices[Math.floor(rand() * 3)];
      pass(60 + Math.floor(rand() * 4000));
      if (rand() < 0.15) d.online = !d.online;
      if (rand() < 0.1) d.reload();
      const roll = rand();
      if (roll < 0.03) await d.on(() => wp.shiftDifficulty(wp.loadStore(), d.set.id, rand() < 0.5 ? -100 : 100));
      else if (roll < 0.05) d.on(() => { const s = wp.loadStore(); wp.setMasteryRule(s, d.set.id, rand() < 0.5 ? "anySolve" : "under10s"); });
      else if (roll < 0.06) await d.on(() => wp.generateSet(wp.loadStore(), "speed"));
      else for (let n = Math.floor(rand() * 25); n > 0; n--) {
        const store = d.store;
        const live = wp.defaultSet(store, "speed")!;
        const next = wp.nextUp(store, live);
        if (!next) break;
        if (rand() < 0.03) { d.on(() => wp.skipPuzzle(wp.loadStore(), next.setId, next.index)); continue; }
        const set = store.sets.find((s) => s.id === next.setId)!;
        // Sometimes any open square instead of the next one, like clicking the grid.
        const index = rand() < 0.2 ? Math.floor(rand() * Math.min(set.puzzles.length, wp.unlockedBlocks(set) * 50)) : next.index;
        const id = set.puzzles[index].id;
        const correct = rand() < 0.85;
        const { early } = d.attempt(set.id, id, { correct, solveTimeMs: rand() < 0.8 ? FAST : SLOW });
        const after = d.store.sets.find((s) => s.id === set.id)!;
        note(after, after.puzzles.find((p) => p.id === id)!);
        if (correct && !early) { const day = dayKey(); solves[day] = (solves[day] ?? 0) + 1; }
      }
      for (const s of d.store.sets) blocks.set(s.id, Math.max(blocks.get(s.id) ?? 0, wp.unlockedBlocks(s)));
      if (rand() < 0.5) await d.sync();
    }

    for (const d of devices) d.online = true;
    for (let round = 0; round < 3; round++) for (const d of devices) expect(await d.sync()).toBe("ok");
    requests = [];
    for (const d of devices) await d.sync();
    expect(requests.filter((r) => r === "push")).toEqual([]); // they agree, so it is quiet

    expect(devices[1].shared()).toEqual(first.shared());
    expect(devices[2].shared()).toEqual(first.shared());
    const { sets, solvedByDay } = first.store;
    expect(solvedByDay).toEqual(solves);
    for (const [key, want] of newest) {
      const [setId, id] = key.split("|");
      const p = sets.find((s) => s.id === setId)!.puzzles.find((q) => q.id === id)!;
      expect({ at: p.lastAttemptAt, attempts: p.attempts, best: p.bestTimeMs }, key).toEqual(want);
    }
    for (const s of sets) {
      const ids = s.puzzles.map((p) => p.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length).toBe(Math.max(s.kind === "speed" ? 200 : 50, s.puzzles.filter(wasTried).length));
      expect(wp.unlockedBlocks(s)).toBeGreaterThanOrEqual(blocks.get(s.id)!);
      for (const p of s.puzzles) if (wp.isMastered(p, wp.setRule(s))) expect(p.dueAt != null || wp.isLearned(p)).toBe(true);
    }
  }, 60_000);
});

function dayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

describe("drills", () => {
  it("add up across devices, also after days offline", async () => {
    const laptop = await new Device().build();
    laptop.drill("fork", 5);
    await laptop.share();
    const phone = new Device();
    await phone.join(laptop);
    expect(phone.drills).toHaveLength(5);

    laptop.online = phone.online = false;
    laptop.drill("fork", 4, false);
    pass(3 * 24 * 3600);
    phone.drill("fork", 3);
    phone.drill("pin", 2);
    expect([await laptop.sync(), await phone.sync()]).toEqual(["offline", "offline"]);
    laptop.online = phone.online = true;
    await laptop.sync(); await phone.sync(); await laptop.sync();

    expect(laptop.drills).toHaveLength(14);
    expect(phone.drills).toEqual(laptop.drills);
    const stats = (d: Device) => Object.fromEntries(drillStats({ version: 1, log: d.drills }));
    expect(stats(phone)).toEqual(stats(laptop));
    expect(stats(phone).fork).toMatchObject({ startRating: 1357, tried: 12, clean: 8 });
  });

  it.each<["here" | "shared"]>([["here"], ["shared"]])("are never the price of choosing a side (keeping %s)", async (keep) => {
    const laptop = await new Device().build();
    laptop.train(10);
    laptop.drill("fork", 3);
    await laptop.share();
    const phone = await new Device().build();
    phone.train(5);
    phone.drill("pin", 2);
    expect((await phone.join(laptop, keep)).plan).toBe("ask");
    await laptop.sync(); await phone.sync();
    expect(laptop.drills).toHaveLength(5);
    expect(phone.drills).toEqual(laptop.drills);
    expect(mastered(laptop)).toBe(keep === "here" ? 5 : 10);
  });

  it("done before a device has any set come along when it joins", async () => {
    const laptop = await new Device().build();
    laptop.train(3);
    await laptop.share();
    const phone = new Device();
    phone.storage.setItem("ctt_custom_username", "tester");
    phone.drill("fork", 4);
    expect((await phone.join(laptop)).plan).toBe("take");
    await laptop.sync();
    expect(laptop.drills).toHaveLength(4);
  });

  it("from a clock that was hours ahead are dated now, in their order", async () => {
    const laptop = await new Device().build();
    await laptop.share();
    await withClock(5 * HOUR, () => laptop.drill("fork", 3, false));
    laptop.drill("fork", 1);
    const ids = laptop.drills.map((e) => e[2]);
    expect(await laptop.sync()).toBe("ok");
    expect(laptop.drills.map((e) => e[2])).toEqual(ids);
    expect(Math.max(...laptop.drills.map((e) => e[0]))).toBeLessThan(Date.now() + MINUTE);
    const phone = new Device();
    await phone.join(laptop);
    expect(phone.drills).toEqual(laptop.drills);
  });

  it("with a damaged entry do not stop the rest", async () => {
    const laptop = await new Device().build();
    laptop.drill("fork", 2);
    const saved = JSON.parse(laptop.storage.getItem("ctt_drills")!);
    laptop.storage.setItem("ctt_drills", JSON.stringify({ ...saved, log: [["x"], null, ...saved.log, [1, "fork", "<b>", 1300, 1, 5]] }));
    await laptop.share();
    expect(laptop.phase).toBe("ok");
    const phone = new Device();
    await phone.join(laptop);
    expect(phone.drills).toHaveLength(2);
  });

  it("only send the current month again", async () => {
    const laptop = await new Device().build();
    laptop.drill("fork", 3);
    pass(20 * 24 * 3600);
    laptop.drill("fork", 3);
    await laptop.share();
    const parts = async () => (await serverStore.read(laptop.on(() => readLink()!.profile)))!.parts;
    const before = Object.entries(await parts());
    laptop.drill("fork", 1);
    await laptop.sync();
    const after = await parts();
    const changed = before.filter(([key, part]) => after[key].hash !== part.hash).map(([key]) => key);
    expect(before.map(([key]) => key).filter((k) => k.startsWith("drills:")).sort()).toEqual(["drills:2026-12", "drills:2027-01"]);
    expect(changed).toEqual(["drills:2027-01"]);
  });
});

describe("moments from My Games", () => {
  it("add up across devices, so that all of them agree on what is due", async () => {
    const laptop = await new Device().build();
    laptop.redo("live/101:24");
    laptop.redo("live/102:7", false);
    await laptop.share();
    const phone = new Device();
    await phone.join(laptop);
    expect(phone.moments).toHaveLength(2);

    laptop.online = phone.online = false;
    pass(24 * 3600);
    phone.redo("live/101:24");
    laptop.redo("live/102:7");
    laptop.redo("daily/9:61");
    await laptop.sync(); await phone.sync();
    laptop.online = phone.online = true;
    await laptop.sync(); await phone.sync(); await laptop.sync();

    expect(laptop.moments).toHaveLength(5);
    expect(phone.moments).toEqual(laptop.moments);
    expect(standings(phone.moments)).toEqual(standings(laptop.moments));
    expect(standings(phone.moments).get("live/101:24")).toMatchObject({ stage: 1 });
  });

  it.each<["here" | "shared"]>([["here"], ["shared"]])("are never the price of choosing a side (keeping %s)", async (keep) => {
    const laptop = await new Device().build();
    laptop.train(10);
    laptop.redo("live/1:10");
    await laptop.share();
    const phone = await new Device().build();
    phone.train(5);
    phone.redo("live/2:20");
    expect((await phone.join(laptop, keep)).plan).toBe("ask");
    await laptop.sync(); await phone.sync();
    expect(laptop.moments.map((a) => a[1])).toEqual(["live/1:10", "live/2:20"]);
    expect(phone.moments).toEqual(laptop.moments);
  });

  it("done before a device has any set come along when it joins", async () => {
    const laptop = await new Device().build();
    laptop.train(3);
    await laptop.share();
    const phone = new Device();
    phone.storage.setItem("ctt_custom_username", "tester");
    phone.redo("live/1:10");
    expect((await phone.join(laptop)).plan).toBe("take");
    await laptop.sync();
    expect(laptop.moments).toHaveLength(1);
  });

  it("from a clock that was hours ahead are dated now, in their order", async () => {
    const laptop = await new Device().build();
    await laptop.share();
    await withClock(5 * HOUR, () => { laptop.redo("live/1:10", false); laptop.redo("live/1:10"); });
    laptop.redo("live/2:20");
    expect(await laptop.sync()).toBe("ok");
    expect(laptop.moments.map((a) => [a[1], a[2]])).toEqual([["live/1:10", 0], ["live/1:10", 1], ["live/2:20", 1]]);
    expect(Math.max(...laptop.moments.map((a) => a[0]))).toBeLessThan(Date.now() + MINUTE);
  });

  it("from a clock that was days ahead come before what was done after it was put right", async () => {
    const laptop = await new Device().build();
    await laptop.share();
    await withClock(72 * HOUR, () => { laptop.redo("live/1:10"); laptop.redo("live/2:20"); });
    laptop.redo("live/1:10", false);
    pass(60);
    expect(await laptop.sync()).toBe("ok");
    const phone = new Device();
    await phone.join(laptop);
    expect(phone.moments.map((a) => [a[1], a[2]])).toEqual([["live/1:10", 1], ["live/2:20", 1], ["live/1:10", 0]]);
    expect(standings(laptop.moments)).toEqual(standings(phone.moments));
  });

  it("are not lost when the clock jumps back between saving and sending", async () => {
    const laptop = await new Device().build();
    laptop.redo("live/1:10");
    laptop.drill("pin", 1);
    await laptop.share();
    laptop.redo("live/2:20");
    laptop.drill("fork", 1);
    await withClock(-48 * HOUR, () => laptop.on(() => laptop.engine.sync(false))); // the timer does not pull, so the clock is not checked
    expect([laptop.moments.length, laptop.drills.length]).toEqual([2, 2]);
    expect(await laptop.sync()).toBe("ok");
    const phone = new Device();
    await phone.join(laptop);
    expect([phone.moments, phone.drills]).toEqual([laptop.moments, laptop.drills]);
    expect(phone.moments).toHaveLength(2);
  });

  it("with a damaged entry do not stop the rest", async () => {
    const laptop = await new Device().build();
    laptop.redo("live/1:10");
    const saved = JSON.parse(laptop.storage.getItem("ctt_moment_log")!);
    laptop.storage.setItem("ctt_moment_log", JSON.stringify({ ...saved, log: [["x"], null, ...saved.log, [1, "<b>", 1, 5], [2, "live/1:10", 1, null]] }));
    await laptop.share();
    expect(laptop.phase).toBe("ok");
    const phone = new Device();
    await phone.join(laptop);
    expect(phone.moments).toHaveLength(1);
  });

  it("only sends the attempts, not the list of moments the engine found", async () => {
    const laptop = await new Device().build();
    laptop.storage.setItem("ctt_moments", JSON.stringify({ version: 1, username: "tester", games: [] }));
    laptop.redo("live/1:10");
    await laptop.share();
    const { parts } = (await serverStore.read(laptop.on(() => readLink()!.profile)))!;
    expect(Object.keys(parts).filter((k) => k.startsWith("moment"))).toEqual(["moments:2026-12"]);
  });
});

describe("two versions of the app at once", () => {
  it("leave alone what only the newer one knows", async () => {
    const { laptop, phone } = await pair();
    const id = laptop.on(() => readLink()!.profile);
    const from = (await serverStore.read(id))!;
    const future = { ...from.parts, "ideas:2027-01": { hash: "x", size: 2 } };
    await serverStore.write(id, { from, parts: future, put: new Map([["ideas:2027-01", gzipSync("[]")]]), now: Date.now() });
    phone.train(2);
    expect(await phone.sync()).toBe("ok");
    laptop.reload();
    expect(await laptop.sync()).toBe("ok");
    expect(mastered(laptop)).toBe(12);
    expect((await serverStore.read(id))!.parts).toHaveProperty("ideas:2027-01");
  });
});
