import { beforeEach, describe, expect, it, vi } from "vitest";
import { installBrowser, type FakeStorage } from "./browser-stub";

/** Stands in for Stockfish: everything is equal, except that taking on h4 wins. */
const engine = vi.hoisted(() => ({ asked: 0, alive: 0, broken: false, onAsk: () => {} }));
vi.mock("@/lib/stockfish-client", () => ({
  StockfishClient: class {
    async init() { if (engine.broken) throw new Error("no engine"); engine.alive++; }
    dispose() { engine.alive--; }
    async analyzeFen(fen: string, depth: number, _ms: number, lines: number) {
      engine.asked++;
      engine.onAsk();
      await new Promise((r) => setTimeout(r, 0));
      const { Chess } = await import("chess.js");
      const moves = new Chess(fen).moves({ verbose: true });
      const wins = (m: { lan: string; captured?: string }) => m.lan === "e7h4" && !!m.captured;
      const ranked = [...moves].sort((a, b) => Number(wins(b)) - Number(wins(a)));
      return new Map(ranked.slice(0, lines).map((m, i) => [i + 1, { depth, multipv: i + 1, score: wins(m) ? 700 : 0, mate: null, pv: [m.lan] }]));
    }
  },
}));

// Black can take a knight on h4 for free at move 7, and doesn't.
const MOVES = "1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Nf3 Be7 5. e3 O-O 6. Be2 Ne4 7. Nh4 a6 8. O-O b6 1-0";
const pgnOf = (n: number) => `[Event "Live Chess"]\n[White "Other"]\n[Black "Tester"]\n[Result "1-0"]\n[UTCDate "2026.12.01"]\n[UTCTime "10:0${n}:00"]\n\n${MOVES}`;
const online = (n: number) => ({ pgn: pgnOf(n), url: `https://www.chess.com/game/live/${n}`, rules: "chess", time_class: "blitz", white: { username: "Other" }, black: { username: "Tester" } });

let storage: FakeStorage;
let games: ReturnType<typeof online>[];
let reachable: boolean;
let sync: typeof import("@/lib/moment-sync");
let store: typeof import("@/lib/moment-store");
let states: string[];

beforeEach(async () => {
  vi.resetModules(); // a new tab
  storage = installBrowser();
  storage.setItem("ctt_custom_username", "tester");
  Object.assign(globalThis, { addEventListener: () => {}, removeEventListener: () => {} });
  Object.assign(engine, { asked: 0, alive: 0, broken: false, onAsk: () => {} });
  games = [online(1), online(2), online(3)];
  reachable = true;
  vi.stubGlobal("fetch", async (url: string) => {
    if (!reachable) throw new Error("offline");
    return { ok: true, json: async () => (url.endsWith("/archives") ? { archives: ["https://api.chess.com/2026/12"] } : { games }) };
  });
  sync = await import("@/lib/moment-sync");
  store = await import("@/lib/moment-store");
  states = [];
  sync.subscribeSync((s) => { if (states.at(-1) !== s.phase) states.push(s.phase); });
});
const checked = () => store.loadGames("tester").map((g) => g.id);

describe("checking the newest games", () => {
  it("finds the moment in each, newest first, and stops the engines", async () => {
    const order: string[] = [];
    sync.subscribeSync((s) => { if (s.phase === "checking" && s.part === 0) order.push(checked().join()); });
    await sync.startSync("tester");
    expect(states).toEqual(["fetching", "checking", "done"]);
    expect(order.slice(-3)).toEqual(["", "live/3", "live/3,live/2"]);
    expect(checked()).toEqual(["live/3", "live/2", "live/1"]);
    expect(store.loadGames("tester")[0]).toMatchObject({ opponent: "Other", color: "b", result: "lost", timeClass: "blitz" });
    expect(store.loadGames("tester")[0].moments).toMatchObject([{ ply: 13, played: "a7a6", kind: "yours", motif: "Winning Captures", good: ["e7h4"] }]);
    expect(engine.alive).toBe(0);
    expect(storage.getItem("ctt_moments_heartbeat")).toBeNull();
  });

  it("only looks at games it hasn't checked, unless the method is new", async () => {
    await sync.startSync("tester");
    engine.asked = 0;
    await sync.startSync("tester");
    expect(engine.asked).toBe(0);
    games = [...games, online(4)];
    await sync.startSync("tester");
    const once = engine.asked;
    expect(checked()).toHaveLength(4);
    const saved = JSON.parse(storage.getItem("ctt_moments")!);
    for (const g of saved.games) g.v = 0;
    storage.setItem("ctt_moments", JSON.stringify(saved));
    engine.asked = 0;
    await sync.startSync("tester");
    expect(engine.asked).toBe(4 * once);
    expect(checked()).toHaveLength(4);
  });

  it("two askers share one run", async () => {
    await Promise.all([sync.startSync("tester"), sync.startSync("tester")]);
    expect(states).toEqual(["fetching", "checking", "done"]);
  });

  it("says so when Chess.com is away, there are no games, or the engine can't start", async () => {
    reachable = false;
    await sync.startSync("tester");
    expect(states.at(-1)).toBe("offline");
    reachable = true;
    const all = games;
    games = [];
    await sync.startSync("tester");
    expect(states.at(-1)).toBe("empty");
    games = all;
    engine.broken = true;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await sync.startSync("tester");
    expect(states.at(-1)).toBe("failed");
    engine.broken = false;
    await sync.startSync("tester");
    expect(states.at(-1)).toBe("done");
  });

  it("stops when the browser is full, and keeps what was saved", async () => {
    sync.subscribeSync((s) => { if (s.phase === "checking" && s.game === 2) storage.full = true; });
    await sync.startSync("tester");
    expect(states.at(-1)).toBe("full");
    storage.full = false;
    expect(checked()).toEqual(["live/3"]);
  });

  it("stops when the player disconnects", async () => {
    sync.subscribeSync((s) => { if (s.phase === "checking" && s.game === 2) storage.removeItem("ctt_custom_username"); });
    await sync.startSync("tester");
    expect(states.at(-1)).toBe("idle");
    expect(checked()).toEqual(["live/3"]);
  });
});

describe("one scan at a time", () => {
  it("steps aside for the check that Training needs, and goes on after it", async () => {
    const { momentScanStepsAside } = await import("@/lib/scan-turn");
    let started = false;
    engine.onAsk = () => {
      if (started || engine.asked < 8) return;
      started = true;
      storage.setItem("ctt_analysis_heartbeat", String(Date.now()));
      void momentScanStepsAside().then(async () => {
        const before = engine.asked;
        await new Promise((r) => setTimeout(r, 400));
        expect(engine.asked).toBe(before); // not a single position meanwhile
        expect(states.at(-1)).toBe("aside");
        storage.removeItem("ctt_analysis_heartbeat");
      });
    };
    await sync.startSync("tester");
    expect(started).toBe(true);
    expect(states).toEqual(["fetching", "checking", "aside", "checking", "done"]);
    expect(checked()).toHaveLength(3);
  });

  it("waits for another tab, and takes over when that one is gone", async () => {
    storage.setItem("ctt_moments_heartbeat", `othertab,${Date.now()},1`);
    const run = sync.startSync("tester");
    await new Promise((r) => setTimeout(r, 200));
    expect(states).toEqual(["elsewhere"]);
    expect(engine.asked).toBe(0);
    storage.setItem("ctt_moments_heartbeat", `othertab,${Date.now() - 60_000},1`); // it crashed
    await run;
    expect(states).toEqual(["elsewhere", "fetching", "checking", "done"]);
  });

  it("is not kept waiting by a sign of life from before the clock was put right", async () => {
    const { checkIsRunning } = await import("@/lib/scan-turn");
    storage.setItem("ctt_moments_heartbeat", `othertab,${Date.now() + 5 * 3_600_000},1`);
    storage.setItem("ctt_analysis_heartbeat", String(Date.now() + 5 * 3_600_000));
    expect(checkIsRunning()).toBe(false);
    await sync.startSync("tester");
    expect(states).toEqual(["fetching", "checking", "done"]);
  });
});
