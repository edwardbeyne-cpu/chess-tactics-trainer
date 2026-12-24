import { beforeEach, describe, expect, it, vi } from "vitest";
import { installBrowser, type FakeStorage } from "./browser-stub";
import { cachedPuzzlesByTheme } from "@/data/lichess-puzzles";
import { drilledIds, loadDrills, recordDrill } from "@/lib/drill-log";
import {
  DRILL_TYPES, ROUND_SIZE, afterResult, afterSkip, drillStats, findings, indexPuzzles, newRound, nextInRound, recommend, toSolve, type Round,
} from "@/lib/drills";
import * as wp from "@/lib/woodpecker";

const puzzles = indexPuzzles(cachedPuzzlesByTheme);
const NONE = new Set<string>();
const LEVEL = 1357;
const DAY = 86_400_000;

let storage: FakeStorage;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 25, 9, 0));
  storage = installBrowser();
});

const ratingOf = (type: string) => drillStats(loadDrills()).get(type)?.rating ?? LEVEL;

/** Plays whole rounds. `solves` decides each attempt; returns the ids in the order they were served. */
function play(type: string, solves: (id: string, tryNo: number) => boolean, busy = NONE): { round: Round; served: string[] } {
  let round = newRound(type, drillStats(loadDrills()).get(type), LEVEL, puzzles);
  const served: string[] = [];
  for (let n = 0; n < 500; n++) {
    const p = nextInRound(round, puzzles, ratingOf(type), busy);
    if (!p) return { round, served };
    served.push(p.id);
    const clean = solves(p.id, served.filter((id) => id === p.id).length);
    recordDrill({ type, id: p.id, rating: p.rating, clean, ms: 6000, level: LEVEL });
    round = afterResult(round, p.id, clean, 6000);
    vi.setSystemTime(Date.now() + 10_000);
  }
  throw new Error("the round never ends");
}

describe("the types", () => {
  it("each have puzzles that can be set up, at the player's level too", () => {
    for (const t of DRILL_TYPES) {
      const list = puzzles.byType.get(t.id)!;
      expect(list.length, t.name).toBeGreaterThan(80);
      expect(toSolve(list[0]), t.name).not.toBeNull();
      expect(new Set(list.map((p) => p.id)).size).toBe(list.length);
    }
    expect(new Set(DRILL_TYPES.map((t) => t.name)).size).toBe(DRILL_TYPES.length);
  });
});

describe("a round", () => {
  it("is 20 different puzzles of one type, a little below the rating", () => {
    const { round, served } = play("fork", () => true);
    expect(served).toHaveLength(ROUND_SIZE);
    expect(new Set(served).size).toBe(ROUND_SIZE);
    const first = puzzles.byId.get(served[0])!;
    expect(first.rating).toBeGreaterThanOrEqual(LEVEL - 300);
    expect(first.rating).toBeLessThanOrEqual(LEVEL - 50);
    for (const id of served) expect(puzzles.byId.get(id)!.themes).toContain("fork");
    expect(round.first.every((f) => f.clean)).toBe(true);
  });

  it("brings a missed puzzle back after three others, until it is solved", () => {
    let missed = "";
    const { served, round } = play("pin", (id, tryNo) => { missed ||= id; return id !== missed || tryNo === 3; });
    const at = served.flatMap((id, i) => (id === missed ? [i] : []));
    expect(at).toEqual([0, 4, 8]);
    expect(round.first).toHaveLength(ROUND_SIZE);
    expect(round.first.filter((f) => !f.clean)).toHaveLength(1);
  });

  it("ends even when nothing is ever solved, and starts the next one with those", () => {
    const { served, round } = play("skewer", () => false);
    expect(round.again).toEqual([]);
    expect(served).toHaveLength(ROUND_SIZE * 4);
    const left = drillStats(loadDrills()).get("skewer")!.toRepeat;
    expect(left).toHaveLength(ROUND_SIZE);
    expect(play("skewer", () => true).served.slice(0, 5)).toEqual(left.slice(0, 5));
    expect(drillStats(loadDrills()).get("skewer")!.toRepeat).toHaveLength(ROUND_SIZE - 5);
  });

  it("never uses a puzzle from a training set, or one that was drilled before", () => {
    const busy = new Set(puzzles.byType.get("fork")!.filter((_, i) => i % 2).map((p) => p.id));
    const one = play("fork", () => true, busy).served;
    const two = play("fork", () => true, busy).served;
    expect([...one, ...two].some((id) => busy.has(id))).toBe(false);
    expect(new Set([...one, ...two]).size).toBe(2 * ROUND_SIZE);
  });

  it("goes round again when a small type runs out, the longest ago first", () => {
    const all = puzzles.byType.get("xRayAttack")!.length;
    const seen: string[] = [];
    while (seen.length < all) seen.push(...play("xRayAttack", () => true).served);
    expect(new Set(seen).size).toBe(all);
    const again = play("xRayAttack", () => true).served;
    expect(new Set(again).size).toBe(ROUND_SIZE);
    const recent = seen.slice(-ROUND_SIZE);
    expect(again.filter((id) => recent.includes(id))).toEqual([]);
  });

  it("does not bring a skipped puzzle back", () => {
    let round = newRound("fork", undefined, LEVEL, puzzles);
    const p = nextInRound(round, puzzles, LEVEL, NONE)!;
    round = afterSkip(round, p.id);
    for (let i = 0; i < 200; i++) expect(nextInRound(round, puzzles, LEVEL, NONE)!.id).not.toBe(p.id);
  });
});

describe("the rating of a type", () => {
  it("starts at the player's level, rises with solves and falls with misses", () => {
    play("fork", () => true);
    play("pin", () => false);
    const stats = drillStats(loadDrills());
    expect(stats.get("fork")).toMatchObject({ startRating: LEVEL, tried: 20, clean: 20, cleanLately: 20 });
    expect(stats.get("fork")!.rating).toBeGreaterThan(LEVEL + 50);
    expect(stats.get("pin")!.rating).toBeLessThan(LEVEL - 50);
    expect(stats.get("pin")!.tried, "repeats are practice").toBe(20);
  });

  it("settles near the player's real strength", () => {
    let x = 12345;
    const random = () => (x = (x * 48271) % 2147483647) / 2147483647;
    const strength = 1700;
    for (let r = 0; r < 15; r++) play("deflection", (id) => random() < 1 / (1 + 10 ** ((puzzles.byId.get(id)!.rating - strength) / 400)));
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
    expect(drillStats(loadDrills()).get("fork")).toMatchObject({ tried: 2, cleanLately: 1 });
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
      const themes = puzzles.byId.get(set.puzzles[i].id)!.themes;
      wp.recordAttempt(store, { setId: set.id, index: i, correct: !misses(themes), usedHint: false, isRetry: false, solveTimeMs: 5000 });
    }
    return store;
  }
  const names = (motifs: ReturnType<typeof motif>[], store = wp.loadStore()) =>
    recommend(findings(motifs, store, puzzles), drillStats(loadDrills())).map((r) => r.type.id);

  it("starts with what was missed most in the player's games", () => {
    expect(names([motif("Fork", 5, 9), motif("Pin", 1, 2), motif("Skewer", 0, 1), motif("Winning Captures", 20, 5), motif("Checks", 0, 30)]))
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
    entry(false);
    vi.setSystemTime(Date.now() - DAY);
    entry(true);
    expect(drillStats(loadDrills()).get("fork")!.toRepeat).toEqual([]);
  });
});
