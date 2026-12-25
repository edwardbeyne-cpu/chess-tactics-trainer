import { Chess } from "chess.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  aboutReply, cantPick, enterMove, enterTyped, findHint, hintFits, hintText, isOver, judgeLine, legalPart, loadDraft, nameAt, picksAnother, reached, remembering,
  saveDraft, weakerReply, worthShowing,
  type Look, type LookUp, type Verdict,
} from "@/lib/line";
import { MoveCheck } from "@/lib/moment-check";
import { StockfishClient, type AnalysisSnapshot } from "@/lib/stockfish-client";
import { settingIsValid } from "@/lib/sync/schema";
import { applyFirstMove } from "@/lib/woodpecker";
import real from "./fixtures/lines.json";
import { FakeStorage } from "./browser-stub";

// Puzzles from the collection with what Stockfish said about the positions that matter.
type Saved = Record<string, [number | null, number | null, string]>;
const puzzle = (id: keyof typeof real.puzzles) => {
  const { fen, solution, looks, longer: second = {} } = real.puzzles[id] as { fen: string; solution: string; looks: object; longer?: object };
  const asked: string[] = [];
  const look: LookUp = async (at, longer) => {
    asked.push(at + (longer ? " longer" : ""));
    const saved = (longer ? second : looks) as Saved;
    if (!saved[at]) throw new Error(`nothing saved about ${at}${longer ? ", longer" : ""}`);
    const [score, mate, pv] = saved[at];
    return { score, mate, pv: pv.split(" ") };
  };
  const moves = solution.split(" ");
  return { fen, moves, asked, look, judge: (line: string[], eyes: LookUp = look) => judgeLine(fen, moves, line, eyes) };
};
/** For lines that need no engine: asking it would be a mistake. */
const noNeed: LookUp = async (at) => { throw new Error(`asked about ${at}`); };
const noEngine: LookUp = async () => null;

async function collection(): Promise<Array<{ id: string; fen: string; solution: string[] }>> {
  const { cachedPuzzlesByTheme } = await import("@/data/lichess-puzzles");
  const all = Object.values(cachedPuzzlesByTheme as Record<string, Array<{ id: string; fen: string; moves: string[] }>>).flat();
  const long = [...new Map(all.filter((p) => p.moves.length >= 6).map((p) => [p.id, p])).values()];
  return long.filter((_, i) => i % 25 === 0).map((p) => ({ id: p.id, ...applyFirstMove(p.fen, p.moves)! }));
}

describe("entering a line", () => {
  it("takes every move of the real puzzles by its two squares, and typed", async () => {
    const seen = new Set<string>();
    const special = Object.entries(real.puzzles).map(([id, p]) => ({ id, fen: p.fen, solution: p.solution.split(" ") }));
    for (const { id, fen, solution } of [...special, ...await collection()]) {
      const line: string[] = [];
      for (const uci of solution) {
        const move = reached(fen, line).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
        for (const flag of move.flags) seen.add(flag + move.color);
        expect(enterMove(fen, line, uci.slice(0, 2), uci.slice(2, 4), uci[4]), `${id} ${uci}`).toEqual({ move: uci });
        expect(enterTyped(fen, line, move.san), `${id} ${move.san}`).toEqual({ move: uci });
        line.push(uci);
      }
    }
    expect([...seen].join(" "), "promotions, en passant and castling were among them").toMatch(/(?=.*pw)(?=.*pb)(?=.*ew)(?=.*k[wb])(?=.*q[wb])/);
  }, 60_000);

  it("castles with the king on the rook too", () => {
    const fen = "r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1";
    expect(enterMove(fen, [], "e1", "h1")).toEqual({ move: "e1g1" });
    expect(enterMove(fen, ["e1g1"], "e8", "a8")).toEqual({ move: "e8c8" });
    expect(picksAnother(fen, [], "e1", "h1"), "that is castling, not another piece").toBe(false);
    expect(picksAnother(fen, [], "e1", "a2")).toBe(true);
  });

  it("makes a queen unless asked otherwise", () => {
    const fen = "8/P6k/8/8/8/8/8/K7 w - - 0 1";
    expect(enterMove(fen, [], "a7", "a8")).toEqual({ move: "a7a8q" });
    expect(enterMove(fen, [], "a7", "a8", "n")).toEqual({ move: "a7a8n" });
    expect(enterTyped(fen, [], "1. a8=R")).toEqual({ move: "a7a8r" });
  });

  it("goes by the position in the head and says plainly what is wrong", () => {
    const fen = "rnbqkbnr/pppp1ppp/8/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 0 1";
    const line = ["c4f7", "e8f7"];
    expect(cantPick(fen, line, "c4")).toBe("There is no bishop on c4 any more in your line.");
    expect(cantPick(fen, line, "f7"), "the board still shows a pawn there").toBe("Now it's your move, with White.");
    expect(cantPick(fen, line, "a5")).toBe("There is nothing on a5 in your line.");
    expect(cantPick(fen, ["c4f7"], "d2")).toBe("Now it's Black's move. Enter the reply you expect.");
    expect(enterMove(fen, line, "g1", "g3")).toEqual({ problem: "The knight on g1 can't go to g3 in your line." });
    expect(enterMove(fen, ["c4f7"], "g8", "f6"), "Black is in check").toEqual({ problem: "The knight on g8 can't go to f6 in your line." });
    expect(enterMove(fen, ["d1h5", "g8f6"], "h5", "f7")).toEqual({ move: "h5f7" });
    // The piece the player means was taken, and another one stands there.
    expect(cantPick(fen, ["d1h5", "a7a6", "h5e5"], "e5")).toBe("There is no pawn on e5 any more in your line.");
    expect(enterTyped(fen, line, "Bxf7")).toEqual({ problem: "That move isn't possible in your line." });
    const mate = ["d1h5", "a7a6", "h5f7"];
    expect(isOver(fen, mate)).toBe(true);
    expect(cantPick(fen, mate, "e8")).toBe("Your line ends in checkmate. There is nothing to add.");
  });

  it("drops what a damaged line can't play", () => {
    expect(legalPart("8/P6k/8/8/8/8/8/K7 w - - 0 1", ["a7a8q", "h7g7", "a8a9"])).toEqual(["a7a8q", "h7g7"]);
  });
});

describe("the puzzle's own line", () => {
  it("is right to the end and never needs an engine. Any part of it is right so far", async () => {
    for (const { id, fen, solution } of await collection()) {
      const n = solution.length;
      expect(await judgeLine(fen, solution, solution, noNeed), id).toEqual({ is: "right", seen: n, total: n, asPuzzle: true, better: [] });
      for (const k of [1, 2, n - 1]) expect(await judgeLine(fen, solution, solution.slice(0, k), noNeed), `${id}, ${k} moves`).toMatchObject({ is: "more", seen: k, total: n });
    }
  }, 60_000);

  it("may go on past the end", async () => {
    const { moves, judge, fen } = puzzle("03LjM");
    const next = reached(fen, moves).moves({ verbose: true })[0].lan;
    expect(await judge([...moves, next, "a1a1"], noNeed)).toMatchObject({ is: "right", seen: 5, total: 5 });
  });

  it.each([["05IS6", "e1c1"], ["0FE9n", "e8g8"], ["0JBXn", "e1g1"], ["0DBp4", "d5c6"], ["02jzk", "a7a8q"]] as const)("%s, with %s in it", async (id, move) => {
    const { moves, judge } = puzzle(id);
    expect(moves).toContain(move);
    expect((await judge(moves, noNeed)).is).toBe("right");
  });
});

describe("the player's own moves", () => {
  it("any checkmate is right", async () => {
    const [long, short] = [puzzle("0BAXi"), puzzle("0uCYP")];
    expect(long.moves.at(-1)).toBe("f2g2");
    expect(await long.judge([...long.moves.slice(0, -1), "f1g2"], noNeed)).toMatchObject({ is: "right", seen: 7, asPuzzle: false });
    expect(await short.judge([...short.moves.slice(0, -1), "f2g1"], noNeed)).toMatchObject({ is: "right", seen: 5 });
  });

  it("another move is wrong when the engine finds it clearly worse, and right when it is nearly as good", async () => {
    const { moves, judge } = puzzle("05IS6");
    expect(await judge(["d8h4", "g2g3", "a8b8"])).toEqual({ is: "wrong", seen: 2, total: 5, asPuzzle: true, better: moves.slice(2) });
    const best: LookUp = async () => ({ score: -300, mate: null, pv: ["e8c8"] }); // equally good, whatever is played
    expect(await judge(["d8h4", "g2g3", "a8b8"], best)).toMatchObject({ is: "more", seen: 3, asPuzzle: false });
  });

  it("promoting to something else is another move", async () => {
    const { moves, judge } = puzzle("02jzk");
    expect(await judge([...moves.slice(0, 4), "a7a8r"])).toMatchObject({ is: "wrong", seen: 4, better: ["a7a8q"] });
  });

  it("going round in circles is not a win", async () => {
    const { judge } = puzzle("2gf4a"); // the queen sacrifice is still there, but the player hasn't seen it
    expect(await judge(["g5f7", "h8g8", "f7h6", "g8h8", "h6f7", "h8g8", "f7h6"])).toMatchObject({ is: "wrong", seen: 4, repeats: true });
  });

  it("without an engine the puzzle decides", async () => {
    const { judge } = puzzle("05IS6");
    expect(await judge(["d8h4", "g2g3", "a8b8"], noEngine)).toMatchObject({ is: "wrong", seen: 2 });
    expect(await judge(["a8b8"], noEngine)).toMatchObject({ is: "wrong", seen: 0, total: 5 });
  });
});

describe("the replies", () => {
  const words = (v: Verdict, fen: string, line: string[]) => aboutReply(v.replies!, nameAt(fen, line, v.seen), nameAt(reached(fen, line.slice(0, v.seen)).fen(), v.better, 0));

  it("one that is as good a defense counts, and the moves after it are judged against it", async () => {
    const { judge } = puzzle("03LjM");
    const line = ["c4c5", "d6c7", "c5b6", "c7b6", "d4c4", "b6c7", "c4c5"];
    expect(await judge(line.slice(0, 2))).toMatchObject({ is: "more", seen: 2, asPuzzle: false });
    expect(await judge(line.slice(0, 4))).toMatchObject({ is: "more" });
    expect(await judge(line), "as many moves of the player as in the puzzle").toMatchObject({ is: "right", seen: 5, asPuzzle: false });
  });

  it("after another reply it is over once as much is won as in the puzzle", async () => {
    expect(await puzzle("0rzdS").judge(["d3f3", "g2f1", "f3h1", "f1e2"]), "Black to move").toMatchObject({ is: "right", seen: 3, total: 3 });
    expect(await puzzle("0B4cF").judge(["g3g7", "f7e8", "g7f6"])).toMatchObject({ is: "right", seen: 3 });
  });

  it("a clearly weaker one is a miss, and the best defense is named", async () => {
    const { judge, fen } = puzzle("03LjM");
    const line = ["c4c5", "d6e6", "c5b6"];
    const v = await judge(line);
    expect(v).toMatchObject({ is: "wrong", seen: 1, total: 5, better: ["b6c5", "d4c4", "d6e7", "c4c5"] });
    expect(words(v, fen, line)).toBe("After 40...Ke6 your win chance is 100%. After 40...bxc5+ it is 92%."); // the numbers of the longer look
  });

  it("is only called weaker after a longer look, and not when that disagrees", async () => {
    const { judge, asked } = puzzle("0Udmi"); // both king moves lose: 94% and 84% at first, 97% and 93% after a longer look
    expect(await judge(["d6e5", "b1b2"])).toMatchObject({ is: "more", seen: 2, asPuzzle: false });
    expect(asked.map((a) => / longer$/.test(a))).toEqual([false, false, true, true]);
    const clear = puzzle("03LjM");
    await clear.judge(["c4c5", "d6c7"]);
    expect(clear.asked.some((a) => / longer$/.test(a)), "as good at first sight: nothing to check").toBe(false);
  });

  it("the best one leaves the player at least what the puzzle ends with, also when the engine overlooks that", async () => {
    const { judge, look, fen, moves } = puzzle("0NrPd"); // after 23...Kh8 the engine doesn't see 24.Ng6+, and says 58%
    const end = reached(fen, moves).fen();
    const line = ["f5h7", "g8f7"];
    expect(await judge(line)).toMatchObject({ is: "more", seen: 2 });
    const worse: LookUp = async (at, longer) => (at === end ? { score: -150, mate: null, pv: [] } : look(at, longer));
    expect(await judge(line, worse), "nothing special at the end of the puzzle").toMatchObject({ is: "wrong", seen: 1 });
  });

  it("on a slow phone it takes a bigger difference", () => {
    const at = (score: number, depth?: number): Look => ({ score, mate: null, pv: [], depth });
    expect(weakerReply(at(600, 22), at(400, 22))).toBe(true);
    expect(weakerReply(at(600, 22), at(400, 16))).toBe(false);
    expect(weakerReply(at(600, 16), at(400, 22))).toBe(false);
    expect(weakerReply(at(600, 16), at(100, 16)), "a clear one stays a miss").toBe(true);
    expect(weakerReply(at(600, 16), at(400, 16), 0, true), "the short look only decides whether to look longer").toBe(true);
  });

  it("the moves that show it end with the player's own, and with the mate when it is near", () => {
    const pv = "a b c d e f g h i j k l".split(" ");
    const count = (score: number | null, mate: number | null, own: boolean) => worthShowing({ score, mate, pv }, own).length;
    expect([count(300, null, true), count(-300, null, false)]).toEqual([7, 8]);
    expect([count(null, 5, true), count(null, -5, false)], "mate in 5").toEqual([9, 10]);
    expect([count(null, 1, true), count(null, -1, false)]).toEqual([1, 2]);
    expect(count(null, 9, true), "too far to show").toBe(7);
  });

  it("nobody is told off when there is no longer look", async () => {
    const { judge, look } = puzzle("0Udmi");
    expect(await judge(["d6e5", "b1b2"], async (at, longer) => (longer ? null : look(at)))).toMatchObject({ is: "unsure", seen: 1 });
  });

  it("a mate is counted only when it is near, by the longer look", async () => {
    const [near, far] = [puzzle("0449R"), puzzle("1l8W5")];
    const [a, b] = [["h2h8", "g8f7", "h1f1", "d4f2"], ["e1f1", "e7e6"]];
    expect(words(await near.judge(a), near.fen, a), "8 moves at first sight").toBe("31...Qf2 allows checkmate in 4. 31...Kg6 doesn't.");
    const v = await far.judge(b);
    expect(v.replies!.yours.mate).toBe(15);
    expect(words(v, far.fen, b)).toBe("After 33...Re6 checkmate can't be stopped any more. After 33...Qe6 your win chance is 81%.");
    expect(v.replies!.yours.pv.slice(0, 2), "the moves that show it").toEqual(["f1f5", "f8g8"]);
    const mate = (n: number): Look => ({ score: null, mate: n, pv: [] });
    expect(aboutReply({ yours: mate(2), best: mate(9) }, "A", "B")).toBe("A allows checkmate in 2. After B it takes a lot longer.");
  });

  it("one that gets mated sooner is weaker", async () => {
    const [longer, none] = [puzzle("0CEHZ"), puzzle("051WE")];
    expect(words(await longer.judge(["b1b7", "c7c8"]), longer.fen, ["b1b7", "c7c8"])).toBe("32...Kc8 allows checkmate. After 32...Rxb7 it takes 2 moves.");
    expect(words(await none.judge(["h4f2", "g1h1"]), none.fen, ["h4f2", "g1h1"])).toBe("31. Kh1 allows checkmate. After 31. Rxf2 it takes 3 moves.");
  });

  it("nobody has to see a block that only delays the mate", async () => {
    const { moves, judge } = puzzle("0zuzr"); // 25...Qd8 26. Rxd8+ Rf8, or 25...Rf8 at once
    expect(moves[3]).toBe("h4d8");
    expect(await judge(["c4f7", "f8f7", "b7b8", "f7f8", "e4d5", "g8h8", "b8f8"])).toMatchObject({ is: "right", seen: 7, asPuzzle: false });
  });

  it("a pawn that promotes to something else counts when it is no worse", async () => {
    const { moves, judge } = puzzle("02meJ");
    expect(moves[5]).toBe("d7d8r");
    expect(await judge([...moves.slice(0, 5), "d7d8q"])).toMatchObject({ is: "more", seen: 6 });
  });

  it("without an engine another reply can't be judged, and nobody is told off", async () => {
    const { judge } = puzzle("03LjM");
    expect(await judge(["c4c5", "d6e6", "c5b6"], noEngine)).toMatchObject({ is: "unsure", seen: 1 });
  });

  it("small differences are no reason for a miss", () => {
    const cp = (score: number): Look => ({ score, mate: null, pv: [] });
    const mate = (n: number): Look => ({ score: null, mate: n, pv: [] });
    expect(weakerReply(cp(290), cp(150)), "a pawn and a half").toBe(false);
    expect(weakerReply(cp(500), cp(200)), "a piece").toBe(true);
    expect(weakerReply(cp(1800), cp(1000)), "lost either way").toBe(false);
    expect(weakerReply(cp(100), cp(300)), "better than the puzzle's").toBe(false);
    expect([weakerReply(mate(2), cp(1500)), weakerReply(mate(2), mate(3)), weakerReply(mate(3), mate(3)), weakerReply(mate(3), mate(2))]).toEqual([true, true, false, false]);
    expect(weakerReply(mate(7), mate(8)), "nobody counts that far").toBe(false);
    expect([weakerReply(mate(13), cp(630)), weakerReply(mate(13), cp(400)), weakerReply(mate(4), cp(630))], "a far mate is a won position like others").toEqual([false, true, true]);
    expect(weakerReply(mate(13), cp(630), 0, true), "but worth a longer look").toBe(true);
    expect([weakerReply(mate(2), mate(3), 1), weakerReply(mate(1), mate(3), 1)]).toEqual([false, true]);
  });
});

describe("a hint", () => {
  const says = async (id: Parameters<typeof puzzle>[0], line: string[], eyes?: LookUp) => {
    const { fen, moves, look } = puzzle(id);
    const hint = await findHint(fen, moves, line, eyes ?? look);
    return hint === null || hint === "complete" ? hint : [hintText(fen, hint, 1), hintText(fen, hint, 2)];
  };

  it("names the piece that starts the line, then the move", async () => {
    expect(await says("03LjM", [], noNeed)).toEqual(["It starts with your pawn on c4.", "It starts with 40. c5+."]);
    expect(await says("03LjM", ["d4e4"], noEngine), "also when the first move is wrong").toEqual(["It starts with your pawn on c4.", "It starts with 40. c5+."]);
  });

  it("goes on from what is entered already", async () => {
    const next = ["Your next move is with your king on d4.", "After 40...bxc5+ your next move is 41. Kc4."];
    expect(await says("03LjM", ["c4c5"], noNeed)).toEqual(next);
    expect(await says("03LjM", ["c4c5", "b6c5"], noNeed)).toEqual(next);
  });

  it("points at the move where the line breaks", async () => {
    expect(await says("05IS6", ["d8h4", "g2g3", "a8b8"])).toEqual([
      "Look again at 13...Rb8. Better is a move with your knight on e4.", "Look again at 13...Rb8. Better is 13...Nxg3.",
    ]);
    expect(await says("03LjM", ["c4c5", "d6e6", "c5b6"])).toEqual([
      "Look again at 40...Ke6. There is a better defense.", "Look again at 40...Ke6. 40...bxc5+ is the better defense.",
    ]);
  });

  it("comes from the engine once the line has left the puzzle's", async () => {
    expect(await says("03LjM", ["c4c5", "d6c7"])).toEqual(["Your next move is with your pawn on c5.", "After 40...Kc7 your next move is 41. cxb6+."]);
    expect(await says("03LjM", ["c4c5", "d6c7", "c5b6"])).toEqual(["Your next move is with your king on d4.", "After 41...Kxb6 your next move is 42. Kc4."]);
  });

  it("is not given when there is nothing left to find, or no engine to ask", async () => {
    const { moves } = puzzle("03LjM");
    expect(await says("03LjM", moves, noNeed)).toBe("complete");
    expect(await says("03LjM", ["c4c5", "d6c7"], noEngine)).toBeNull();
  });

  it("goes away once its move is in the line, or the line starts over", async () => {
    const { fen, moves, look } = puzzle("03LjM");
    const next = await findHint(fen, moves, ["c4c5", "b6c5"], look) as Exclude<Awaited<ReturnType<typeof findHint>>, null | "complete">;
    expect([["c4c5", "b6c5"], ["c4c5", "b6c5", "d4d3"], ["c4c5"]].map((l) => hintFits(next, l)), "it still helps").toEqual([true, true, true]);
    expect([["c4c5", "b6c5", "d4c4"], [], ["c4c5", "d6c7"]].map((l) => hintFits(next, l))).toEqual([false, false, false]);
    const reply = { before: ["c4c5"], move: "b6c5", instead: "d6e6" };
    expect([["c4c5", "d6e6"], ["c4c5"], ["c4c5", "b6c5"], []].map((l) => hintFits(reply, l))).toEqual([true, true, false, false]);
    expect([hintFits({ before: [], move: "c4c5" }, []), hintFits({ before: [], move: "c4c5" }, ["c4c5"])]).toEqual([true, false]);
  });
});

describe("the engine", () => {
  it("answers one question at a time, each with its own answer", async () => {
    const running: Array<(lines: Map<number, AnalysisSnapshot>) => void> = [];
    vi.spyOn(StockfishClient.prototype, "init").mockResolvedValue();
    const search = vi.spyOn(StockfishClient.prototype, "analyzeFen").mockImplementation(() => new Promise((resolve) => { running.push(resolve); }));
    const check = new MoveCheck();
    const line = (score: number) => new Map([[1, { depth: 18, multipv: 1, score, mate: null, pv: ["e2e4"] }]]);
    const [a, b] = [check.look("first"), check.look("second", true)];
    await vi.waitFor(() => expect(running).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(search, "the second waits").toHaveBeenCalledTimes(1);
    running[0](line(10));
    expect((await a)?.score).toBe(10);
    await vi.waitFor(() => expect(running).toHaveLength(2));
    running[1](line(20));
    expect((await b)?.score).toBe(20);
    expect(search.mock.calls.map(([fen, , ms]) => [fen, ms])).toEqual([["first", 1500], ["second", 3000]]);

    // Let go in the middle of a search: nobody waits for it, and the next question gets a new engine.
    const c = check.look("third");
    await vi.waitFor(() => expect(running).toHaveLength(3));
    check.dispose();
    const d = check.look("fourth");
    expect(await c).toBeNull();
    await vi.waitFor(() => expect(running).toHaveLength(4));
    running[3](line(40));
    expect((await d)?.score).toBe(40);
    vi.restoreAllMocks();
  });

  it("does not look again when a longer look is known", async () => {
    const asked: Array<boolean | undefined> = [];
    const look = remembering(async (_, longer) => { asked.push(longer); return { score: longer ? 2 : 1, mate: null, pv: [] }; });
    expect([(await look("x"))?.score, (await look("x", true))?.score, (await look("x"))?.score, (await look("x", true))?.score]).toEqual([1, 2, 2, 2]);
    expect(asked).toEqual([false, true]);
  });

  it("is asked about every position only once", async () => {
    const { judge, asked } = puzzle("03LjM");
    const saved = puzzle("03LjM");
    const look = remembering(async (at) => { asked.push(at); const [score, mate, pv] = (real.puzzles["03LjM"].looks as unknown as Saved)[at]; return { score, mate, pv: pv.split(" ") }; });
    await judge(["c4c5", "d6c7"], look);
    const first = asked.length;
    await judge(["c4c5", "d6c7"], look);
    expect([first > 0, asked.length, saved.asked.length]).toEqual([true, first, 0]);
  });

  it("is asked again after it had no answer", async () => {
    let calls = 0;
    const look = remembering(async () => (++calls === 1 ? null : { score: 0, mate: null, pv: [] }));
    expect(await look("x")).toBeNull();
    expect(await look("x")).not.toBeNull();
    await look("x");
    expect(calls).toBe(2);
  });
});

describe("an unfinished line", () => {
  let tab: FakeStorage;
  beforeEach(() => { tab = new FakeStorage(); vi.stubGlobal("sessionStorage", tab); });
  afterEach(() => { vi.unstubAllGlobals(); });
  const start = new Chess().fen();

  it("comes back with its hint, for the same puzzle only", () => {
    saveDraft({ id: "a", line: ["e2e4", "e7e5"], hint: true });
    expect(loadDraft("a", start)).toEqual({ id: "a", line: ["e2e4", "e7e5"], hint: true });
    expect(loadDraft("b", start)).toBeNull();
    saveDraft(null);
    expect(loadDraft("a", start)).toBeNull();
  });

  it("is forgotten the next day", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    saveDraft({ id: "a", line: ["e2e4"], hint: true });
    vi.setSystemTime(Date.now() + 11 * 3_600_000);
    expect(loadDraft("a", start)).not.toBeNull();
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    expect(loadDraft("a", start)).toBeNull();
    vi.useRealTimers();
  });

  it("survives a damaged copy and a browser that saves nothing", () => {
    for (const damaged of ["{", "5", "null", '{"id":"a"}', `{"id":"a","line":[5,null,"e2e4","zz"],"at":${Date.now()}}`]) {
      tab.setItem("ctt_line_draft", damaged);
      expect(loadDraft("a", start)?.line ?? [], damaged).toEqual(damaged.includes("zz") ? ["e2e4"] : []);
    }
    tab.full = true;
    expect(() => saveDraft({ id: "a", line: [], hint: false })).not.toThrow();
  });
});

it("the switch for moving the pieces travels with the other puzzle settings", () => {
  const settings = { minRating: 600, maxRating: 2400, timeLimit: 0, autoAdvance: true, movePieces: true };
  expect(settingIsValid("ctt_puzzle_settings", JSON.stringify(settings))).toBe(true);
});
