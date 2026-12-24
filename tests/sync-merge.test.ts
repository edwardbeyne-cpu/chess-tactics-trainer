import { describe, expect, it } from "vitest";
import type { DrillEntry } from "@/lib/drill-log";
import type { Attempt } from "@/lib/moment-log";
import { emptyDoc, mergeDocs, putBack, wasTried } from "@/lib/sync/merge";
import { fromParts, toParts, UnreadableData } from "@/lib/sync/parts";
import type { SyncDoc } from "@/lib/sync/schema";
import type { WoodpeckerPuzzle, WoodpeckerSet } from "@/lib/woodpecker";

const NOW = Date.UTC(2026, 11, 24);
const FEN = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1";

/** Small numbers on purpose: ties are where merging goes wrong. */
function random(seed: number) {
  let x = seed * 7919 + 1;
  const next = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, chance: (p: number) => next() < p, pick: <T>(list: T[]): T => list[int(list.length)] };
}
type Random = ReturnType<typeof random>;

const puzzle = (n: number): WoodpeckerPuzzle => ({
  id: `p${n}`, fen: FEN, solution: ["a1a8"], rating: 1500 + (n % 7) * 10, theme: "fork", source: n % 5 ? "lichess" : "own-game",
  attempts: 0, solves: 0, bestTimeMs: null, lastAttemptAt: 0,
});

function attempt(p: WoodpeckerPuzzle, r: Random): WoodpeckerPuzzle {
  const good = r.chance(0.6);
  const lastAttemptAt = 1 + r.int(9);
  return {
    ...p, attempts: p.attempts + r.int(2) + (p.attempts ? 0 : 1), solves: p.solves + (good ? 1 : 0),
    bestTimeMs: good ? r.pick([4000, 20000]) : null, lastAttemptAt, firstTry: r.chance(0.5), firstTryAt: 1 + r.int(3),
    ...(!p.masteredAt && lastAttemptAt > 1 && r.chance(0.6) && { masteredAt: 1 + r.int(lastAttemptAt - 1) }),
    ...(r.chance(0.6) && { reviewStage: r.int(4), dueAt: r.int(5) }), ...(r.chance(0.2) && { editedAt: r.int(4) }),
  };
}

const SIZE = 12;
const DECK = 32;

function randomSet(id: string, r: Random): WoodpeckerSet {
  const deck = Array.from({ length: DECK }, (_, i) => i).sort(() => r.next() - 0.5).slice(0, SIZE);
  return {
    id, kind: "speed", setNumber: 1 + r.int(2), targetRating: 1500, ratingFloor: 1500 + r.int(2) * 100, ratingCeiling: 1700,
    puzzles: deck.map((n) => (r.chance(0.4) ? attempt(puzzle(n), r) : puzzle(n))),
    cursor: r.int(SIZE), createdAt: 1 + r.int(2), completedAt: r.chance(0.3) ? 1 + r.int(9) : null, unlockedBlocks: 1 + r.int(4),
    ...(r.chance(0.5) && { masteryRule: r.pick(["under10s", "anySolve"] as const) }), ...(r.chance(0.3) && { ruleAt: 1 + r.int(4) }),
    ...(r.chance(0.5) && { tunedAt: 1 + r.int(3) }), ...(r.chance(0.5) && { layoutAt: 1 + r.int(4) }),
  };
}

function randomDoc(r: Random): SyncDoc {
  const some = <T>(p: number, v: () => T) => (r.chance(p) ? v() : null);
  const counts = () => Object.fromEntries(["2026-12-23", "2026-12-24"].filter(() => r.chance(0.7)).map((d) => [d, r.int(20)]));
  const deletedSets: Record<string, number> = r.chance(0.2) ? { own_1_c: 1 + r.int(5) } : {};
  return {
    epoch: r.chance(0.9) ? { at: 1, id: "e1" } : { at: 1 + r.int(2), id: r.pick(["e1", "e2"]) },
    sets: ["speed_1_a", "speed_2_b", "own_1_c"].filter((id) => !deletedSets[id] && r.chance(0.8)).map((id) => randomSet(id, r))
      .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)),
    deletedSets,
    solved: Object.fromEntries(["d_laptop00", "d_phone000"].filter(() => r.chance(0.7)).map((d) => [d, counts()])),
    level: some(0.8, () => ({
      tacticsRating: 1500 + r.int(4), tacticsRatingStart: 1500, totalPuzzlesRated: r.int(3), lastMilestoneAt: 1500,
      ...(r.chance(0.7) && { updatedAt: r.int(4) }),
      tacticsRatingHistory: ["2026-12-22", "2026-12-23"].filter(() => r.chance(0.7)).map((date) => ({ date, rating: 1500 + r.int(5), ...(r.chance(0.5) && { at: r.int(4) }) })),
    })),
    settings: r.chance(0.7) ? { ctt_board_theme: { at: r.int(3), value: r.pick(["blue", "green"]) } } : {},
    analysis: some(0.5, () => ({
      version: 2, platform: "chesscom" as const, username: "tester", analyzedAt: new Date(1e12 + r.int(3) * 1000).toISOString(),
      gameCount: r.int(3), missedTactics: [], strengths: [], weaknesses: [], recommendation: "",
    })),
    drills: Array.from({ length: 6 }, (_, i): DrillEntry => [
      1e12 + r.int(4) * 20 * 86_400_000 + i, r.pick(["fork", "pin"]), `p${r.int(3)}`, 1300, r.chance(0.5) ? 1 : 0, 5000, ...(i ? [] : [1357]) as [number?],
    ]).filter(() => r.chance(0.6)).sort((x, y) => x[0] - y[0]),
    moments: Array.from({ length: 6 }, (_, i): Attempt => [
      1e12 + r.int(4) * 20 * 86_400_000 + i, `live/${r.int(3)}:${r.int(40)}`, r.chance(0.5) ? 1 : 0, 5000,
    ]).filter(() => r.chance(0.6)).sort((x, y) => x[0] - y[0]),
  };
}

/** Something the player does on a device that has already synced. */
function trainOn(doc: SyncDoc, r: Random): SyncDoc {
  const next = structuredClone(doc);
  for (const set of next.sets) {
    for (let n = r.int(4); n > 0; n--) {
      const i = r.int(set.puzzles.length);
      set.puzzles[i] = { ...attempt(set.puzzles[i], r), lastAttemptAt: 10 + r.int(5) };
    }
    if (r.chance(0.3)) {
      // Swap untried puzzles, the way shiftDifficulty does.
      const have = new Set(set.puzzles.map((p) => p.id));
      set.puzzles = set.puzzles.map((p) => {
        if (wasTried(p) || r.chance(0.5)) return p;
        const fresh = puzzle(100 + r.int(DECK));
        if (have.has(fresh.id)) return p;
        have.add(fresh.id);
        return fresh;
      });
      set.layoutAt = 5 + r.int(3);
      if (r.chance(0.5)) set.tunedAt = set.layoutAt;
      delete set.covered;
    }
  }
  return next;
}

/** Docs as they really occur: fresh ones, merged ones, and merged ones trained on since. */
function anyDoc(r: Random): SyncDoc {
  let doc = randomDoc(r);
  for (let n = r.int(3); n > 0; n--) {
    doc = mergeDocs(doc, randomDoc(r));
    if (r.chance(0.6)) doc = trainOn(doc, r);
  }
  return doc;
}

const plain = (doc: SyncDoc) => Object.fromEntries(toParts(doc));
const RUNS = Array.from({ length: 1500 }, (_, i) => i + 1);

describe("combining devices", () => {
  it("gives the same result in any order and any grouping, and twice changes nothing", () => {
    for (const seed of RUNS) {
      const r = random(seed);
      const [a, b, c] = [anyDoc(r), anyDoc(r), anyDoc(r)];
      const ab = mergeDocs(a, b);
      expect(plain(mergeDocs(b, a)), `order, seed ${seed}`).toEqual(plain(ab));
      expect(plain(mergeDocs(ab, c)), `grouping, seed ${seed}`).toEqual(plain(mergeDocs(a, mergeDocs(b, c))));
      expect(plain(mergeDocs(a, a)), `itself, seed ${seed}`).toEqual(plain(a));
      expect(plain(mergeDocs(ab, b)), `again, seed ${seed}`).toEqual(plain(ab));
      expect(plain(mergeDocs(a, emptyDoc()))).toEqual(plain(a));
    }
  });

  it("never loses a latest attempt, closes a block, or repeats a puzzle, and keeps the size of the set", () => {
    let grown = 0;
    for (const seed of RUNS) {
      const r = random(seed);
      const a = anyDoc(r);
      const b = { ...anyDoc(r), epoch: a.epoch };
      const merged = mergeDocs(a, b);
      for (const id of new Set([...a.sets, ...b.sets].map((s) => s.id))) {
        const out = merged.sets.find((s) => s.id === id);
        if (merged.deletedSets[id]) { expect(out).toBeUndefined(); continue; }
        const from = [a, b].flatMap((d) => d.sets.filter((s) => s.id === id));
        const ids = out!.puzzles.map((p) => p.id);
        expect(new Set(ids).size, `repeats, seed ${seed}`).toBe(ids.length);
        expect(out!.unlockedBlocks).toBe(Math.max(...from.map((s) => s.unlockedBlocks!)));

        const newest = new Map<string, number>();
        for (const p of from.flatMap((s) => s.puzzles).filter(wasTried)) newest.set(p.id, Math.max(newest.get(p.id) ?? 0, p.lastAttemptAt));
        for (const [puzzleId, at] of newest) {
          const kept = out!.puzzles.find((p) => p.id === puzzleId);
          expect(kept?.lastAttemptAt, `attempt lost, seed ${seed}`).toBe(at);
          // The whole record comes from one device, never a mixture. Only the
          // date of first mastering is the earliest that any of them knows.
          const sources = from.flatMap((s) => s.puzzles).filter((p) => p.id === puzzleId);
          expect(sources.map((p) => ({ ...p, masteredAt: undefined }))).toContainEqual({ ...kept, masteredAt: undefined });
          const dates = sources.flatMap((p) => p.masteredAt ?? []);
          expect(kept?.masteredAt, `first mastered, seed ${seed}`).toBe(dates.length ? Math.min(...dates) : undefined);
        }
        // More tried puzzles than places is the one case where a set may grow.
        expect(ids.length, `size, seed ${seed}`).toBe(Math.max(SIZE, newest.size));
        if (ids.length > SIZE) grown++;
      }
    }
    expect(grown).toBeGreaterThan(0); // the rare case was really tried
  });

  it("does not bring back a deleted set, however it is combined", () => {
    const r = random(5);
    const withSet = { ...randomDoc(r), epoch: { at: 1, id: "e1" }, deletedSets: {}, sets: [randomSet("own_1_c", r)] };
    const without: SyncDoc = { ...withSet, sets: [], deletedSets: { own_1_c: 3 } };
    for (const doc of [mergeDocs(withSet, without), mergeDocs(without, withSet), mergeDocs(mergeDocs(without, withSet), withSet)]) {
      expect(doc.sets).toEqual([]);
      expect(doc.deletedSets).toEqual({ own_1_c: 3 });
    }
  });

  it("adds up a day trained on two devices, once", () => {
    const base = { ...emptyDoc(), epoch: { at: 1, id: "e1" } };
    const laptop: SyncDoc = { ...base, solved: { d_laptop00: { "2026-12-24": 12 } } };
    const phone: SyncDoc = { ...base, solved: { d_phone000: { "2026-12-24": 5 }, d_laptop00: { "2026-12-24": 9 } } };
    const both = mergeDocs(mergeDocs(laptop, phone), laptop);
    expect(both.solved).toEqual({ d_laptop00: { "2026-12-24": 12 }, d_phone000: { "2026-12-24": 5 } });
  });

  it("lets a chosen device's data replace the other's completely", () => {
    const r = random(9);
    const old: SyncDoc = { ...randomDoc(r), epoch: { at: 1, id: "e1" } };
    const chosen: SyncDoc = { ...randomDoc(r), epoch: { at: 2, id: "e2" } };
    const { drills, moments, ...rest } = mergeDocs(old, chosen);
    expect({ ...rest, drills: chosen.drills, moments: chosen.moments }).toEqual(chosen);
    expect(mergeDocs(chosen, old)).toEqual({ ...rest, drills, moments });
    for (const entry of [...old.drills, ...chosen.drills]) expect(drills, "drills add up in any case").toContainEqual(entry);
    for (const entry of [...old.moments, ...chosen.moments]) expect(moments, "so do moments").toContainEqual(entry);
  });

  it("keeps the newest rating and the history of both", () => {
    const base = { ...emptyDoc(), epoch: { at: 1, id: "e1" } };
    const level = (tacticsRating: number, updatedAt: number, days: string[]) => ({
      tacticsRating, tacticsRatingStart: 1500, totalPuzzlesRated: 1, lastMilestoneAt: 1500, updatedAt,
      tacticsRatingHistory: days.map((date) => ({ date, rating: tacticsRating, at: updatedAt })),
    });
    const merged = mergeDocs(
      { ...base, level: level(1600, 50, ["2026-12-20", "2026-12-23"]) }, { ...base, level: level(1580, 60, ["2026-12-21", "2026-12-23"]) }
    ).level!;
    expect(merged.tacticsRating).toBe(1580);
    expect(merged.tacticsRatingHistory.map((h) => [h.date, h.rating])).toEqual([["2026-12-20", 1600], ["2026-12-21", 1580], ["2026-12-23", 1580]]);
  });
});

describe("a puzzle swapped out while it was being solved", () => {
  it("goes back into the set, without a repeat and at the same size", () => {
    for (const seed of RUNS.slice(0, 300)) {
      const r = random(seed);
      const set = randomSet("speed_1_a", r);
      const gone = puzzle(200);
      const tried = set.puzzles.filter(wasTried).length;
      putBack(set, gone);
      set.puzzles[set.puzzles.findIndex((p) => p.id === gone.id)] = attempt(gone, r);
      const doc = { ...emptyDoc(), sets: [set] };
      expect(set.puzzles).toHaveLength(Math.max(SIZE, tried + 1));
      expect(plain(mergeDocs(doc, doc))).toEqual(plain(doc));
    }
  });
});

describe("the parts that are sent", () => {
  it("come back as the same document", () => {
    for (const seed of RUNS.slice(0, 500)) {
      const doc = anyDoc(random(seed));
      const parts = toParts(doc);
      expect(plain(fromParts(parts, NOW)), `seed ${seed}`).toEqual(Object.fromEntries(parts));
      expect(fromParts(parts, NOW).sets).toEqual(JSON.parse(JSON.stringify(doc.sets)));
    }
  });

  it("are refused when anything is missing or odd", () => {
    const parts = toParts(anyDoc(random(3)));
    const broken = (change: (p: Map<string, string>) => void) => { const p = new Map(parts); change(p); return () => fromParts(p, NOW); };
    const layout = [...parts.keys()].find((k) => k.startsWith("layout:"))!;
    const progress = layout.replace("layout", "progress");
    expect(broken((p) => p.delete("meta"))).toThrow(UnreadableData);
    expect(broken((p) => p.delete(progress))).toThrow(UnreadableData);
    expect(broken((p) => p.set(layout, "{"))).toThrow(UnreadableData);
    expect(broken((p) => p.set(layout, p.get(layout)!.replace('"kind"', '"hello":1,"kind"')))).toThrow(UnreadableData);
    expect(broken((p) => p.set(progress, p.get(progress)!.replace(/\["p\d+"/, '["unknown"')))).toThrow(UnreadableData);
    expect(broken((p) => p.set("meta", p.get("meta")!.replace('"v":1', '"v":2')))).toThrow(UnreadableData);
  });
});
