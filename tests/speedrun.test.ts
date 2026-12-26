import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installBrowser, type FakeStorage } from "./browser-stub";
import { loadDrills } from "@/lib/drill-log";
import { drillStats } from "@/lib/drills";
import * as sr from "@/lib/speedrun";
import { isValidPart } from "@/lib/sync/schema";
import * as wp from "@/lib/woodpecker";

let storage: FakeStorage;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 25, 20, 0));
  storage = installBrowser();
  storage.setItem("ctt_tactics_rating", JSON.stringify({ tacticsRating: 1500, tacticsRatingHistory: [], totalPuzzlesRated: 40 }));
});
afterEach(() => { vi.useRealTimers(); });
const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);

async function masteredSet() {
  const store = wp.loadStore();
  await wp.ensureActiveSets(store);
  const set = wp.defaultSet(store, "speed")!;
  const before = sr.canRun(set);
  set.puzzles.forEach((_, index) => wp.recordAttempt(store, { setId: set.id, index, correct: true, usedHint: false, isRetry: false, solveTimeMs: 5000 }));
  return { store, set, before };
}
/** Plays the run to its end. `slipAt` are the places that go wrong. */
const play = (run: sr.Run, slipAt: number[] = [], ms = 4000) => {
  while (!sr.isOver(run)) run = sr.answer(run, slipAt.includes(run.at) ? (run.at % 2 ? "slow" : "missed") : "right", ms);
  return run;
};

describe("a speedrun", () => {
  it("opens once the set is mastered, never for calculation, and stays open after a slip", async () => {
    const { store, set, before } = await masteredSet();
    expect([before, sr.canRun(set)]).toEqual([false, true]);
    wp.recordAttempt(store, { setId: set.id, index: 0, correct: false, usedHint: false, isRetry: false, solveTimeMs: 5000 });
    expect(sr.canRun(set)).toBe(true);
    const calc = wp.defaultSet(store, "calculation")!;
    calc.completedAt = Date.now();
    expect(sr.canRun(calc)).toBe(false);
  });

  it("has every puzzle once, each time in another order", async () => {
    const { set } = await masteredSet();
    const [a, b] = [sr.newRun(set), sr.newRun(set)];
    const ids = set.puzzles.map((p) => p.id);
    expect([...a.order].sort()).toEqual([...ids].sort());
    expect(a.order).not.toEqual(ids);
    expect(a.order).not.toEqual(b.order);
  });

  it("earns Diamond only when all of it is right, and keeps the best score", async () => {
    const { set } = await masteredSet();
    const record = () => sr.runRecords(loadDrills()).get(set.id);
    expect(record()).toBeUndefined();
    const first = play(sr.newRun(set), [3, 10, 199]);
    expect([sr.score(first), sr.isPerfect(first), first.slips.map((s) => s.how)]).toEqual([197, false, ["slow", "missed", "slow"]]);
    sr.recordRun(first);
    pass(1000);
    sr.recordRun(play(sr.newRun(set), [1, 2, 3, 4]));
    expect(record()).toEqual({ runs: 2, best: 197, diamond: false, fastestMs: null });
    pass(1000);
    sr.recordRun(play(sr.newRun(set)));
    pass(1000);
    sr.recordRun(play(sr.newRun(set), [], 3000));
    pass(1000);
    sr.recordRun(play(sr.newRun(set), [0]));
    expect(record()).toEqual({ runs: 5, best: 200, diamond: true, fastestMs: 600_000 });
  });

  it("leaves the set, its reviews and the drills alone", async () => {
    const { set } = await masteredSet();
    const before = storage.getItem("ctt_woodpecker");
    const run = play(sr.newRun(set), [5]);
    sr.saveRun(run);
    sr.recordRun(run);
    expect(storage.getItem("ctt_woodpecker")).toBe(before);
    expect([...drillStats(loadDrills()).keys()]).toEqual([sr.SPEEDRUN]); // a type that no drill has
  });

  it("isn't lost when storage is full at the end", async () => {
    const { set } = await masteredSet();
    const run = play(sr.newRun(set));
    sr.saveRun(run);
    storage.full = true;
    expect(sr.recordRun(run)).toBe(false);
    storage.full = false;
    sr.saveRun(run); // the test's storage refuses everything when full; a real one takes back what was just removed
    sr.recordLeftover();
    sr.recordLeftover(); // only once
    expect(sr.runRecords(loadDrills()).get(set.id)).toMatchObject({ runs: 1, diamond: true });
  });

  it("is saved in a form the sync server already accepts", async () => {
    const { set } = await masteredSet();
    sr.recordRun(play(sr.newRun(set), [5]));
    pass(1000);
    sr.recordRun(play(sr.newRun(set)));
    expect(isValidPart("drills:2026-12", loadDrills().log, Date.now())).toBe(true);
  });
});

describe("a break in a run", () => {
  it("costs nothing between two puzzles, for up to an hour", async () => {
    const { store, set } = await masteredSet();
    const run = sr.answer(sr.newRun(set), "right", 4000);
    sr.saveRun(run);
    pass(59 * 60_000);
    expect(sr.resume(sr.loadRun(store.sets)!)).toEqual(run);
    pass(2 * 60_000);
    expect(sr.loadRun(store.sets)).toBeNull();
  });

  it("costs the puzzle that was on the board", async () => {
    const { store, set } = await masteredSet();
    sr.saveRun({ ...sr.answer(sr.newRun(set), "right", 4000), open: true });
    const back = sr.resume(sr.loadRun(store.sets)!);
    expect([back.at, sr.score(back), back.slips[0]]).toEqual([2, 1, { id: back.order[1], how: "slow" }]);
  });

  it("also when that was the last one: then the run is over", async () => {
    const { store, set } = await masteredSet();
    let run = sr.newRun(set);
    while (run.at < 199) run = sr.answer(run, "right", 4000);
    sr.saveRun({ ...run, open: true });
    const back = sr.resume(sr.loadRun(store.sets)!);
    expect([sr.isOver(back), sr.isPerfect(back), sr.score(back)]).toEqual([true, false, 199]);
  });

  it("is noticed when another tab went on, ended the run or started a new one", async () => {
    const { set } = await masteredSet();
    const run = sr.answer(sr.newRun(set), "right", 4000);
    sr.saveRun(run);
    expect(sr.isCurrent(run)).toBe(true);
    sr.saveRun(sr.answer(run, "right", 4000));
    expect(sr.isCurrent(run)).toBe(false);
    sr.saveRun(null);
    expect(sr.isCurrent(run)).toBe(false);
    pass(5);
    sr.saveRun({ ...sr.newRun(set), at: 1 });
    expect(sr.isCurrent(run)).toBe(false);
  });

  it("ends it when the set is gone or the saved run is damaged", async () => {
    const { store, set } = await masteredSet();
    sr.saveRun(sr.newRun(set));
    expect(sr.loadRun(store.sets)).not.toBeNull();
    expect(sr.loadRun([])).toBeNull();
    for (const bad of ["{", "null", "[]", '{"version":1}', '{"version":2,"order":[],"slips":[],"at":0}', JSON.stringify({ ...sr.newRun(set), at: -1 }), JSON.stringify({ ...sr.newRun(set), slips: [null] }), JSON.stringify({ ...sr.newRun(set), ms: undefined })]) {
      storage.setItem("ctt_speedrun", bad);
      expect(sr.loadRun(store.sets)).toBeNull();
    }
  });
});
