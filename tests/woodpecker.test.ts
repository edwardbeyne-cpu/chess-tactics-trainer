import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installBrowser, type FakeStorage } from "./browser-stub";
import { ANALYSIS_VERSION } from "@/lib/game-analysis";
import { getTacticsRatingData, updateTacticsRating } from "@/lib/storage";
import * as wp from "@/lib/woodpecker";

let storage: FakeStorage;
const FAST = 5_000;
const SLOW = 20_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 24, 20, 0));
  storage = installBrowser();
  storage.setItem("ctt_tactics_rating", JSON.stringify({ tacticsRating: 1700, tacticsRatingHistory: [], totalPuzzlesRated: 40 }));
});
afterEach(() => { vi.useRealTimers(); });

const passDays = (n: number) => {
  const d = new Date();
  vi.setSystemTime(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 9, 0));
};

async function newSet() {
  const store = wp.loadStore();
  await wp.ensureActiveSets(store);
  const set = wp.defaultSet(store, "speed")!;
  const attempt = (index: number, over: Partial<wp.AttemptInput> = {}) =>
    wp.recordAttempt(store, { setId: set.id, index, correct: true, usedHint: false, isRetry: false, solveTimeMs: FAST, ...over })!;
  const masterBlock = (block: number) => {
    let last!: wp.AttemptOutcome;
    for (let i = block * 50; i < (block + 1) * 50; i++) last = attempt(i);
    return last;
  };
  return { store, set, attempt, masterBlock };
}

describe("a new set", () => {
  it("has 200 different puzzles that climb from below the level to above it", async () => {
    const { set } = await newSet();
    expect(set.puzzles).toHaveLength(200);
    expect(new Set(set.puzzles.map((p) => p.id)).size).toBe(200);
    const ratings = set.puzzles.map((p) => p.rating);
    expect(Math.min(...ratings)).toBeGreaterThanOrEqual(1450);
    expect(Math.max(...ratings)).toBeLessThanOrEqual(1850);
    expect(ratings).toEqual([...ratings].sort((a, b) => a - b));
  });

  it("mixes the player's own missed chances into every block", async () => {
    storage.setItem("ctt_custom_username", "tester");
    storage.setItem("ctt_game_analysis", JSON.stringify({
      version: ANALYSIS_VERSION, username: "tester", analyzedAt: new Date().toISOString(), weaknesses: [{ pattern: "Pin" }],
      missedTactics: Array.from({ length: 30 }, (_, i) => ({
        pattern: "Fork", fen: `6k1/5ppp/8/8/8/${i % 8 || ""}P${7 - (i % 8) || ""}/${i > 7 ? "P7" : "8"}/${i > 15 ? "1" : "R"}${i > 15 ? "R5K" : "6K"} w - - 0 1`,
        bestLine: ["a1a8"], playedSan: "h3", bestSan: "Ra8#", gameUrl: "https://example.test/g",
      })),
    }));
    const { set } = await newSet();
    expect(set.puzzles).toHaveLength(200);
    const perBlock = [0, 1, 2, 3].map((b) => wp.blockPuzzles(set, b).filter((p) => p.source === "own-game").length);
    expect(Math.min(...perBlock)).toBeGreaterThanOrEqual(5);
    expect(set.puzzles.find((p) => p.source === "own-game")?.meta).toMatchObject({ youPlayed: "h3", best: "Ra8#" });
  });
});

describe("new misses from later games", () => {
  it("fill untried slots of the current set and leave progress alone", async () => {
    const { store, set, attempt } = await newSet();
    for (let i = 0; i < 40; i++) attempt(i);
    const kept = set.puzzles.slice(0, 40).map((p) => p.id);
    storage.setItem("ctt_custom_username", "tester");
    storage.setItem("ctt_game_analysis", JSON.stringify({
      version: ANALYSIS_VERSION, username: "tester", analyzedAt: new Date().toISOString(),
      missedTactics: Array.from({ length: 10 }, (_, i) => ({
        pattern: "Fork", fen: `6k1/5ppp/8/8/8/${i % 8 || ""}P${7 - (i % 8) || ""}/${i > 7 ? "P7" : "8"}/R5K1 w - - 0 1`, bestLine: ["a1a8"],
      })),
    }));
    expect(wp.addOwnGamePuzzles(store, set.id)).toBe(10);
    expect(wp.addOwnGamePuzzles(store, set.id)).toBe(0);
    expect(set.puzzles.slice(0, 40).map((p) => p.id)).toEqual(kept);
    expect(set.puzzles).toHaveLength(200);
    expect(set.puzzles.filter((p) => p.source === "own-game")).toHaveLength(10);
  });
});

describe("blocks of 50", () => {
  it("goes on to puzzles that were never tried, block after block, whatever went wrong before", async () => {
    const { store, set, attempt } = await newSet();
    const how = [{}, { correct: false }, { solveTimeMs: SLOW }, { usedHint: true, correct: false }];
    for (let n = 0; n < 200; n++) {
      expect(wp.nextUp(store, set)).toEqual({ setId: set.id, index: n, mode: "practice" }); // each one once, in order
      expect(wp.unlockedBlocks(set)).toBe(Math.floor(n / 50) + 1);
      const out = attempt(n, how[n % 4]);
      expect(out.unlockedBlock).toBe(n % 50 === 49 && n < 199 ? (n + 1) / 50 + 1 : null);
      expect(out.setComplete).toBe(false);
    }
    // All 200 tried, 50 of them mastered: nothing to do today.
    expect([wp.nextUp(store, set), wp.nextNew(set), wp.untriedLeft(set), wp.summarize(set).mastered]).toEqual([null, null, 0, 50]);
    expect(wp.missedPuzzles(store, "speed")).toHaveLength(150);
  });

  it("comes back for a skipped puzzle before it opens the next block", async () => {
    const { store, set, attempt } = await newSet();
    wp.skipPuzzle(store, set.id, 0);
    for (let i = 1; i < 50; i++) attempt(i, i % 2 ? {} : { solveTimeMs: SLOW });
    expect(wp.nextUp(store, set)).toMatchObject({ index: 0, mode: "practice" });
    expect([wp.unlockedBlocks(set), wp.untriedLeft(set)]).toEqual([1, 1]);
    expect(attempt(0).unlockedBlock).toBe(2);
  });

  it("offers what is due first, and new puzzles as well", async () => {
    const { store, set, attempt } = await newSet();
    for (let i = 0; i < 5; i++) attempt(i);
    passDays(1);
    expect(wp.nextUp(store, set)).toMatchObject({ mode: "review" });
    expect(wp.nextNew(set)).toEqual({ setId: set.id, index: 5, mode: "practice" });
  });

  it("opens block 2 on the 50th mastered puzzle and carries on at puzzle 51", async () => {
    const { store, set, attempt } = await newSet();
    for (let i = 0; i < 49; i++) expect(attempt(i).unlockedBlock).toBeNull();
    expect(attempt(49).unlockedBlock).toBe(2);
    expect(wp.nextUp(store, set)).toMatchObject({ index: 50, mode: "practice" });
  });

  it("completes the set after all four blocks", async () => {
    const { set, masterBlock } = await newSet();
    expect([0, 1, 2].map((b) => masterBlock(b).unlockedBlock)).toEqual([2, 3, 4]);
    expect(masterBlock(3).setComplete).toBe(true);
    expect(set.completedAt).not.toBeNull();
  });

  it("completes the set only once every puzzle is mastered and nothing waits, and then for good", async () => {
    const { store, set, attempt, masterBlock } = await newSet();
    attempt(5, { correct: false });
    attempt(6, { solveTimeMs: SLOW });
    for (let i = 0; i < 50; i++) if (i !== 5 && i !== 6) attempt(i);
    [1, 2, 3].forEach((b) => expect(masterBlock(b).setComplete).toBe(false));
    expect([wp.nextUp(store, set), wp.loadStore().sets.find((s) => s.id === set.id)!.completedAt]).toEqual([null, null]);
    passDays(3);
    expect(attempt(5).setComplete).toBe(false);
    expect(attempt(0, { correct: false }).setComplete).toBe(false); // a review goes wrong
    expect(attempt(6).setComplete).toBe(false); // that one has to come back as well
    expect(wp.missedPuzzles(store, "speed").map((m) => m.index)).toEqual([0]);
    passDays(3);
    expect(attempt(0).setComplete).toBe(true);
    expect(wp.summarize(set).mastered).toBe(200);
    attempt(1, { correct: false });
    expect(wp.summarize(set).mastered).toBe(199);
    expect(wp.loadStore().sets.find((s) => s.id === set.id)!.completedAt).not.toBeNull();
  });

  it("completes a calculation set without waiting for the lines that went wrong", async () => {
    const { store } = await newSet();
    const calc = wp.defaultSet(store, "calculation")!;
    calc.puzzles.forEach((_, index) => wp.recordAttempt(store, { setId: calc.id, index, correct: index % 3 > 0, usedHint: false, isRetry: false, solveTimeMs: 90_000 }));
    expect(calc.completedAt).not.toBeNull();
    expect(wp.missedPuzzles(store, "calculation")).toHaveLength(17);
  });

  it("keeps your place when you jump to another square", async () => {
    const { store, set, attempt } = await newSet();
    for (let i = 0; i < 10; i++) attempt(i, { solveTimeMs: SLOW });
    attempt(3);
    expect(wp.nextUp(store, set)!.index).toBe(10);
  });
});

describe("spaced repetition", () => {
  it("brings a mastered puzzle back after 1, 3, 7 and 21 days, then it is learned", async () => {
    const { store, set, attempt } = await newSet();
    expect(attempt(0).nextReviewDays).toBe(1);
    for (const [gap, next] of [[1, 3], [3, 7], [7, 21], [21, null]] as const) {
      if (gap > 1) {
        passDays(gap - 1);
        expect(wp.dueReviews(store, "speed")).toHaveLength(0);
        passDays(1);
      } else passDays(1);
      expect(wp.nextUp(store, set)).toMatchObject({ index: 0, mode: "review" });
      const out = attempt(0);
      expect(out.wasReview).toBe(true);
      expect(out.nextReviewDays).toBe(next);
    }
    expect(wp.isLearned(set.puzzles[0])).toBe(true);
    passDays(400);
    expect(wp.dueReviews(store, "speed")).toHaveLength(0);
  });

  it("makes a review that was too slow wait 3 days", async () => {
    const { store, set, attempt } = await newSet();
    attempt(0);
    passDays(1);
    expect(attempt(0, { solveTimeMs: SLOW })).toMatchObject({ status: "fast", nextReviewDays: 3, inMissed: true, misses: 0 });
    expect(wp.nextUp(store, set)!.index).toBe(1);
    expect(attempt(0)).toMatchObject({ early: true, status: "fast", nextReviewDays: 3 });
    passDays(3);
    expect(attempt(0)).toMatchObject({ gotBack: true, status: "mastered", nextReviewDays: 7 });
  });

  it("does not demote a mastered puzzle for slow extra practice", async () => {
    const { attempt } = await newSet();
    attempt(0);
    expect(attempt(0, { solveTimeMs: SLOW })).toMatchObject({ status: "mastered", nextReviewDays: 1 });
  });

  it("keeps reviewing a finished set, and a slip there returns another day", async () => {
    const { store, set, attempt, masterBlock } = await newSet();
    [0, 1, 2, 3].forEach(masterBlock);
    const second = await wp.generateSet(store, "speed");
    expect(second.ratingFloor).toBeGreaterThan(set.ratingFloor);
    passDays(1);
    expect(wp.dueReviews(store, "speed")).toHaveLength(200);
    attempt(7, { correct: false });
    attempt(8, { solveTimeMs: SLOW });
    const due = () => wp.dueReviews(store, "speed").map((r) => r.index).filter((i) => i === 7 || i === 8);
    expect(due()).toEqual([]);
    passDays(2);
    expect(due()).toEqual([]);
    passDays(1);
    expect(due().sort()).toEqual([7, 8]);
    expect(set.completedAt).not.toBeNull();
  });

  it("counts upcoming reviews by day", async () => {
    const { store, attempt } = await newSet();
    for (let i = 0; i < 12; i++) attempt(i);
    expect(wp.reviewForecast(store, 3)).toEqual([0, 12, 0]);
    passDays(2);
    expect(wp.reviewForecast(store, 3)).toEqual([12, 0, 0]);
  });
});

describe("missed puzzles", () => {
  const missed = (store: wp.WoodpeckerStore) => wp.missedPuzzles(store, "speed").map((m) => [m.index, m.misses, wp.daysUntil(m.dueAt)]);

  it.each([["missed", {}], ["solved with a hint", { usedHint: true }]])("wait 3 days when %s, as often as it takes, and only then count", async (_, how) => {
    const { store, set, attempt } = await newSet();
    for (const misses of [1, 2, 3]) {
      expect(attempt(0, { correct: false, ...how })).toMatchObject({ nextReviewDays: 3, misses, inMissed: true, status: "missed" });
      expect(missed(store)).toEqual([[0, misses, 3]]);
      expect(wp.nextUp(store, set)).toMatchObject({ index: 1, mode: "practice" }); // not straight back
      passDays(2);
      expect(wp.nextMissed(store, "speed")).toBeNull();
      passDays(1);
      expect(wp.nextMissed(store, "speed")).toEqual({ setId: set.id, index: 0, mode: "review" });
    }
    expect(attempt(0)).toMatchObject({ gotBack: true, newlyMastered: true, inMissed: false, nextReviewDays: 7, misses: 3 });
    expect(missed(store)).toEqual([]);
    expect(wp.gotBackCount(store, "speed")).toBe(1);
    // Missed again much later: back on the list, no longer mastered.
    passDays(7);
    expect(attempt(0, { correct: false, ...how })).toMatchObject({ inMissed: true, misses: 4, nextReviewDays: 3, status: "missed" });
  });

  it("count for nothing when practiced too soon, and wait again from then", async () => {
    const { store, set, attempt } = await newSet();
    attempt(0, { correct: false });
    const before = { ...set.puzzles[0] };
    attempt(0, { isRetry: true }); // straight after
    passDays(2);
    for (const how of [{}, { correct: false }, { solveTimeMs: SLOW }, { correct: false, usedHint: true }]) {
      expect(attempt(0, how)).toMatchObject({ early: true, status: "missed", newlyMastered: false, gotBack: false, misses: 1, nextReviewDays: 3 });
    }
    expect(set.puzzles[0]).toMatchObject({ attempts: before.attempts, solves: before.solves, bestTimeMs: null });
    expect(wp.solvedToday(store)).toBe(0);
    expect(set.puzzles[0].masteredAt).toBeUndefined();
    passDays(3);
    expect(attempt(0)).toMatchObject({ gotBack: true, status: "mastered" });
  });

  it("wait again after they were studied, and studying never brings a date closer", async () => {
    const { store, set, attempt } = await newSet();
    attempt(0, { correct: false });
    attempt(1);
    const ref = (index: number) => ({ setId: set.id, index });
    passDays(3);
    expect(missed(store)).toEqual([[0, 1, 0]]);
    wp.markStudied(store, [ref(0), ref(1)]);
    expect(missed(wp.loadStore())).toEqual([[0, 1, 3]]);
    expect(wp.daysUntil(set.puzzles[1].dueAt!)).toBe(0); // never missed: its review stays
    set.puzzles[0].dueAt! += 5 * 86_400_000;
    wp.markStudied(store, [ref(0)]);
    expect(missed(store)).toEqual([[0, 1, 8]]);
  });

  it("wait 3 more days when right but slow: getting faster right away would be from memory", async () => {
    const { store, set, attempt } = await newSet();
    attempt(0, { correct: false });
    passDays(3);
    expect(attempt(0, { solveTimeMs: SLOW })).toMatchObject({ gotBack: false, inMissed: true, nextReviewDays: 3, misses: 1, status: "missed" });
    expect(wp.nextUp(store, set)!.index).toBe(1);
  });

  it("don't hold up the next block", async () => {
    const { store, set, attempt } = await newSet();
    attempt(5, { correct: false });
    for (let i = 0; i < 49; i++) if (i !== 5) expect(attempt(i).unlockedBlock).toBeNull();
    expect(attempt(49, { correct: false }).unlockedBlock).toBe(2); // also when the last one is missed
    expect(wp.summarize(set, wp.blockPuzzles(set, 0))).toMatchObject({ mastered: 48, missed: 2 });
    expect(missed(store)).toEqual([[5, 1, 3], [49, 1, 3]]);
  });

  it("are listed soonest first, then the most missed, and only for this kind of session", async () => {
    const { store, attempt } = await newSet();
    const calculation = wp.defaultSet(store, "calculation")!;
    wp.recordAttempt(store, { setId: calculation.id, index: 3, correct: false, usedHint: false, isRetry: false, solveTimeMs: FAST });
    attempt(2, { correct: false });
    passDays(3);
    attempt(0, { correct: false });
    passDays(1);
    attempt(1, { correct: false });
    attempt(2, { correct: false });
    expect(missed(store)).toEqual([[0, 1, 2], [2, 2, 3], [1, 1, 3]]);
    expect(wp.missedPuzzles(store, "calculation").map((m) => m.index)).toEqual([3]);
  });

  it("are joined by slow ones: those wait as long, count for nothing before, and are no misses", async () => {
    const { store, set, attempt } = await newSet();
    expect(attempt(0, { solveTimeMs: SLOW })).toMatchObject({ status: "fast", inMissed: true, misses: 0, nextReviewDays: 3, newlyMastered: false });
    expect(attempt(1, { solveTimeMs: 45_000 })).toMatchObject({ status: "slow", inMissed: true });
    expect(missed(store)).toEqual([[0, 0, 3], [1, 0, 3]]);
    passDays(1);
    const solved = wp.solvedToday(store);
    for (const how of [{}, { correct: false }, { correct: false, usedHint: true }]) {
      expect(attempt(0, how)).toMatchObject({ early: true, status: "fast", misses: 0, nextReviewDays: 3, newlyMastered: false });
    }
    expect([wp.solvedToday(store), set.puzzles[0].attempts, set.puzzles[0].bestTimeMs]).toEqual([solved, 1, SLOW]);
    wp.markStudied(store, [{ setId: set.id, index: 1 }]);
    expect(missed(store)).toEqual([[0, 0, 3], [1, 0, 3]]); // practicing and studying both start the wait over
    passDays(3);
    expect(wp.nextMissed(store, "speed")).toMatchObject({ mode: "review" });
    expect(attempt(0, { solveTimeMs: SLOW })).toMatchObject({ gotBack: false, inMissed: true, misses: 0, nextReviewDays: 3 });
    expect(attempt(1)).toMatchObject({ gotBack: true, newlyMastered: true, nextReviewDays: 7 });
    expect(wp.gotBackCount(store, "speed")).toBe(0); // it was never missed
  });

  it("from before slow ones waited: those get their wait from the last try, and the next block opens", async () => {
    const { store, set, attempt } = await newSet();
    for (let i = 0; i < 50; i++) attempt(i);
    // The way the app used to save a slow solve: still coming round in the block, or due again tomorrow.
    for (const i of [3, 4]) Object.assign(set.puzzles[i], { bestTimeMs: SLOW, reviewStage: 0, dueAt: null });
    set.puzzles[4].dueAt = wp.dayStart(1);
    set.unlockedBlocks = 1;
    wp.saveStore(store);
    passDays(1);
    const again = wp.loadStore();
    const now = again.sets.find((s) => s.id === set.id)!;
    expect(missed(again)).toEqual([[3, 0, 2], [4, 0, 2]]);
    expect([wp.unlockedBlocks(now), wp.nextIndex(now)]).toEqual([2, 50]);
    const saved = storage.getItem("ctt_woodpecker");
    wp.loadStore();
    expect(storage.getItem("ctt_woodpecker")).toBe(saved); // settled after one time
    passDays(2);
    expect(missed(wp.loadStore())).toEqual([[3, 0, 0], [4, 0, 0]]);
  });

  it("from before this list existed get their wait, also when they were mastered right after the miss", async () => {
    const { store, set, attempt } = await newSet();
    for (let i = 0; i < 50; i++) attempt(i);
    const [mastered, cycling, slow] = [set.puzzles[0], set.puzzles[50], set.puzzles[51]];
    // The way the app used to save them: mastered after a miss and due tomorrow, or still coming round in the block.
    Object.assign(mastered, { attempts: 3 });
    Object.assign(cycling, { attempts: 1, lastAttemptAt: Date.now(), dueAt: null, reviewStage: 0 });
    Object.assign(slow, { attempts: 2, solves: 1, bestTimeMs: SLOW, lastAttemptAt: Date.now(), dueAt: null, reviewStage: 0 });
    wp.saveStore(store);
    passDays(1);
    const again = wp.loadStore();
    expect(missed(again)).toEqual([[0, 2, 2], [50, 1, 2], [51, 1, 2]]);
    const now = again.sets.find((s) => s.id === set.id)!;
    expect(wp.summarize(now)).toMatchObject({ mastered: 49, missed: 3, fresh: 148 }); // each one counted once
    expect([now.puzzles[0].masteredAt, wp.unlockedBlocks(now), wp.nextIndex(now)]).toEqual([mastered.masteredAt, 2, 52]);
    const saved = storage.getItem("ctt_woodpecker");
    wp.loadStore();
    expect(storage.getItem("ctt_woodpecker")).toBe(saved); // settled after one time
  });

  it("still wait when a device on an older version solved them slowly meanwhile", async () => {
    const { store, set, attempt } = await newSet();
    attempt(0, { correct: false });
    for (let i = 1; i < 50; i++) attempt(i);
    // That version keeps the stage and the date, but saves the time.
    Object.assign(set.puzzles[0], { attempts: 2, solves: 1, bestTimeMs: SLOW });
    set.unlockedBlocks = 1;
    wp.saveStore(store);
    const again = wp.loadStore();
    const now = again.sets.find((s) => s.id === set.id)!;
    expect([wp.unlockedBlocks(now), wp.nextIndex(now), missed(again)]).toEqual([2, 50, [[0, 1, 3]]]);
    passDays(3);
    expect(wp.recordAttempt(again, { setId: set.id, index: 0, correct: true, usedHint: false, isRetry: false, solveTimeMs: FAST })).toMatchObject({ gotBack: true, status: "mastered" });
  });

  it("keep their time when a limit is set and taken away again", async () => {
    const { store, set, attempt } = await newSet();
    wp.setMasteryRule(store, set.id, "anySolve");
    attempt(0, { correct: false });
    passDays(3);
    expect(attempt(0, { solveTimeMs: 45_000 })).toMatchObject({ status: "mastered", gotBack: true });
    wp.setMasteryRule(store, set.id, "under10s");
    expect(wp.puzzleStatus(set.puzzles[0], "under10s")).not.toBe("mastered");
    wp.setMasteryRule(store, set.id, "anySolve");
    expect(set.puzzles[0]).toMatchObject({ bestTimeMs: 45_000 });
    expect(missed(store)).toEqual([[0, 1, 3]]); // once more, and it counts again
    passDays(3);
    expect(attempt(0, { solveTimeMs: 45_000 })).toMatchObject({ status: "mastered", gotBack: true });
  });

  it("are ready on the same day the list says so, also in another time zone", async () => {
    const zone = process.env.TZ;
    try {
      for (const [from, to] of [["America/New_York", "America/Chicago"], ["America/New_York", "Europe/Paris"], ["Europe/Paris", "America/Los_Angeles"]]) {
        process.env.TZ = from;
        vi.setSystemTime(new Date(2026, 11, 21, 12));
        storage.removeItem("ctt_woodpecker");
        const { store, attempt } = await newSet();
        attempt(0, { correct: false });
        process.env.TZ = to;
        let readyAfter = 0;
        for (let hour = 0; hour < 110; hour++) {
          vi.setSystemTime(Date.now() + 3_600_000);
          const says = wp.daysUntil(wp.missedPuzzles(store, "speed")[0].dueAt) === 0;
          expect(wp.nextMissed(store, "speed") !== null, `${from} to ${to}, hour ${hour}`).toBe(says);
          if (says && !readyAfter) readyAfter = hour + 1;
        }
        expect(readyAfter, `${from} to ${to}`).toBeGreaterThan(48);
        expect(readyAfter).toBeLessThan(85);
      }
    } finally {
      if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
    }
  });

  it("keep waiting when the time limit is changed", async () => {
    const { store, set, attempt } = await newSet();
    attempt(0, { correct: false });
    wp.setMasteryRule(store, set.id, "anySolve");
    expect(missed(store)).toEqual([[0, 1, 3]]);
    wp.setMasteryRule(store, set.id, "under10s");
    expect(missed(store)).toEqual([[0, 1, 3]]);
  });
});

describe("when a puzzle was mastered", () => {
  it("records the first time and keeps it through a slip", async () => {
    const { set, attempt } = await newSet();
    attempt(0);
    const first = set.puzzles[0].masteredAt;
    expect(first).toBe(Date.now());
    passDays(1);
    attempt(0, { correct: false });
    attempt(0);
    expect(set.puzzles[0].masteredAt).toBe(first);
    expect(set.puzzles[1].masteredAt).toBeUndefined();
  });
});

describe("a clock that is set back", () => {
  it("never dates a change before the one it replaces", async () => {
    const { store, set: { id }, attempt } = await newSet();
    const dates = () => {
      const set = wp.loadStore().sets.find((s) => s.id === id)!;
      const { updatedAt, tacticsRatingHistory } = getTacticsRatingData();
      return [set.puzzles[0].lastAttemptAt, set.puzzles[1].lastAttemptAt, set.ruleAt!, set.tunedAt!, set.layoutAt!, updatedAt!, tacticsRatingHistory.at(-1)!.at!];
    };
    const real = Date.now();
    vi.setSystemTime(real + 5 * 3_600_000);
    attempt(0, { correct: false });
    attempt(1, { correct: false });
    wp.setMasteryRule(store, id, "anySolve");
    await wp.shiftDifficulty(store, id, 100);
    updateTacticsRating(1700, false);
    const before = dates();
    vi.setSystemTime(real);
    attempt(0);
    attempt(1, { isRetry: true });
    wp.setMasteryRule(store, id, "under10s");
    await wp.shiftDifficulty(store, id, 100);
    updateTacticsRating(1700, true);
    dates().forEach((at, i) => expect(at, `date ${i}`).toBeGreaterThan(before[i]));
  });
});

describe("mastered total and the time limit", () => {
  it("does not keep slow solves that only counted while the limit was off", async () => {
    const { store, set, attempt } = await newSet();
    attempt(0);
    attempt(1, { solveTimeMs: SLOW });
    const count = (s: wp.WoodpeckerStore) => s.sets[0].puzzles.filter((p) => p.masteredAt).length;
    wp.setMasteryRule(store, set.id, "anySolve");
    let now = wp.loadStore();
    expect(count(now)).toBe(2);
    wp.setMasteryRule(now, set.id, "under10s");
    now = wp.loadStore();
    expect(count(now)).toBe(1);
  });
});

describe("fair scoring", () => {
  it("gives no credit for a retry or a hint", async () => {
    const { set, attempt } = await newSet();
    attempt(0, { correct: false });
    expect(attempt(0, { isRetry: true }).status).toBe("missed");
    expect(attempt(1, { correct: false, usedHint: true }).status).toBe("missed");
    expect(set.puzzles[0].attempts).toBe(1);
  });
});

describe("time limit", () => {
  it("makes slow solves wait when the limit is switched back on, and opens a finished set again", async () => {
    const { store, set, attempt, masterBlock } = await newSet();
    wp.setMasteryRule(store, set.id, "anySolve");
    expect(attempt(0, { solveTimeMs: SLOW }).status).toBe("mastered");
    [0, 1, 2, 3].forEach((b) => (b ? masterBlock(b) : Array.from({ length: 49 }, (_, i) => attempt(i + 1))));
    expect(set.completedAt).not.toBeNull();
    wp.setMasteryRule(store, set.id, "under10s");
    expect(wp.missedPuzzles(store, "speed").map((m) => [m.index, wp.daysUntil(m.dueAt)])).toEqual([[0, 3]]);
    expect([set.completedAt, wp.nextIndex(set, 0)]).toEqual([null, -1]);
    passDays(3);
    expect(attempt(0)).toMatchObject({ status: "mastered", setComplete: true });
  });

  it("asks for every puzzle under 10 seconds once the limit was off for a while, however often a slow one was solved", async () => {
    const { store, set, attempt, masterBlock } = await newSet();
    const complete = () => wp.loadStore().sets.find((s) => s.id === set.id)!.completedAt !== null;
    wp.setMasteryRule(store, set.id, "anySolve");
    attempt(0, { solveTimeMs: SLOW });
    passDays(1);
    attempt(0, { solveTimeMs: SLOW }); // its review: the date of mastering is no longer that of the last try
    for (let i = 1; i < 50; i++) attempt(i);
    [1, 2, 3].forEach(masterBlock);
    expect(complete()).toBe(true);
    wp.setMasteryRule(store, set.id, "under10s");
    expect([set.completedAt, complete()]).toEqual([null, false]);
    wp.setMasteryRule(store, set.id, "anySolve");
    expect(set.completedAt).not.toBeNull(); // at once, not only after a reload
    wp.setMasteryRule(store, set.id, "under10s");
    passDays(3);
    expect(attempt(0).setComplete).toBe(true);
  });
});

describe("difficulty", () => {
  it("replaces only untouched puzzles", async () => {
    const { store, set, attempt } = await newSet();
    for (let i = 0; i < 20; i++) attempt(i, { correct: i % 4 === 0 });
    expect(wp.difficultyAdvice(set)).toBe("easier");
    const kept = set.puzzles.slice(0, 20).map((p) => p.id);
    expect(await wp.shiftDifficulty(store, set.id, -100)).toBe(180);
    const after = store.sets.find((s) => s.id === set.id)!;
    expect(after.puzzles.slice(0, 20).map((p) => p.id)).toEqual(kept);
    expect(after.puzzles.slice(20).every((p) => p.rating >= 1350 && p.rating <= 1750)).toBe(true);
    expect(new Set(after.puzzles.map((p) => p.id)).size).toBe(200);
    expect(wp.difficultyAdvice(after)).toBeNull();
  });
});

describe("the player's level", () => {
  const rapid = (rating: number) => storage.setItem("ctt_platform_ratings_v2", JSON.stringify({ rapid: rating, blitz: null, bullet: null, main: "rapid" }));
  const appRating = (tacticsRating: number, totalPuzzlesRated: number) =>
    storage.setItem("ctt_tactics_rating", JSON.stringify({ tacticsRating, tacticsRatingHistory: [], totalPuzzlesRated }));

  it("comes from the rapid rating until the app's own rating means something", async () => {
    rapid(1257);
    appRating(800, 0);
    expect((await newSet()).set).toMatchObject({ targetRating: 1357, ratingFloor: 1100, ratingCeiling: 1500 });
    storage.removeItem("ctt_woodpecker");
    appRating(1600, 80);
    expect((await newSet()).set).toMatchObject({ targetRating: 1600, ratingFloor: 1350, ratingCeiling: 1750 });
  });

  it("makes the next set a step up, never a leap", async () => {
    rapid(1257);
    const { store } = await newSet(); // app rating 1700
    appRating(2300, 300);
    expect(await wp.generateSet(store, "speed")).toMatchObject({ ratingFloor: 1900, ratingCeiling: 2100 });
    appRating(900, 400);
    expect((await wp.generateSet(store, "speed")).ratingFloor).toBe(2000);
  });

  it("offers a climb when a set lies below it, and keeps what was done", async () => {
    appRating(1050, 0); // no Chess.com rating known: a set from 800 to 1200
    const { store, set, masterBlock } = await newSet();
    masterBlock(0);
    expect(wp.levelOffer(set)).toBeNull();
    rapid(1257);
    expect(wp.levelOffer(set)).toEqual({ level: 1357, from: "rapid", rating: 1257, floor: 1100, ceiling: 1500, untried: 150 });
    const done = set.puzzles.slice(0, 50).map((p) => p.id);
    expect(await wp.matchLevel(store, set.id)).toBe(150);

    const after = wp.loadStore().sets.find((s) => s.id === set.id)!;
    expect(after.puzzles.slice(0, 50).map((p) => p.id)).toEqual(done);
    expect(wp.summarize(after, wp.blockPuzzles(after, 0)).mastered).toBe(50);
    const rest = after.puzzles.slice(50).map((p) => p.rating);
    expect(rest).toEqual([...rest].sort((a, b) => a - b));
    expect([rest[0] >= 1100, rest[149] <= 1500, new Set(after.puzzles.map((p) => p.id)).size]).toEqual([true, true, 200]);
    expect(wp.levelOffer(after)).toBeNull();
    expect(await wp.matchLevel(store, set.id), "asked twice").toBe(0);
  });

  it("offers nothing for a set that reaches above the player's rating, or is meant to be hard", async () => {
    appRating(1350, 0);
    const { store, set } = await newSet(); // 1100 to 1500
    rapid(1450);
    expect(wp.levelOffer(set)).toBeNull();
    rapid(1501);
    const offer = wp.levelOffer(set)!;
    expect(offer).toMatchObject({ floor: 1350, ceiling: 1750 });
    const calculation = store.sets.find((s) => s.kind === "calculation")!;
    calculation.ratingCeiling = 900;
    expect(wp.levelOffer(calculation)).toBeNull();
  });

  it("builds a full set when the saved rating is damaged", async () => {
    for (const damaged of ["{}", "5", "[]", '{"tacticsRating":null}']) {
      storage.removeItem("ctt_woodpecker");
      storage.setItem("ctt_tactics_rating", damaged);
      expect((await newSet()).set.puzzles, damaged).toHaveLength(200);
    }
  });

  it("does not ask again once the player has chosen", async () => {
    appRating(1050, 0);
    const { store, set } = await newSet();
    rapid(1257);
    wp.keepDifficulty(store, set.id);
    expect(wp.levelOffer(wp.loadStore().sets.find((s) => s.id === set.id)!)).toBeNull();
  });

  it("offers it again when the harder puzzles are too easy as well", async () => {
    appRating(1050, 0);
    const { store, set, attempt } = await newSet(); // 800 to 1200
    rapid(1257);
    await wp.shiftDifficulty(store, set.id, 50);
    passDays(1);
    for (let i = 0; i < 14; i++) attempt(i);
    const now = () => wp.levelOffer(store.sets.find((s) => s.id === set.id)!);
    expect(now()).toBeNull();
    attempt(14);
    expect(now()).toMatchObject({ floor: 1100, ceiling: 1500, untried: 185 });
    wp.keepDifficulty(store, set.id);
    passDays(1);
    for (let i = 15; i < 50; i++) attempt(i);
    expect(wp.difficultyAdvice(store.sets.find((s) => s.id === set.id)!)).toBe("harder");
    expect(now(), "turned down is turned down").toBeNull();
  });

  it("offers nothing that would not be harder", async () => {
    appRating(2400, 0);
    const { set } = await newSet();
    rapid(2900);
    expect([set.ratingCeiling, wp.levelOffer(set)]).toEqual([2550, null]);
  });
});

describe("calculation sets", () => {
  const calcOf = (store: wp.WoodpeckerStore) => store.sets.find((s) => s.kind === "calculation")!;
  /** As they were built when the pieces still moved while solving: 400 to 700 above the level. */
  async function oldSet(tried = 0) {
    const { store } = await newSet(); // level 1700
    const calc = calcOf(store);
    await wp.shiftDifficulty(store, calc.id, 250);
    const old = store.sets.find((s) => s.id === calc.id)!;
    delete old.tunedAt;
    delete old.layoutAt;
    old.targetRating = 1700; // the level it was built for
    wp.saveStore(store);
    for (let index = 0; index < tried; index++) wp.recordAttempt(store, { setId: calc.id, index, correct: index % 2 === 0, usedHint: false, isRetry: false, solveTimeMs: 90_000 });
    return store;
  }

  it("run from 150 to 450 above the level, and start with the easiest", async () => {
    const { store } = await newSet();
    const calc = calcOf(store);
    expect(calc).toMatchObject({ targetRating: 1700, ratingFloor: 1850, ratingCeiling: 2150, masteryRule: "anySolve" });
    expect(calc.puzzles).toHaveLength(50);
    expect(calc.puzzles.every((p) => p.rating >= 1850 && p.rating <= 2150 && p.solution.length >= 5)).toBe(true);
    const ratings = calc.puzzles.filter((p) => p.solution.length === 5).map((p) => p.rating);
    expect(ratings).toEqual([...ratings].sort((a, b) => a - b));
  });

  it("begin with five short lines, then have a long one every now and then, so that the length can't be guessed", async () => {
    const { store } = await newSet();
    const first = calcOf(store);
    const second = await wp.generateSet(store, "calculation");
    for (const { puzzles } of [first, second]) {
      const long = puzzles.flatMap((p, i) => (p.solution.length >= 7 ? [i] : []));
      expect(long).toHaveLength(13);
      expect(long[0]).toBeGreaterThanOrEqual(5);
      expect(Math.max(...long.map((at, k) => at - (long[k - 1] ?? 4))), "no long wait for the next one").toBeLessThanOrEqual(8);
    }
    const places = ({ puzzles }: wp.WoodpeckerSet) => puzzles.map((p) => (p.solution.length >= 7 ? "L" : "-")).join("");
    expect(places(first), "no pattern to learn").not.toBe(places(second));
    expect(new Set([...first.puzzles, ...second.puzzles].map((p) => p.id)).size).toBe(100);
  });

  it("built much harder before can be swapped for easier ones, and what was tried stays", async () => {
    const store = await oldSet(4);
    const before = calcOf(store);
    expect(before).toMatchObject({ ratingFloor: 2100, ratingCeiling: 2400 });
    expect(wp.gentlerOffer(before)).toEqual({ level: 1700, floor: 1850, ceiling: 2150, untried: 46 });
    expect(wp.levelOffer(before), "that one is about sets that are too easy").toBeNull();
    const done = structuredClone(before.puzzles.slice(0, 4));
    expect(await wp.matchLevel(store, before.id)).toBe(46);
    const after = calcOf(wp.loadStore());
    expect(after.puzzles.slice(0, 4)).toEqual(done);
    expect(after.puzzles.slice(4).every((p) => p.rating >= 1850 && p.rating <= 2150)).toBe(true);
    expect(after).toMatchObject({ targetRating: 1700, ratingFloor: 1850, ratingCeiling: 2150 });
    expect(wp.gentlerOffer(after), "asked once").toBeNull();
    expect(await wp.matchLevel(store, after.id)).toBe(0);
  });

  it("stay as they are when the player says no", async () => {
    const store = await oldSet();
    const before = structuredClone(calcOf(store).puzzles);
    wp.keepDifficulty(store, calcOf(store).id);
    expect(wp.gentlerOffer(calcOf(wp.loadStore()))).toBeNull();
    expect(calcOf(wp.loadStore()).puzzles).toEqual(before);
  });

  it("built the new way are never offered easier ones, however the level goes", async () => {
    const { store } = await newSet();
    const sets = [calcOf(store)];
    for (let n = 2; n <= 4; n++) sets.push(await wp.generateSet(store, "calculation"));
    expect(sets.map((s) => s.ratingFloor), "each a step up from the last").toEqual([1850, 1950, 2050, 2150]);
    expect(sets.map(wp.gentlerOffer)).toEqual([null, null, null, null]);
    storage.setItem("ctt_tactics_rating", JSON.stringify({ tacticsRating: 1400, tacticsRatingHistory: [], totalPuzzlesRated: 90 }));
    storage.setItem("ctt_platform_ratings_v2", JSON.stringify({ rapid: 1300, blitz: 1300, bullet: 1300, main: "rapid" }));
    expect(wp.playerLevel()).toBeLessThan(1700);
    expect(sets.map(wp.gentlerOffer)).toEqual([null, null, null, null]);
  });

  it("are left alone when a good part is done, or when they are close to the level", async () => {
    expect(wp.gentlerOffer(calcOf(await oldSet(10)))).not.toBeNull();
    storage.removeItem("ctt_woodpecker");
    expect(wp.gentlerOffer(calcOf(await oldSet(11)))).toBeNull();
    storage.removeItem("ctt_woodpecker");
    const { store, set } = await newSet();
    expect([wp.gentlerOffer(calcOf(store)), wp.gentlerOffer(set)]).toEqual([null, null]);
    storage.removeItem("ctt_woodpecker");
    const grown = await oldSet();
    storage.setItem("ctt_tactics_rating", JSON.stringify({ tacticsRating: 1850, tacticsRatingHistory: [], totalPuzzlesRated: 90 }));
    expect(wp.gentlerOffer(calcOf(grown)), "the player got better in the meantime").toBeNull();
  });
});

describe("difficulty limits", () => {
  it("never move a set the opposite way", async () => {
    const { store } = await newSet();
    const calc = store.sets.find((s) => s.kind === "calculation")!;
    calc.ratingFloor = 2500;
    calc.ratingCeiling = 2800;
    wp.saveStore(store);
    expect(await wp.shiftDifficulty(store, calc.id, 100)).toBe(0);
    expect(store.sets.find((s) => s.id === calc.id)!.ratingFloor).toBe(2500);
  });
});

describe("months of random training", () => {
  it.each([1, 2, 3])("never gets stuck or loses anything (player %i)", async (seed) => {
    let x = seed * 7919;
    const rand = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
    let { store } = await newSet();
    let attempts = 0;
    for (let day = 0; day < 120; day++) {
      passDays(1);
      store = wp.loadStore();
      const set = wp.defaultSet(store, "speed")!;
      for (let n = 0; n < 60; n++) {
        const next = wp.nextUp(store, set);
        if (!next) {
          // Nothing to serve means everything is mastered or has a date.
          for (const p of set.puzzles.slice(0, wp.unlockedBlocks(set) * 50)) {
            expect(p.dueAt != null || wp.isLearned(p)).toBe(true);
          }
          // A finished set makes room for the next. Otherwise it is waiting for a date.
          if (set.completedAt) await wp.generateSet(store, "speed");
          else expect(set.puzzles.some((p) => wp.inMissed(p, "under10s"))).toBe(true);
          break;
        }
        if (next.mode === "practice") expect(wp.dueReviews(store, "speed")).toHaveLength(0);
        const roll = rand();
        if (roll > 0.97) { wp.skipPuzzle(store, next.setId, next.index); continue; }
        attempts++;
        wp.recordAttempt(store, {
          setId: next.setId, index: next.index, isRetry: false, usedHint: roll > 0.93 && roll <= 0.97,
          correct: roll < 0.85, solveTimeMs: roll < 0.7 ? FAST : SLOW,
        });
      }
    }
    const saved = wp.loadStore();
    const all = saved.sets.flatMap((s) => s.puzzles);
    expect(new Set(all.map((p) => p.id)).size).toBe(all.length);
    expect(all.reduce((n, p) => n + p.attempts, 0)).toBe(attempts);
    for (const s of saved.sets) {
      for (const p of s.puzzles) {
        if (wp.isMastered(p, wp.setRule(s))) expect(p.dueAt != null || wp.isLearned(p)).toBe(true);
      }
    }
    expect(wp.learnedCount(saved)).toBeGreaterThan(50);
    for (const s of saved.sets) {
      const { mastered, fresh, total } = wp.summarize(s);
      expect(mastered + fresh + s.puzzles.filter((p) => wp.inMissed(p, wp.setRule(s))).length).toBe(total);
    }
    for (const s of saved.sets) for (const p of s.puzzles) if (wp.inMissed(p, wp.setRule(s))) expect(p.dueAt).toBeGreaterThan(0);
    expect(wp.gotBackCount(saved, "speed")).toBeGreaterThan(50);
  }, 30_000);
});

describe("saved data", () => {
  it("carries progress over from before blocks and reviews existed", async () => {
    const { store } = await newSet();
    const speed = store.sets[0];
    speed.puzzles.forEach((p, i) => {
      if (i < 60) Object.assign(p, { attempts: 1, solves: 1, bestTimeMs: FAST, lastAttemptAt: i });
    });
    const old = JSON.parse(JSON.stringify(store));
    for (const s of old.sets) delete s.unlockedBlocks;
    storage.setItem("ctt_woodpecker", JSON.stringify(old));

    const loaded = wp.loadStore();
    expect(wp.summarize(loaded.sets[0]).mastered).toBe(60);
    expect(wp.unlockedBlocks(loaded.sets[0])).toBe(2);
    expect(wp.reviewForecast(loaded, 4)).toEqual([20, 20, 20, 0]);
  });

  it("opens every block of a set finished before blocks existed, and returns later misses", async () => {
    const { store, masterBlock } = await newSet();
    [0, 1, 2, 3].forEach(masterBlock);
    const old = JSON.parse(JSON.stringify(store));
    for (const s of old.sets) {
      delete s.unlockedBlocks;
      for (const p of s.puzzles) { delete p.dueAt; delete p.reviewStage; }
    }
    old.sets[0].puzzles[3].bestTimeMs = null; // practised and missed after finishing
    storage.setItem("ctt_woodpecker", JSON.stringify(old));
    const loaded = wp.loadStore();
    expect(wp.unlockedBlocks(loaded.sets[0])).toBe(4);
    expect(wp.dueReviews(loaded, "speed").some((r) => r.index === 3)).toBe(true);
  });

  it("puts a miss saved by an older version on the list, even if it still carries a review date", async () => {
    const { store, set, attempt } = await newSet();
    attempt(0);
    set.puzzles[0].bestTimeMs = null; // what an older version writes on a miss
    wp.saveStore(store);
    const again = wp.loadStore();
    expect(wp.missedPuzzles(again, "speed").map((m) => [m.index, wp.daysUntil(m.dueAt)])).toEqual([[0, 3]]);
    expect(wp.nextUp(again, again.sets.find((s) => s.id === set.id)!)!.index).toBe(1);
  });

  it("keeps unsaved progress when building a set or changing difficulty with storage full", async () => {
    const { store, set, attempt, masterBlock } = await newSet();
    [0, 1, 2].forEach(masterBlock);
    storage.full = true;
    masterBlock(3);
    await wp.generateSet(store, "speed");
    expect(store.sets.find((s) => s.id === set.id)!.completedAt).not.toBeNull();
    storage.full = false;
    expect(attempt(0).saved).toBe(true);
  });

  it("says so when the browser cannot save", async () => {
    const { attempt } = await newSet();
    expect(attempt(0).saved).toBe(true);
    storage.full = true;
    expect(attempt(1).saved).toBe(false);
  });

  it("does not build the same set twice from two tabs", async () => {
    const a = wp.loadStore();
    const b = wp.loadStore();
    await Promise.all([wp.ensureActiveSets(a), wp.ensureActiveSets(b)]);
    expect(wp.setsOfKind(wp.loadStore(), "speed")).toHaveLength(1);
    expect(wp.defaultSet(b, "speed")!.id).toBe(wp.defaultSet(a, "speed")!.id);
  });
});
