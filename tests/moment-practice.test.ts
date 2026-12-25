import { beforeEach, describe, expect, it, vi } from "vitest";
import { installBrowser, type FakeStorage } from "./browser-stub";
import { buildFullBackup, parseBackup, restoreBackup } from "@/lib/backup";
import {
  afterAttempt, countKinds, daysUntil, itemsOf, newSession, nextInSession, pickSession, standings, stateOf, type Session,
} from "@/lib/moment-practice";
import { loadAttempts, recordAttempt } from "@/lib/moment-log";
import { describeGame, gameId, gameUrl, loadGames, momentId, MOMENTS_VERSION, saveGame, type CheckedGame } from "@/lib/moment-store";
import type { Kind, Moment } from "@/lib/moments";

const DAY = 86_400_000;
const MORNING = new Date(2026, 11, 25, 9, 0).getTime();
const ME = "Tester";

let storage: FakeStorage;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(MORNING);
  storage = installBrowser();
});

const moment = (ply: number, kind: Kind = "material", before = 70, after = 30): Moment => ({
  ply, fen: "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3", played: "f3g1", kind, before, after,
  good: ["f1b5"], best: ["f1b5", "a7a6"], reply: ["g8f6"],
});
const game = (n: number, moments: Moment[], over: Partial<CheckedGame> = {}): CheckedGame => ({
  id: `live/${n}`, v: MOMENTS_VERSION, playedAt: MORNING - 1000 * DAY + n * 60_000, opponent: "someone", opponentRating: 1000,
  color: "w", result: "lost", timeClass: "blitz", moments, ...over,
});
/** Solves (or not) and lets a second pass. */
const attempt = (id: string, clean: boolean) => { recordAttempt(id, clean, 5000); vi.setSystemTime(Date.now() + 1000); };
const standing = (id: string) => standings(loadAttempts()).get(id);
const tomorrow = (days = 1) => { const d = new Date(); vi.setSystemTime(new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 9, 0)); };

describe("the schedule", () => {
  it("brings a solved moment back after 1, 3, 7 and 21 days, then it is mastered", () => {
    for (const days of [1, 3, 7, 21]) {
      attempt("g:1", true);
      expect(stateOf(standing("g:1"))).toBe("waiting");
      expect(daysUntil(standing("g:1")!.dueAt!)).toBe(days);
      vi.setSystemTime(standing("g:1")!.dueAt! - 1);
      expect(stateOf(standing("g:1"))).toBe("waiting");
      vi.setSystemTime(standing("g:1")!.dueAt! + 9 * 3_600_000);
      expect(stateOf(standing("g:1"))).toBe("due");
    }
    attempt("g:1", true);
    expect(stateOf(standing("g:1"))).toBe("mastered");
    vi.setSystemTime(Date.now() + 400 * DAY);
    expect(stateOf(standing("g:1"))).toBe("mastered");
  });

  it("waits three days after a miss, however far it was, and goes on from there", () => {
    attempt("g:1", true); tomorrow(); attempt("g:1", true); tomorrow(3); attempt("g:1", true);
    expect(standing("g:1")).toMatchObject({ stage: 2, misses: 0, missed: false });
    tomorrow(7);
    attempt("g:1", false);
    expect(standing("g:1")).toMatchObject({ misses: 1, missed: true });
    expect([stateOf(standing("g:1")), daysUntil(standing("g:1")!.dueAt!)]).toEqual(["waiting", 3]);
    tomorrow(3);
    expect(stateOf(standing("g:1"))).toBe("due");
    attempt("g:1", true);
    expect(standing("g:1")).toMatchObject({ misses: 1, missed: false });
    expect(daysUntil(standing("g:1")!.dueAt!)).toBe(7);
  });

  it("takes a try before the wait is over as practice, right or wrong, and waits again", () => {
    attempt("g:1", false); attempt("g:1", true); // the way a session used to repeat a miss
    expect(standing("g:1")).toMatchObject({ misses: 1, missed: true });
    tomorrow(2);
    attempt("g:1", false); attempt("g:1", true);
    expect(standing("g:1")).toMatchObject({ misses: 1, missed: true });
    expect(daysUntil(standing("g:1")!.dueAt!)).toBe(3);
    tomorrow(3);
    attempt("g:1", false);
    expect(standing("g:1")).toMatchObject({ misses: 2, missed: true });
  });

  it("isn't moved by solving a moment again before it is due", () => {
    attempt("g:1", true);
    const before = standing("g:1")!.dueAt;
    attempt("g:1", true); attempt("g:1", true);
    expect(standing("g:1")).toMatchObject({ stage: 0, dueAt: before });
  });

  it("gives the same answer whatever order the attempts of two devices come in", () => {
    attempt("g:1", false); attempt("g:1", true); tomorrow(); attempt("g:1", true);
    const log = loadAttempts();
    expect(standings([...log].reverse())).toEqual(standings(log));
    expect(standings([...log, ...log]).get("g:1")).toEqual(standings(log).get("g:1")); // and when one came twice
  });
});

describe("a session", () => {
  const items = itemsOf([
    game(1, [moment(20, "slip", 95, 5), moment(24, "yours", 60, 40)]),
    game(2, Array.from({ length: 12 }, (_, i) => moment(30 + 2 * i, "theirs", 80, 60 - i))),
  ]);

  it("is about ten: what is due first, then the biggest new swings, slips last", () => {
    attempt("live/2:30", false);
    tomorrow(3);
    attempt("live/1:24", true);
    tomorrow();
    const ids = pickSession(items, loadAttempts());
    expect(ids).toHaveLength(10);
    expect(ids.slice(0, 3)).toEqual(["live/2:30", "live/1:24", "live/2:52"]);
    expect(ids).not.toContain("live/1:20");
    expect(pickSession(items, loadAttempts(), Date.now(), 99).at(-1)).toBe("live/1:20");
  });

  it("leaves out what is not due", () => {
    attempt("live/2:52", true);
    expect(pickSession(items, loadAttempts(), Date.now(), 99)).not.toContain("live/2:52");
  });

  const run = (ids: string[], solves: (id: string) => boolean): { served: string[]; end: Session } => {
    let s = newSession(ids);
    const served: string[] = [];
    for (let id = nextInSession(s); id !== null; id = nextInSession(s)) {
      served.push(id);
      if (served.length > 200) throw new Error("the session never ends");
      s = afterAttempt(s, id, solves(id));
    }
    return { served, end: s };
  };

  it("shows every moment once, also the missed ones", () => {
    const { served, end } = run(["a", "b", "c"], (id) => id !== "a");
    expect(served).toEqual(["a", "b", "c"]);
    expect(end).toEqual({ size: 3, queue: [], first: [{ id: "a", clean: false }, { id: "b", clean: true }, { id: "c", clean: true }] });
  });

  it("leaves out a missed one until its wait is over", () => {
    attempt("live/2:52", false);
    expect(pickSession(items, loadAttempts(), Date.now(), 99)).not.toContain("live/2:52");
    tomorrow(3);
    expect(pickSession(items, loadAttempts())[0]).toBe("live/2:52");
  });
});

it("counts the kinds by what they cost, slips last", () => {
  const kinds = countKinds(itemsOf([game(1, [moment(20, "material", 60, 40), moment(22, "material", 80, 40), moment(24, "theirs", 90, 0), moment(26, "slip", 100, 0), moment(28, "slip", 100, 0)])]));
  expect(kinds.map((k) => [k.kind, k.count, k.lost])).toEqual([["theirs", 1, 90], ["material", 2, 60], ["slip", 2, 200]]);
  expect(kinds[1]).toMatchObject({ before: 70, after: 40 });
});

describe("what is saved", () => {
  const PGN = `[Event "Live Chess"]\n[White "Tester"]\n[Black "Other"]\n[Result "0-1"]\n[UTCDate "2026.12.01"]\n[UTCTime "10:00:00"]\n[BlackElo "1042"]\n[EndDate "2026.12.01"]\n[EndTime "10:09:30"]\n\n1. e4 e5 0-1`;

  it("a game is known by its address, and described from its PGN", () => {
    const g = describeGame({ pgn: PGN, playerColor: "white", url: "https://www.chess.com/game/live/ab-12", timeClass: "blitz" });
    expect(g).toEqual({ id: "live/ab-12", playedAt: Date.UTC(2026, 11, 1, 10, 9, 30), opponent: "Other", opponentRating: 1042, color: "w", result: "lost", timeClass: "blitz" });
    expect(gameUrl(g)).toBe("https://www.chess.com/game/live/ab-12");
    expect(describeGame({ pgn: PGN.replace("0-1\"]", "1/2-1/2\"]"), playerColor: "black" }).result).toBe("drawn");
    expect(gameId({ pgn: PGN })).toBe("2026.12.01-10:00:00-Tester"); // no address given
  });

  it("games are kept newest first, and replaced when checked again", () => {
    saveGame(ME, game(1, [moment(20)]));
    saveGame(ME, game(3, []));
    saveGame(ME, game(2, [moment(22)]));
    expect(loadGames(ME).map((g) => g.id)).toEqual(["live/3", "live/2", "live/1"]);
    saveGame(ME, game(1, [moment(20), moment(40)], { v: 99 }));
    expect(loadGames(ME)).toHaveLength(3);
    expect(loadGames(ME).at(-1)).toMatchObject({ v: 99, moments: [{ ply: 20 }, { ply: 40 }] });
    expect(loadGames("someone-else")).toEqual([]);
  });

  it("attempts outlive a new check of the games, and find their moment again", () => {
    saveGame(ME, game(1, [moment(20), moment(40)]));
    attempt("live/1:40", true);
    storage.removeItem("ctt_moments");
    saveGame(ME, game(1, [moment(36), moment(40, "theirs")], { v: MOMENTS_VERSION + 1 }));
    const states = itemsOf(loadGames(ME)).map((i) => [i.id, stateOf(standing(i.id))]);
    expect(states).toEqual([["live/1:36", "new"], ["live/1:40", "waiting"]]);
  });

  it("old games make room, unless the player is working on them", () => {
    saveGame(ME, game(1, [moment(20)]));
    saveGame(ME, game(2, [moment(20)]));
    attempt(momentId({ id: "live/2" }, { ply: 20 }), false);
    for (let n = 3; n <= 303; n++) saveGame(ME, game(n, []));
    const ids = loadGames(ME).map((g) => g.id);
    expect(ids).toHaveLength(301);
    expect(ids).toContain("live/2");
    expect(ids).not.toContain("live/1");
  });

  it("a full browser is reported, and what was there stays", () => {
    saveGame(ME, game(1, [moment(20)]));
    attempt("live/1:20", true);
    storage.full = true;
    expect(saveGame(ME, game(2, []))).toBe(false);
    expect(recordAttempt("live/1:20", false, 1000)).toBe(false);
    storage.full = false;
    expect(loadGames(ME)).toHaveLength(1);
    expect(loadAttempts()).toHaveLength(1);
  });

  it("damaged data is left out, the rest still works", () => {
    for (const bad of ["", "{", "null", "[]", '{"version":1}', '{"version":2,"log":[],"games":[]}']) {
      storage.setItem("ctt_moments", bad);
      storage.setItem("ctt_moment_log", bad);
      expect(loadGames(ME)).toEqual([]);
      expect(loadAttempts()).toEqual([]);
    }
    const ok = game(1, [moment(20)]);
    const badFen = (fen: string) => ({ ...ok, moments: [{ ...moment(20), fen }] });
    const bad = [null, 5, {}, { ...ok, id: 3 }, { ...ok, result: "odd" }, { ...ok, color: "x" }, { ...ok, opponentRating: {} },
      badFen("nonsense w - - 0 1"), badFen("8/8/8/8/8/8/8/8 w - - 0 1"), badFen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR"),
      { ...ok, moments: [{ ...moment(20), good: [] }] }, { ...ok, moments: [{ ...moment(20), kind: "odd" }] }, { ...ok, moments: [{ ...moment(20), best: ["Nf3"] }] }];
    storage.setItem("ctt_moments", JSON.stringify({ version: 1, username: "tester", games: [...bad, ok] }));
    expect(loadGames(ME)).toEqual([ok]);
    storage.setItem("ctt_moment_log", JSON.stringify({ version: 1, log: [null, 1, ["x", "g:1", 1, 5], [5, "g:1", 1, 900], [6, "g:1", 7, 900]] }));
    expect(loadAttempts()).toEqual([[5, "g:1", 1, 900]]);
    expect(recordAttempt("g:2", true, 100)).toBe(true);
    expect(loadAttempts()).toHaveLength(2);
  });

  it("attempts keep their order when the clock is set back a little, and ignore one that was days ahead", () => {
    attempt("g:1", true);
    vi.setSystemTime(MORNING - 3_600_000);
    recordAttempt("g:1", false, 1000);
    expect(loadAttempts()[1][0]).toBe(loadAttempts()[0][0] + 1);
    vi.setSystemTime(MORNING + 400 * DAY);
    recordAttempt("g:2", true, 1000);
    vi.setSystemTime(MORNING);
    recordAttempt("g:3", true, 1000);
    expect(daysUntil(standing("g:3")!.dueAt!)).toBe(1);
  });

  it("is in a backup, and only the part that can be worked out again gives way", () => {
    saveGame(ME, game(1, [moment(20)]));
    attempt("live/1:20", true);
    const backup = parseBackup(buildFullBackup())!;
    const set = storage.setItem.bind(storage);
    storage.setItem = (k, v) => { if (k === "ctt_moments") throw new Error("QuotaExceededError"); set(k, v); };
    expect(restoreBackup(backup)).toBe(true);
    expect(loadGames(ME)).toEqual([]);
    expect(loadAttempts()).toHaveLength(1);
  });
});
