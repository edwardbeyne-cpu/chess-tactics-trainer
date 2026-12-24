import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installBrowser, type FakeStorage } from "./browser-stub";
import { buildFullBackup, parseBackup, restoreBackup } from "@/lib/backup";
import { connectProfile, disconnectProfile, estimateLevel, levelFromGames, normalizeUsername, refreshProfile } from "@/lib/profile";
import { summarizeMotifs } from "@/lib/game-analysis";

let storage: FakeStorage;
beforeEach(() => { storage = installBrowser(); });

describe("username", () => {
  it.each([
    ["  Eddy0302 ", "eddy0302"],
    ["@Eddy0302", "eddy0302"],
    ["https://www.chess.com/member/Eddy0302/", "eddy0302"],
  ])("reads %j as %s", (input, want) => expect(normalizeUsername(input)).toBe(want));

  it("forgets this app's data only", () => {
    storage.setItem("ctt_woodpecker", "x");
    storage.setItem("ctt_sync_link", "secret"); // or the next player would sync into the old one's progress
    storage.setItem("other_app", "keep");
    disconnectProfile();
    expect(storage.getItem("ctt_sync_link")).toBeNull();
    expect(storage.getItem("ctt_woodpecker")).toBeNull();
    expect(storage.getItem("other_app")).toBe("keep");
  });
});

describe("starting level", () => {
  const stats = (rapid?: number, blitz?: number, peak?: number) => ({
    ...(rapid && { chess_rapid: { last: { rating: rapid } } }), ...(blitz && { chess_blitz: { last: { rating: blitz } } }),
    ...(peak && { tactics: { highest: { rating: peak } } }),
  });
  const saved = () => JSON.parse(storage.getItem("ctt_tactics_rating")!);
  afterEach(() => { vi.unstubAllGlobals(); });
  const chessCom = (answer: object) => vi.stubGlobal("fetch", vi.fn(async (url: string) => (
    { ok: true, status: 200, json: async () => (url.endsWith("/stats") ? answer : url.includes("/games") ? { archives: [] } : { username: "me" }) }
  )));

  it("sits a little above the rapid rating, whatever the best puzzle rating ever was", () => {
    expect(estimateLevel(stats(1257, 1081, 1817))).toBe(1357);
    expect(estimateLevel(stats(undefined, 1081, 1817))).toBe(1281);
    expect(estimateLevel(stats(600, 1500)), "rapid barely played").toBe(1700);
    expect(estimateLevel(stats(undefined, undefined, 1817))).toBe(1417);
    expect(estimateLevel(null)).toBe(1200);
    expect(levelFromGames({ rapid: 1257, blitz: null })).toEqual({ level: 1357, from: "rapid", rating: 1257 });
    expect(levelFromGames(null)).toBeNull();
  });

  it("replaces a starting guess from an older version, but never a rating that was trained for", async () => {
    chessCom(stats(1257));
    storage.setItem("ctt_tactics_rating", JSON.stringify({ tacticsRating: 800, totalPuzzlesRated: 0 }));
    await connectProfile("me");
    expect(saved()).toMatchObject({ tacticsRating: 1357, tacticsRatingStart: 1357 });

    storage.setItem("ctt_tactics_rating", JSON.stringify({ tacticsRating: 990, totalPuzzlesRated: 12 }));
    refreshProfile();
    expect(saved()).toEqual({ tacticsRating: 990, totalPuzzlesRated: 12 });
  });

  it("is filled in for a player an older version knew by name only", async () => {
    chessCom(stats(1257));
    storage.setItem("ctt_custom_username", "me");
    refreshProfile();
    await vi.waitFor(() => expect(saved().tacticsRating).toBe(1357));
  });
});

describe("backup", () => {
  it("survives a round trip", () => {
    storage.setItem("ctt_a", "1");
    const backup = parseBackup(buildFullBackup())!;
    storage.setItem("ctt_a", "2");
    storage.setItem("ctt_later", "x");
    expect(restoreBackup(backup)).toBe(true);
    expect(storage.getItem("ctt_a")).toBe("1");
    expect(storage.getItem("ctt_later")).toBeNull();
  });

  it("can include progress the browser refused to save", () => {
    storage.setItem("ctt_woodpecker", "old");
    expect(parseBackup(buildFullBackup({ ctt_woodpecker: "new" }))!.keys.ctt_woodpecker).toBe("new");
  });

  it("leaves the private link out of the file, and unlinks the device when a backup is restored", () => {
    storage.setItem("ctt_a", "1");
    storage.setItem("ctt_sync_link", "secret");
    const text = buildFullBackup();
    expect(text).not.toContain("secret");
    expect(restoreBackup(parseBackup(text)!)).toBe(true);
    expect(storage.getItem("ctt_a")).toBe("1");
    expect(storage.getItem("ctt_sync_link")).toBeNull();
  });

  it("rejects other files", () => {
    expect(parseBackup("nope")).toBeNull();
    expect(parseBackup('{"format":"something-else","keys":{}}')).toBeNull();
  });

  it("leaves out results it can rebuild when the backup is too big", () => {
    const original = storage.setItem.bind(storage);
    storage.setItem = (k, v) => { if (k === "ctt_game_analysis") throw new Error("QuotaExceededError"); original(k, v); };
    const backup = parseBackup(JSON.stringify({ format: "ctt-full-backup", version: 1, exportedAt: "", keys: { ctt_game_analysis: "big", ctt_woodpecker: "mine" } }))!;
    expect(restoreBackup(backup)).toBe(true);
    expect(storage.getItem("ctt_woodpecker")).toBe("mine");
  });

  it("puts everything back if the backup does not fit", () => {
    storage.setItem("ctt_a", "mine");
    storage.setItem("ctt_sync_link", "still linked");
    const original = storage.setItem.bind(storage);
    storage.setItem = (k, v) => { if (k === "ctt_huge") throw new Error("QuotaExceededError"); original(k, v); };
    const tooBig = parseBackup(JSON.stringify({ format: "ctt-full-backup", version: 1, exportedAt: "", keys: { ctt_a: "theirs", ctt_huge: "x" } }))!;
    expect(restoreBackup(tooBig)).toBe(false);
    expect(storage.getItem("ctt_a")).toBe("mine");
    expect(storage.getItem("ctt_sync_link")).toBe("still linked");
  });
});

describe("game summary", () => {
  it("only calls something a strength when the games show it", () => {
    const s = summarizeMotifs([
      { pattern: "Fork", found: 1, missed: 6 },
      { pattern: "Skewer", found: 2, missed: 0 },
      { pattern: "Winning Captures", found: 9, missed: 1 },
    ]);
    expect(s.weaknesses.map((w) => w.pattern)).toEqual(["Fork"]);
    expect(s.strengths.map((w) => w.pattern)).toEqual(["Winning Captures"]);
    expect(summarizeMotifs([]).strengths).toEqual([]);
  });
});
