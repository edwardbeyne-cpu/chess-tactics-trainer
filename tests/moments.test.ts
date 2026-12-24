import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { findMoments, type Analyse } from "@/lib/moment-scan";
import { buildMoment, inWords, readGame, swings, winChance, withoutRepeats, type GameRecord, type Moment } from "@/lib/moments";
import real from "./fixtures/moments.json";

// Positions from real games with what Stockfish said about them.
interface SavedLine { cp?: number; mate?: number; pv: string }
interface Case {
  color: "w" | "b"; ply: number; prev: { fen: string; uci: string }; fen: string; played: string; clock: number | null;
  lines: SavedLine[]; replies: SavedLine[];
}
const cases = real.cases as unknown as Record<string, Case>;
const line = (l: SavedLine, i: number) => ({ score: l.cp ?? null, mate: l.mate ?? null, pv: l.pv.split(" "), depth: 18, multipv: i + 1 });

function momentOf(name: string, change: Partial<Case> = {}): Moment | null {
  const c = { ...cases[name], ...change };
  const move = (fen: string, uci: string, clock: number | null = null) => ({ fen, uci, clock, choice: true });
  const played = new Chess(c.fen);
  played.move(c.played);
  const moves: GameRecord["moves"] = [];
  moves[c.ply - 1] = move(c.prev.fen, c.prev.uci);
  moves[c.ply] = move(c.fen, c.played, c.clock);
  return buildMoment({ color: c.color, moves, end: played.fen() }, c.ply, c.lines.map(line), c.replies.map(line));
}

describe("win chance", () => {
  it("is what Lichess shows", () => {
    expect(winChance({ score: 0, mate: null })).toBe(50);
    expect(winChance({ score: 100, mate: null })).toBeCloseTo(59.1, 1);
    expect(winChance({ score: -300, mate: null })).toBeCloseTo(24.9, 1);
    expect(winChance({ score: null, mate: 3 })).toBe(100);
    expect(winChance({ score: null, mate: -1 })).toBe(0);
  });
});

describe("which moves count", () => {
  const LATER = 30;
  it("a drop of 15, unless nothing changed", () => {
    expect(swings(LATER, 70, 55)).toBe(true);
    expect(swings(LATER, 70, 56)).toBe(false);
    expect(swings(LATER, 100, 86)).toBe(false); // still winning
    expect(swings(LATER, 100, 85)).toBe(true);
    expect(swings(LATER, 9, 0)).toBe(false); // lost already
  });

  it("a drop of 25 in the first six moves", () => {
    expect(swings(11, 60, 40)).toBe(false);
    expect(swings(11, 60, 35)).toBe(true);
    expect(swings(12, 60, 40)).toBe(true);
  });

  it("not when the careful search takes the drop back", () => {
    expect(momentOf("hung bishop", { replies: [{ cp: -350, pv: "c3d4" }] })).toBeNull();
  });
});

describe("the kind of mistake", () => {
  it.each([
    ["hung bishop", "material", undefined],
    ["hung knight", "material", undefined],
    ["bishop for a pawn", "material", undefined],
    ["back-rank mate", "theirs", "Back Rank Mates"],
    ["mate in one", "theirs", "Checkmates"],
    ["check first, then the fork", "theirs", "Fork"],
    ["discovered attack on the queen", "theirs", "Discovered Attacks"],
    ["passed pawn", "theirs", "Promotion"],
    ["walked into a fork, had a chance too", "theirs", "Fork"],
    ["free knight", "yours", "Winning Captures"],
    ["missed fork", "yours", "Fork"],
    ["missed skewer", "yours", "Skewer"],
    ["missed mate in one", "yours", "Checkmates"],
    ["missed mate, but not on the back rank", "yours", "Checkmates"],
    ["fork that wins a pawn", "yours", undefined],
    ["knight takes, not queen takes", "yours", undefined],
    ["king walk", "slip", undefined],
  ])("%s", (name, kind, motif) => {
    const m = momentOf(name)!;
    expect([m.kind, m.motif]).toEqual([kind, motif]);
  });

  it("doesn't call taking back a missed chance", () => {
    // White has just taken a knight on c6. Not taking back leaves Black a piece down.
    const fen = "r1bqkbnr/pp1p1ppp/2B1p3/8/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 5";
    const prev = { fen: "r1bqkbnr/pp1p1ppp/2n1p3/1B6/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 5", uci: "b5c6" };
    const m = momentOf("hung bishop", {
      color: "b", ply: 13, prev, fen, played: "a7a6",
      lines: [{ cp: 0, pv: "d7c6 e1g1" }, { cp: -10, pv: "b7c6 e1g1" }, { cp: -400, pv: "d8c7 c6a4" }],
      replies: [{ cp: 420, pv: "c6a4 b7b5 a4b3" }, { cp: 350, pv: "c6b7 c8b7" }],
    })!;
    expect(m.kind).toBe("material");
  });

  it("calls it lost material when the wrong piece took and was lost", () => {
    // The pawn wins the knight on d4 for nothing much. The queen that takes it is gone.
    const m = momentOf("hung bishop", {
      color: "b", ply: 61, prev: { fen: "3qk3/8/8/4p3/8/1N2B3/8/4K3 w - - 4 31", uci: "b3d4" },
      fen: "3qk3/8/8/4p3/3N4/4B3/8/4K3 b - - 5 31", played: "d8d4",
      lines: [{ cp: 100, pv: "e5d4 e3d4 d8d4" }, { cp: -350, pv: "d8a5 e1e2" }, { cp: -400, pv: "e5e4 e1e2" }],
      replies: [{ cp: 700, pv: "e3d4 e5d4 e1d2" }, { cp: 0, pv: "e1d1 d4e3" }],
    })!;
    expect(m.kind).toBe("material");
  });

  it("knows a win that ended in stalemate", () => {
    const m = momentOf("hung bishop", {
      color: "w", ply: 100, prev: { fen: "7k/8/5K2/6Q1/8/8/8/8 b - - 0 1", uci: "h8h7" },
      fen: "7k/8/5K2/6Q1/8/8/8/8 w - - 0 1", played: "g5g6",
      lines: [{ mate: 1, pv: "g5g7" }, { mate: 2, pv: "f6f7 h8h7 g5g7" }], replies: [],
    })!;
    expect(m).toMatchObject({ kind: "yours", motif: "Checkmates", before: 100, after: 50, reply: [] });
    expect(m.punish).toBeUndefined();
  });
});

describe("the moves that are right", () => {
  it("are all those within 5 points of the best, and never the mistake", () => {
    expect(momentOf("hung knight")!.good).toEqual(["g5h3", "g5f3", "e2b5", "f2f4"]);
    expect(momentOf("missed fork")!.good).toEqual(["f5g3"]);
    for (const name of Object.keys(cases)) {
      const m = momentOf(name)!;
      expect(m.good).not.toContain(m.played);
      expect(m.good[0]).toBe(m.best[0]);
      for (const uci of [...m.good, m.played]) expect(() => new Chess(m.fen).move(uci)).not.toThrow();
    }
  });

  it("leave out the mistake even when the first search took it for the best move", () => {
    const c = cases["hung knight"];
    const m = momentOf("hung knight", { lines: [{ cp: 900, pv: c.played }, ...c.lines.slice(0, 4)] })!;
    expect(m.good).toEqual(["g5h3", "g5f3", "e2b5", "f2f4"]);
    expect([m.before, m.after]).toEqual([81, 41]);
    expect(momentOf("hung knight", { lines: [{ cp: 900, pv: c.played }] })).toBeNull();
  });

  it("include the opponent's reply only when one stands out", () => {
    expect(momentOf("hung knight")!.punish).toEqual(["g8e6"]);
    expect(momentOf("check first, then the fork")!.punish).toBeUndefined(); // another move wins as well
    expect(momentOf("free knight")!.punish).toBeUndefined(); // nothing to punish, a chance was missed
  });

  it("time trouble is only a label", () => {
    expect(momentOf("short of time")!.clock).toBe(8);
    expect(momentOf("hung knight")).not.toHaveProperty("clock");
  });
});

describe("a whole game", () => {
  const { pgn, answers } = real.game as unknown as { pgn: string; answers: Record<string, { quick?: SavedLine; lines?: SavedLine[]; replies?: SavedLine[] }> };
  const game = readGame({ pgn: `[Event "Live Chess"]\n[Result "0-1"]\n\n${pgn}`, playerColor: "white" });
  const fens = [...game.moves.map((m) => m.fen), game.end];
  const asked: Array<{ depth: number; lines: number; toMove: string }> = [];
  const engine: Analyse = async (fen, depth, _ms, lines) => {
    const a = answers[fens.indexOf(fen)];
    asked.push({ depth, lines, toMove: fen.split(" ")[1] });
    return (lines === 1 ? [a.quick!] : lines === 3 ? a.replies! : a.lines!).map(line);
  };

  it("is read with its clocks, and only up to the first broken move", () => {
    expect(game.moves).toHaveLength(36);
    expect(game.moves[0]).toMatchObject({ clock: null, choice: true });
    expect(game.moves[2].clock).toBeGreaterThan(200);
    expect(readGame({ pgn: "1. e4 e5 2. Qh5 $1 (2. Nf3) Zz9 3. Bc4 *", playerColor: "white" }).moves).toHaveLength(3);
    expect(readGame({ pgn: "1. e4 {[%clk 0:00:09.9]} 1... e5 {[%clk 1:00:00]} 2. Nf3", playerColor: "white" }).moves[2].clock).toBe(9.9);
  });

  it("gives its moments in order, one for a mistake that repeats", async () => {
    const steps: number[] = [];
    const found = await findMoments(game, [engine, engine], (n) => steps.push(n));
    expect(found.map((m) => [m.ply, m.kind, m.motif])).toEqual([
      [20, "slip", undefined], [22, "theirs", "Checkmates"], [24, "material", undefined], [26, "material", undefined], [32, "theirs", "Fork"],
    ]);
    expect(steps.at(-1)).toBe(1);
    const slow = asked.filter((a) => a.lines === 5);
    expect(slow.length).toBeLessThan(8); // the slow search is for a few moves only
    expect(slow.every((a) => a.depth === 18 && a.toMove === "w")).toBe(true); // and only for the player's own
  });

  it("fails when the engine gives nothing, instead of finding nothing", async () => {
    await expect(findMoments(game, [async () => []])).rejects.toThrow();
  });
});

describe("a mistake repeated move after move", () => {
  it("counts once, at its most costly", () => {
    const three = ["same threat, four moves earlier", "same threat, two moves earlier", "discovered attack on the queen"].map((n) => momentOf(n)!);
    expect(three.map((m) => m.ply)).toEqual([37, 39, 41]);
    expect(withoutRepeats(three).map((m) => m.ply)).toEqual([41]);
    expect(withoutRepeats([three[0], three[2]])).toHaveLength(2); // not in a row
  });
});

it("writes moves as players do", () => {
  const fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
  expect(inWords(fen, ["f1b5", "a7a6", "b5a4"])).toBe("3. Bb5 a6 4. Ba4");
  expect(inWords("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", ["e7e5", "g1f3", "zzzz"])).toBe("1...e5 2. Nf3");
});
