import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installBrowser, type FakeStorage } from "./browser-stub";
import { rememberStudied, studyOrder } from "@/lib/study-log";
import { drilledIds, loadDrills, recordDrill } from "@/lib/drill-log";
import {
  DRILL_TYPES, ROUND_SIZE, afterResult, afterSkip, drillStats, findings, loadTags, newRound, nextInRound, readyMissed, recommend, toPool, toSolve, type Pool, type Round, type Tags,
} from "@/lib/drills";
import { classifyMotif, type MissedTactic } from "@/lib/game-analysis";
import * as wp from "@/lib/woodpecker";

const pools = new Map<string, Pool>(DRILL_TYPES.map((t) => [t.id, toPool(JSON.parse(readFileSync(`public/drills/${t.id}.json`, "utf8")))]));
const pool = (type: string) => pools.get(type)!;
let tags: Tags;
beforeAll(async () => { tags = await loadTags(); });
const NONE = new Set<string>();
const LEVEL = 1357;
const DAY = 86_400_000;

let storage: FakeStorage;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 25, 9, 0));
  storage = installBrowser();
  let x = 20_261_225; // which puzzles come up is random: the same ones every time here
  vi.spyOn(Math, "random").mockImplementation(() => (x = (x * 48271) % 2147483647) / 2147483647);
});

const stats = (type: string) => drillStats(loadDrills()).get(type)!;
const ratingOf = (type: string) => drillStats(loadDrills()).get(type)?.rating ?? LEVEL;

/** Plays whole rounds. `solves` decides each attempt; returns the ids in the order they were served. */
function play(
  type: string, solves: (id: string, tryNo: number, n: number) => boolean, busy = NONE, from = pool(type), rating = () => ratingOf(type)
): { round: Round; served: string[] } {
  let round = newRound(type, drillStats(loadDrills()).get(type), LEVEL, from);
  const served: string[] = [];
  for (let n = 0; n < 500; n++) {
    const p = nextInRound(round, from, rating(), busy);
    if (!p) return { round, served };
    served.push(p.id);
    const clean = solves(p.id, served.filter((id) => id === p.id).length, served.length);
    recordDrill({ type, id: p.id, rating: p.rating, clean, ms: 6000, level: LEVEL });
    round = afterResult(round, p.id, clean, 6000);
    vi.setSystemTime(Date.now() + 10_000);
  }
  throw new Error("the round never ends");
}

describe("the types", () => {
  it("each have puzzles that can be set up, at the player's level too", () => {
    for (const t of DRILL_TYPES) {
      const list = [...pool(t.id).values()];
      expect(list.length, t.name).toBeGreaterThan(300);
      for (const p of list) {
        expect(p.themes, `${t.name} ${p.id}`).toContain(t.id);
        expect(toSolve(p)?.solution.length, `${t.name} ${p.id}`).toBe(p.moves.length - 1);
      }
      expect(list.filter((p) => p.rating >= LEVEL - 300 && p.rating <= LEVEL - 50).length, `${t.name} near 1200`).toBeGreaterThan(40);
    }
    expect(new Set(DRILL_TYPES.map((t) => t.name)).size).toBe(DRILL_TYPES.length);
  }, 30_000);
});

describe("a round", () => {
  it("is 20 different puzzles of one type, a little below the rating", () => {
    const { round, served } = play("fork", () => true);
    expect(served).toHaveLength(ROUND_SIZE);
    expect(new Set(served).size).toBe(ROUND_SIZE);
    const first = pool("fork").get(served[0])!;
    expect(first.rating).toBeGreaterThanOrEqual(LEVEL - 300);
    expect(first.rating).toBeLessThanOrEqual(LEVEL - 50);
    for (const id of served) expect(pool("fork").get(id)!.themes).toContain("fork");
    expect(round.first.every((f) => f.clean)).toBe(true);
  });

  it("repeats fitting puzzles before it turns to ones that are far too hard or easy", () => {
    const near = [...pool("fork").values()].filter((p) => p.rating >= 1100 && p.rating <= 1300).slice(0, 30);
    const far = [...pool("fork").values()].filter((p) => p.rating < 900 || p.rating > 1900).slice(0, 100);
    const small: Pool = new Map([...near, ...far].map((p) => [p.id, p]));
    const nearIds = new Set(near.map((p) => p.id));
    for (let i = 0; i < 30; i++) recordDrill({ type: "fork", id: near[i].id, rating: near[i].rating, clean: true, ms: 1, level: LEVEL });
    const longest = new Set(near.slice(0, 8).map((p) => p.id));
    for (let i = 0; i < 50; i++) {
      const p = nextInRound(newRound("fork", undefined, LEVEL, small), small, LEVEL, NONE)!;
      expect(nearIds.has(p.id) && longest.has(p.id)).toBe(true);
    }
  });

  it("never brings a missed puzzle back in the same round, nor in the next ones before its wait is over", () => {
    const { served, round } = play("skewer", () => false);
    expect(served).toHaveLength(ROUND_SIZE);
    expect(new Set(served).size).toBe(ROUND_SIZE);
    expect(round.first.some((f) => f.clean || f.earlier)).toBe(false);
    vi.setSystemTime(new Date(2026, 11, 27, 23, 0));
    expect(readyMissed(stats("skewer"))).toEqual([]);
    expect(play("skewer", () => true).served.some((id) => served.includes(id))).toBe(false);
  });

  it("starts with up to five missed ones that waited three days", () => {
    const { served } = play("skewer", () => false);
    vi.setSystemTime(new Date(2026, 11, 28, 0, 5));
    expect(readyMissed(stats("skewer"))).toHaveLength(ROUND_SIZE);
    const next = play("skewer", () => true);
    expect(next.served).toHaveLength(ROUND_SIZE);
    expect(next.served.slice(0, 5).every((id) => served.includes(id))).toBe(true);
    expect(next.served.slice(5).some((id) => served.includes(id))).toBe(false);
    expect(next.round.first.filter((f) => f.earlier)).toHaveLength(5);
    expect(stats("skewer")).toMatchObject({ gotBack: 5 });
    expect(stats("skewer").missed).toHaveLength(ROUND_SIZE - 5);
  });

  it("can be made of nothing but the missed ones that are ready", () => {
    const { served } = play("pin", (_, __, n) => n > 6);
    vi.setSystemTime(new Date(2026, 11, 28, 9, 0));
    let round = newRound("pin", stats("pin"), LEVEL, pool("pin"), true);
    expect(round.size).toBe(6);
    const again: string[] = [];
    for (let p = nextInRound(round, pool("pin"), LEVEL, NONE); p; p = nextInRound(round, pool("pin"), LEVEL, NONE)) {
      again.push(p.id);
      round = again.length === 2 ? afterSkip(round, p.id) : afterResult(round, p.id, true, 1);
    }
    expect([...again].sort()).toEqual(served.slice(0, 6).sort());
  });

  it("never uses a puzzle from a training set, or one that was drilled before", () => {
    const busy = new Set([...pool("fork").keys()].filter((_, i) => i % 2));
    const one = play("fork", () => true, busy).served;
    const two = play("fork", () => true, busy).served;
    expect([...one, ...two].some((id) => busy.has(id))).toBe(false);
    expect(new Set([...one, ...two]).size).toBe(2 * ROUND_SIZE);
  });

  it("goes round again when a small type runs out, the longest ago first", () => {
    const small: Pool = new Map([...pool("fork")].filter(([, p]) => p.rating >= 1100 && p.rating <= 1300).slice(0, 60));
    const round = () => play("fork", () => true, NONE, small, () => LEVEL).served;
    const seen = [...round(), ...round(), ...round()];
    expect(new Set(seen).size).toBe(60);
    const again = round();
    expect(new Set(again).size).toBe(ROUND_SIZE);
    const recent = seen.slice(-ROUND_SIZE);
    expect(again.filter((id) => recent.includes(id))).toEqual([]);
  });

  it("does not bring a skipped puzzle back", () => {
    let round = newRound("fork", undefined, LEVEL, pool("fork"));
    const p = nextInRound(round, pool("fork"), LEVEL, NONE)!;
    round = afterSkip(round, p.id);
    for (let i = 0; i < 200; i++) expect(nextInRound(round, pool("fork"), LEVEL, NONE)!.id).not.toBe(p.id);
  });
});

describe("missed drill puzzles", () => {
  const entry = (clean: boolean, id = "x") => recordDrill({ type: "fork", id, rating: 1300, clean, ms: 5000, level: LEVEL });
  const list = () => stats("fork").missed.map((m) => [m.id, m.misses, new Date(m.dueAt).getDate()]);
  const day = (d: number, h = 9) => vi.setSystemTime(new Date(2026, 11, d, h, 0)); // it is the 25th

  it("are only got back by a solve after three days, however often that takes", () => {
    entry(false);
    expect(list()).toEqual([["x", 1, 28]]);
    day(28); entry(false);
    expect(list()).toEqual([["x", 2, 31]]);
    day(31); entry(true);
    expect([list(), stats("fork").gotBack]).toEqual([[], 1]);
    vi.setSystemTime(new Date(2027, 1, 20)); entry(false);
    expect([stats("fork").missed[0].misses, stats("fork").gotBack]).toEqual([3, 0]);
  });

  it("wait again after being tried too soon or studied", () => {
    entry(false); entry(true); entry(false); // how a round used to go
    expect(list()).toEqual([["x", 1, 28]]);
    day(27); entry(true);
    expect(list()).toEqual([["x", 1, 30]]);
    day(29); rememberStudied("x");
    expect([list(), readyMissed(stats("fork"))]).toEqual([[["x", 1, 32 - 31]], []]);
  });

  it("are studied in an order that goes on where the last study session stopped", () => {
    entry(false, "a"); entry(false, "b"); entry(false, "c");
    day(28); entry(false, "b");
    const order = () => studyOrder(stats("fork").missed).map((m) => m.id);
    expect(order()).toEqual(["b", "c", "a"]); // the most missed first, then the latest
    day(28, 10); rememberStudied("b"); day(28, 11); rememberStudied("c");
    expect(order()).toEqual(["a", "b", "c"]);
    day(31, 12); entry(false, "c"); // missed again since
    expect(order()).toEqual(["c", "a", "b"]);
  });

  it("are listed soonest first, then the most missed", () => {
    entry(false, "a"); entry(false, "b");
    day(28); entry(false, "b"); entry(false, "c"); entry(true, "d");
    expect(list()).toEqual([["a", 1, 28], ["b", 2, 31], ["c", 1, 31]]);
  });
});

describe("the rating of a type", () => {
  it("starts at the player's level, rises with solves and falls with misses", () => {
    play("fork", () => true);
    play("pin", () => false);
    const stats = drillStats(loadDrills());
    expect(stats.get("fork")).toMatchObject({ startRating: LEVEL, tried: 20, clean: 20, lately: 20 });
    expect(stats.get("fork")!.rating).toBeGreaterThan(LEVEL + 50);
    expect(stats.get("pin")!.rating).toBeLessThan(LEVEL - 50);
    expect(stats.get("pin")!.tried, "repeats are practice").toBe(20);
  });

  it("settles near the player's real strength", () => {
    let x = 12345;
    const random = () => (x = (x * 48271) % 2147483647) / 2147483647;
    const strength = 1700;
    for (let r = 0; r < 15; r++) play("deflection", (id) => random() < 1 / (1 + 10 ** ((pool("deflection").get(id)!.rating - strength) / 400)));
    expect(Math.abs(ratingOf("deflection") - strength)).toBeLessThan(150);
  });

  it("counts a puzzle again after a month", () => {
    const again = () => recordDrill({ type: "fork", id: "x", rating: 1300, clean: true, ms: 5000, level: LEVEL });
    again();
    vi.setSystemTime(Date.now() + 5 * DAY);
    again();
    expect(drillStats(loadDrills()).get("fork")!.tried).toBe(1);
    vi.setSystemTime(Date.now() + 31 * DAY);
    again();
    expect(drillStats(loadDrills()).get("fork")).toMatchObject({ tried: 2, lately: 1 });
  });
});

describe("what to drill", () => {
  const motif = (pattern: string, found: number, missed: number) => ({ pattern, found, missed });
  /** A set in which the player tried 100 puzzles and missed the ones `misses` picks. */
  async function trained(misses: (themes: string[]) => boolean) {
    const store = wp.loadStore();
    await wp.ensureActiveSets(store);
    const set = wp.defaultSet(store, "speed")!;
    for (let i = 0; i < 100; i++) {
      const themes = tags.get(set.puzzles[i].id)!;
      wp.recordAttempt(store, { setId: set.id, index: i, correct: !misses(themes), usedHint: false, isRetry: false, solveTimeMs: 5000 });
    }
    return store;
  }
  const names = (motifs: ReturnType<typeof motif>[], store = wp.loadStore(), missedTactics: MissedTactic[] = []) =>
    recommend(findings({ motifs, missedTactics }, store, tags), drillStats(loadDrills())).map((r) => r.type.id);

  it("starts with what was missed most in the player's games", () => {
    expect(names([motif("Fork", 5, 9), motif("Pin", 1, 2), motif("Skewer", 0, 1), motif("Winning Captures", 20, 5), motif("Checks", 0, 30), motif("Quiet Moves", 0, 30)]))
      .toEqual(["fork", "hangingPiece", "pin"]);
  });

  it("finds a tactic that goes wrong in the training sets more than the rest", async () => {
    const store = await trained((themes) => themes.includes("deflection"));
    expect(names([], store)[0]).toBe("deflection");
  });

  it("says nothing without a reason", async () => {
    expect(names([])).toEqual([]);
    expect(names([motif("Fork", 8, 0), motif("Pin", 0, 1)])).toEqual([]);
    expect(names([], await trained(() => false))).toEqual([]);
  });

  it("makes room for the next one after enough drilling", () => {
    const motifs = [motif("Fork", 5, 9), motif("Pin", 3, 7)];
    expect(names(motifs)).toEqual(["fork", "pin"]);
    play("fork", () => true);
    play("fork", () => true);
    expect(names(motifs)).toEqual(["pin", "fork"]);
    vi.setSystemTime(Date.now() + 40 * DAY);
    expect(names(motifs)).toEqual(["fork", "pin"]);
  });

  it("keeps rotating, however much is drilled and however it goes", () => {
    const motifs = [motif("Fork", 5, 4), motif("Winning Captures", 15, 5), motif("Pin", 0, 2)];
    const picked: string[] = [];
    for (let day = 0; day < 40; day++) {
      picked.push(names(motifs)[0]);
      play(picked[day], (_, tryNo) => day % 3 > 0 || tryNo > 1);
      vi.setSystemTime(Date.now() + DAY);
    }
    for (const type of ["fork", "hangingPiece", "pin"]) expect(picked.slice(-15), type).toContain(type);
  });

  it("notices a type that goes badly in the drills", () => {
    for (const type of ["fork", "pin"]) { play(type, () => true); play(type, () => true); }
    play("xRayAttack", () => false);
    expect(names([])).toEqual(["xRayAttack"]);
  });

  it("sends missed checkmates to the drill of their length", () => {
    const missed = (moves: number) => ({ pattern: "Checkmates", fen: "", bestLine: Array(moves * 2 - 1).fill("a1a2") });
    const motifs = [motif("Checkmates", 1, 3)];
    expect(names(motifs, undefined, [missed(1), missed(1), missed(3)])).toEqual(["mateIn1"]);
    expect(names(motifs, undefined, [missed(3), missed(3), missed(1)])).toEqual(["mateIn3"]);
    expect(findings({ motifs, missedTactics: [missed(2)] }, wp.loadStore(), tags).byType.get("mateIn2")!.games).toEqual({ tried: 4, missed: 3, mates: true });
  });

  it("calls it a back-rank mate only when the king is shut in on its first rank", () => {
    expect(classifyMotif("6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", ["d1d8"], 1)).toBe("Back Rank Mates");
    expect(classifyMotif("r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 1", ["h5f7"], 1)).toBe("Checkmates");
  });
});

describe("the drill log", () => {
  it("is kept apart from the sets, whose puzzles stay new", async () => {
    play("fork", () => true);
    expect(storage.getItem("ctt_woodpecker")).toBeNull();
    const store = wp.loadStore();
    await wp.ensureActiveSets(store);
    const drilled = drilledIds();
    expect(store.sets.flatMap((s) => s.puzzles).some((p) => drilled.has(p.id))).toBe(false);
  });

  it("survives damage and a full browser", () => {
    storage.setItem("ctt_drills", "{broken");
    expect(loadDrills().log).toEqual([]);
    storage.full = true;
    expect(recordDrill({ type: "fork", id: "x", rating: 1300, clean: true, ms: 5000, level: LEVEL })).toBe(false);
  });

  it("keeps the order when the clock is set back", () => {
    const entry = (clean: boolean) => recordDrill({ type: "fork", id: "x", rating: 1300, clean, ms: 5000, level: LEVEL });
    entry(true);
    vi.setSystemTime(Date.now() - DAY);
    entry(false);
    expect(stats("fork").missed).toHaveLength(1);
  });
});
