import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installBrowser } from "./browser-stub";
import { dayFromIso, summarizeMonth, updateRatingHistory } from "@/lib/rating-history";
import { masteredOverTime, valueAt } from "@/components/ImprovementCharts";
import type { WoodpeckerStore } from "@/lib/woodpecker";
import { getTacticsRatingData, updateTacticsRating } from "@/lib/storage";

const at = (iso: string) => new Date(`${iso}T12:00:00`).getTime() / 1000;
const game = (iso: string, rating: number, over = {}) => ({
  end_time: at(iso), time_class: "blitz", rated: true, rules: "chess",
  white: { username: "Tester", rating }, black: { username: "other", rating: 999 }, ...over,
});

beforeEach(() => {
  installBrowser();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 24, 12));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Chess.com rating history", () => {
  it("keeps the rating after the last rated standard game of each day", () => {
    const m = summarizeMonth([
      game("2026-12-02", 1010),
      { ...game("2026-12-01", 1005), end_time: at("2026-12-01") + 60 },
      game("2026-12-01", 1000),
      game("2026-12-03", 1500, { rated: false }),
      game("2026-12-03", 1500, { rules: "chess960" }),
      game("2026-12-03", 1300, { time_class: "daily" }),
    ], "tester");
    expect(m.blitz).toEqual([[dayFromIso("2026-12-01"), 1005], [dayFromIso("2026-12-02"), 1010]]);
    expect(m.rapid).toEqual([]);
  });

  it("downloads finished months once, and keeps what it has when Chess.com fails", async () => {
    const asked: string[] = [];
    let down = false;
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      if (down) throw new Error("offline");
      const base = "https://api.chess.com/pub/player/tester/games";
      const body = url.endsWith("archives")
        ? { archives: [`${base}/2026/06`, `${base}/2026/11`, `${base}/2026/12`] }
        : { games: [game(`${url.slice(-7).replace("/", "-")}-05`, url.endsWith("11") ? 1000 : 1040)] };
      return { ok: true, status: 200, json: async () => body };
    });
    const first = await updateRatingHistory("Tester", "2026-10", () => {});
    expect(first.complete).toBe(true);
    expect(first.points.blitz.map((p) => p[1])).toEqual([1000, 1040]);
    expect(asked.map((u) => u.slice(-7))).toEqual(["rchives", "2026/12", "2026/11"]);

    asked.length = 0;
    vi.setSystemTime(new Date(2026, 11, 24, 15)); // the running month is refreshed, November is not
    await updateRatingHistory("Tester", "2026-10", () => {});
    expect(asked.map((u) => u.slice(-7))).toEqual(["rchives", "2026/12"]);

    down = true;
    const offline = await updateRatingHistory("Tester", "", () => {});
    expect(offline.complete).toBe(false);
    expect(offline.points.blitz).toHaveLength(2);
  });
});

describe("puzzles mastered over time", () => {
  it("adds up first-time mastering by day", () => {
    const p = (iso: string | null) => ({ masteredAt: iso ? at(iso) * 1000 : undefined });
    const store = { sets: [{ puzzles: [p("2026-12-01"), p("2026-12-03"), p(null)] }, { puzzles: [p("2026-12-01")] }] } as unknown as WoodpeckerStore;
    const points = masteredOverTime(store);
    expect(points).toEqual([[dayFromIso("2026-12-01"), 2], [dayFromIso("2026-12-03"), 3]]);
    expect(valueAt(points, dayFromIso("2026-12-02"))).toBe(2);
    expect(valueAt(points, dayFromIso("2026-11-30"))).toBeNull();
  });
});

describe("puzzle rating history", () => {
  it("files an evening session under its local day and replaces an entry dated tomorrow", () => {
    vi.setSystemTime(new Date(2026, 11, 14, 20, 30));
    localStorage.setItem("ctt_tactics_rating", JSON.stringify({
      tacticsRating: 1500, tacticsRatingStart: 1500, totalPuzzlesRated: 5, lastMilestoneAt: 1500,
      tacticsRatingHistory: [{ date: "2026-12-10", rating: 1490 }, { date: "2026-12-15", rating: 1495 }],
    }));
    updateTacticsRating(1500, true);
    const { tacticsRating, tacticsRatingHistory } = getTacticsRatingData();
    expect(tacticsRatingHistory).toEqual([{ date: "2026-12-10", rating: 1490 }, { date: "2026-12-14", rating: tacticsRating, at: Date.now() }]);
  });
});
