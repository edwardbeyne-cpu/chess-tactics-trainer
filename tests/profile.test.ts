import { beforeEach, describe, expect, it } from "vitest";
import { installBrowser, type FakeStorage } from "./browser-stub";
import { buildFullBackup, parseBackup, restoreBackup } from "@/lib/backup";
import { disconnectProfile, estimateLevel, normalizeUsername } from "@/lib/profile";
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
  it("sits below the best puzzle rating, else is estimated from games", () => {
    expect(estimateLevel({ tactics: { highest: { rating: 1817 } } })).toBe(1717);
    expect(estimateLevel({ chess_rapid: { last: { rating: 1200 } } })).toBe(1500);
    expect(estimateLevel(null)).toBe(1200);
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
