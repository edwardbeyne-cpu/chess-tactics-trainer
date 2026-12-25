import { beforeEach, describe, expect, it, vi } from "vitest";
import { installBrowser } from "./browser-stub";
import {
  ahead, byKind, DEFEND_ROUND, EXERCISES, failure, headline, HOLDS, isPlayable, isRight, meaning, moveQuestion, newDefendRound, nextPosition, passTurn, pawnRuns, prize, readRows, realGame, rightMove, startRating,
  threatName, threatQuestion, toPool, wrongKind, wrongMove, type DefendRound, type Kind, type Pool, type Position, type Rows,
} from "@/lib/defend";
import { loadDrills, recordDrill } from "@/lib/drill-log";
import { afterResult, afterSkip, DRILL_TYPES, drillStats, findings, readyMissed, recommend } from "@/lib/drills";
import { MoveCheck } from "@/lib/moment-check";
import { StockfishClient, type AnalysisSnapshot } from "@/lib/stockfish-client";
import { validEntries } from "@/lib/sync/schema";
import { whyWrong } from "@/lib/why";
import { loadStore } from "@/lib/woodpecker";

const [STOP, MIX] = EXERCISES;
const LEVEL = 1357;
const NONE = new Set<string>();

// Real rows. Mate threatened on g2 and h1, a rook that falls to a pawn, a quiet position and a mate in two.
const THREAT: Rows["threat"] = ["3zBhe", "1r5r/1p1N1ppk/4p2p/3p4/1Q1Pn3/P1P1Bq2/1P3P2/R3RK2 w - - 2 28", 1501, "backRankMate", "e4g3 f1g1 f3h1", "f1g1", "f3g4 g1f1 g4f3", 50, 0, "d7e5", "e4g3 f1g1 f3h1", ""];
const PAWN: Rows["threat"] = ["1nPCh", "8/3k4/3p3P/8/p5K1/1pb5/P3R3/8 w - - 0 45", 1421, "", "b3b2 e2b2 c3b2 g4f3 b2h8 f3e3 d6d5", "e2f2 e2g2 e2h2 a2b3", "b3b2 f2f1 d7c6 g4f3 c6c5 f3e3", 50, 11, "h6h7", "b3b2 e2b2 c3b2", ""];
// The queen on e6 is attacked. Moving it to e7 saves it and loses to something else.
const QUEEN: Rows["threat"] = ["04Inc", "rn5r/pp3ppk/3Rqn1p/8/1P3Q2/4B3/P4PPP/2R3K1 b - - 3 23", 1395, "", "d6e6", "f6d5", "f4g3 e6e4 b4b5 d5e3 f2e3", 76, 11, "e6e7", "f4f5 g7g6 f5f6 e7f6 d6f6", ""];
// The bishop lets the rook on b8 guard g8.
const GUARD: Rows["threat"] = ["HI3EE", "1rb2r1k/1pp4P/p2p4/5pN1/2P5/6R1/PP3P2/2K4R b - - 1 26", 785, "mateIn2", "g5f7 f8f7 g3g8", "c8d7", "g3e3 d7e8 e3e7 f5f4 h1h4", 34, 0, "f5f4", "g5f7 f8f7 g3g8", "g5f7 f8f7 g3g8 b8g8"];
const QUIET: Rows["quiet"] = ["1Soe0", "3rr1k1/pb3ppp/1pq2n2/8/8/2P1NP2/PPB1Q1PP/R3R1K1 w - - 1 20", 1636, "a1d1 d8d1 e2d1 c6c5 d1d4 c5d4 c3d4", 62, "e2c4", "e8e3 c4c6 e3e1 a1e1 b7c6"];
const WIN: Rows["win"] = ["Uk5Kc", "2kr3r/p1pb3p/3b1p2/4p1N1/pq6/1P1P1Q1P/2P2PB1/1K1R3R w - - 2 21", 1371, "clearance", "f3a8 b4b8 g2b7"];
const [threat, pawn, queen, guard] = readRows("threat", [THREAT, PAWN, QUEEN, GUARD]);
const [quiet] = readRows("quiet", [QUIET]);
const [win] = readRows("win", [WIN]);

/** Many copies of the real positions, at ratings from 900 to 1700. */
function many(count: Record<Kind, number>): Pool {
  const of: Record<Kind, Position> = { threat, quiet, win };
  return toPool((Object.keys(count) as Kind[]).flatMap((kind) => Array.from({ length: count[kind] }, (_, i) => ({ ...of[kind], id: `${kind}${i}`, rating: 900 + ((i * 37) % 800) }))));
}

let random: () => number;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 25, 9, 0));
  installBrowser();
  let x = 20_261_224;
  random = () => (x = (x * 48271) % 2147483647) / 2147483647;
});
const stats = (type: string) => drillStats(loadDrills()).get(type);

function play(exercise: typeof STOP, pool: Pool, solves: (p: Position, n: number) => boolean, busy = NONE, onlyMissed = false): { round: DefendRound; served: Position[] } {
  let round = newDefendRound(exercise, stats(exercise.id), LEVEL, pool, onlyMissed, random);
  const served: Position[] = [];
  for (let n = 0; n < 100; n++) {
    const p = nextPosition(round, pool, stats(exercise.id)?.rating ?? startRating(LEVEL), busy, loadDrills(), random);
    if (!p) return { round, served };
    served.push(p);
    const clean = solves(p, n);
    recordDrill({ type: exercise.id, id: p.id, rating: p.rating, clean, ms: 9000, level: startRating(LEVEL) });
    round = afterResult(round, p.id, clean, 9000);
    vi.setSystemTime(Date.now() + 10_000);
  }
  throw new Error("the round never ends");
}
const count = (list: Position[], kind: Kind) => list.filter((p) => p.kind === kind).length;

describe("the positions", () => {
  it("read the same way whatever file they come from", () => {
    expect(threat).toMatchObject({ kind: "threat", threat: ["e4g3", "f1g1", "f3h1"], good: ["f1g1"], best: ["f1g1", "f3g4", "g1f1", "g4f3"], chance: 50, passed: 0, mistake: "d7e5" });
    expect(quiet).toMatchObject({ kind: "quiet", good: ["a1d1"], threat: [], chance: 62, tag: "" });
    expect([threat.tried, guard.tried, quiet.tried, win.tried]).toEqual([[], ["g5f7", "f8f7", "g3g8", "b8g8"], [], []]);
    expect(win).toMatchObject({ kind: "win", good: ["f3a8"], best: ["f3a8", "b4b8", "g2b7"], mistake: null, chance: null });
    expect([threat, pawn, quiet, win].every(isPlayable)).toBe(true);
  });

  it("keep one position per id, because the log only knows the id", () => {
    const pool = toPool([threat, { ...win, id: threat.id }]);
    expect([...pool.values()]).toEqual([threat]);
  });

  it("are left out when the player is in check, or a move can't be played", () => {
    const inCheck = "rnb1kbnr/pppp1ppp/8/4p3/5PPq/8/PPPPP2P/RNBQKBNR w KQkq - 1 3"; // mate, even
    expect(isPlayable({ ...quiet, fen: inCheck })).toBe(false);
    expect(isPlayable({ ...win, fen: "4k3/8/8/8/7b/8/8/R3K3 w - - 0 1", good: ["e1e2"] })).toBe(false);
    expect(isPlayable({ ...threat, good: ["a1a8"] })).toBe(false);
    expect(isPlayable({ ...threat, threat: ["a1a8"] })).toBe(false);
    expect(isPlayable({ ...threat, fen: "nonsense" })).toBe(false);
  });

  it("can be passed to the opponent, with the right move number", () => {
    expect(passTurn(threat.fen)).toBe("1r5r/1p1N1ppk/4p2p/3p4/1Q1Pn3/P1P1Bq2/1P3P2/R3RK2 b - - 0 28");
    expect(passTurn("6k1/5ppp/8/8/8/8/5PPP/3R2K1 b - e3 3 30")).toBe("6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 31");
    expect(threatName(threat)).toBe("28...Ng3+");
  });
});

describe("a round", () => {
  const pool = many({ threat: 300, quiet: 150, win: 150 });
  const threats = many({ threat: 300, quiet: 0, win: 0 });

  it("of Stop the threat is 10 different positions, a little below the rating", () => {
    const { round, served } = play(STOP, threats, () => true);
    expect(served).toHaveLength(DEFEND_ROUND);
    expect(new Set(served.map((p) => p.id)).size).toBe(DEFEND_ROUND);
    expect(stats("defend")!.startRating).toBe(LEVEL - 100);
    expect(served[0].rating).toBeLessThanOrEqual(LEVEL - 150);
    expect(served[0].rating).toBeGreaterThanOrEqual(LEVEL - 400);
    expect(round.ratingBefore).toBe(LEVEL - 100);
    expect(stats("defend")!.rating).toBeGreaterThan(LEVEL - 100);
  });

  it("of What's going on here? is half threats and a quarter of each other kind, in any order", () => {
    const orders = new Set<string>();
    const total: Record<Kind, number> = { threat: 0, win: 0, quiet: 0 };
    for (let i = 0; i < 12; i++) {
      const { served } = play(MIX, pool, () => true);
      expect(count(served, "threat")).toBe(5);
      expect([2, 3]).toContain(count(served, "win"));
      expect([2, 3]).toContain(count(served, "quiet"));
      for (const p of served) total[p.kind]++;
      orders.add(served.map((p) => p.kind[0]).join(""));
    }
    expect(orders.size).toBeGreaterThan(9);
    expect(total.win).toBeGreaterThan(24);
    expect(total.quiet).toBeGreaterThan(24);
  });

  it("of What's going on here? prefers threats with level material, and Stop the threat takes them as they come", () => {
    const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    expect([START, threat.fen, pawn.fen, queen.fen, passTurn(queen.fen)].map(ahead)).toEqual([0, 2, 1, 3, -3]);
    const level = many({ threat: 300, quiet: 150, win: 150 });
    const mixed: Pool = new Map([...level].map(([id, p], i) => [id, p.kind === "threat" ? { ...p, fen: i % 2 ? START : queen.fen, good: [], threat: [] } : p]));
    const share = (exercise: typeof STOP, pool: Pool) => {
      let n = 0, even = 0;
      for (let i = 0; i < 8; i++) for (const p of play(exercise, pool, () => true).served) if (p.kind === "threat") { n++; even += ahead(p.fen) === 0 ? 1 : 0; }
      return even / n;
    };
    expect(share(MIX, mixed)).toBeGreaterThan(0.8);
    installBrowser();
    expect(share(STOP, new Map([...mixed].filter(([, p]) => p.kind === "threat")))).toBeLessThan(0.7);
  });

  it("starts with up to three missed ones that waited three days, and keeps the mix", () => {
    const { served } = play(MIX, pool, () => false);
    vi.setSystemTime(new Date(2026, 11, 27, 23, 0));
    expect(play(MIX, pool, () => true).served.some((p) => served.includes(p))).toBe(false);
    vi.setSystemTime(new Date(2026, 11, 28, 0, 5));
    expect(readyMissed(stats("whatsGoingOn"))).toHaveLength(10);
    const next = play(MIX, pool, () => true);
    expect(next.served.slice(0, 3).every((p) => served.includes(p))).toBe(true);
    expect(next.served.slice(3).some((p) => served.includes(p))).toBe(false);
    expect(next.served).toHaveLength(10);
    expect(next.round.first.filter((f) => f.earlier)).toHaveLength(3);
    expect(count(next.served, "threat")).toBe(5);
    expect(stats("whatsGoingOn")).toMatchObject({ gotBack: 3 });
  });

  it("can be made of nothing but the missed ones that are ready", () => {
    const { served } = play(STOP, threats, (_, n) => n > 3);
    vi.setSystemTime(new Date(2026, 11, 28, 9, 0));
    const again = play(STOP, threats, () => true, NONE, true);
    expect(again.served.map((p) => p.id).sort()).toEqual(served.slice(0, 4).map((p) => p.id).sort());
    expect(stats("defend")!.missed).toEqual([]);
  });

  it("never uses a puzzle from the sets, the drills or the other exercise", () => {
    const busy = new Set([...pool.keys()].filter((_, i) => i % 3 === 0));
    const drilled = [...pool.values()].filter((p, i) => i % 3 === 1 && p.kind === "threat").slice(0, 60);
    for (const p of drilled) recordDrill({ type: "fork", id: p.id, rating: p.rating, clean: true, ms: 1, level: LEVEL });
    const first = play(STOP, new Map([...pool].filter(([, p]) => p.kind === "threat")), () => true, busy).served;
    const second = play(MIX, pool, () => true, busy).served;
    const all = [...first, ...second].map((p) => p.id);
    expect(new Set(all).size).toBe(20);
    expect(all.some((id) => busy.has(id) || drilled.some((p) => p.id === id))).toBe(false);
  });

  it("goes on with another kind when one has run out, and passes over what can't be shown", () => {
    const few = many({ threat: 30, quiet: 1, win: 0 });
    expect(play(MIX, few, () => true).served).toHaveLength(10);
    let round = newDefendRound(STOP, undefined, LEVEL, threats, false, random);
    const first = nextPosition(round, threats, LEVEL, NONE, loadDrills(), random)!;
    round = afterSkip(round, first.id);
    expect(nextPosition(round, threats, LEVEL, NONE, loadDrills(), random)!.id).not.toBe(first.id);
    expect(nextPosition(newDefendRound(MIX, undefined, LEVEL, new Map(), false, random), new Map(), LEVEL, NONE, loadDrills(), random)).toBeNull();
  });
});

describe("judging a move", () => {
  const verdict = (value: boolean | null) => vi.fn(async () => value);

  it("asks the engine about every unlisted move, with room for what holds", async () => {
    const judge = verdict(true);
    expect(await isRight(judge, pawn, moveQuestion(pawn), "e2e1")).toBe(true);
    expect(judge).toHaveBeenCalledWith(pawn.fen, "e2e1", "e2f2", 50, HOLDS);
    expect(await isRight(verdict(false), pawn, moveQuestion(pawn), "e2e1")).toBe(false);
    await isRight(judge, win, moveQuestion(win), "f3b7");
    expect(judge).toHaveBeenLastCalledWith(win.fen, "f3b7", "f3a8", null, 5);
  });

  it("knows the mistake of the game without asking", async () => {
    const judge = verdict(true);
    expect(await isRight(judge, quiet, moveQuestion(quiet), "e2c4")).toBe(false);
    expect(judge).not.toHaveBeenCalled();
  });

  it("can't tell about a quiet move without an engine, but goes by the list for a threat", async () => {
    expect(await isRight(verdict(null), quiet, moveQuestion(quiet), "g1f1")).toBeNull();
    expect(await isRight(verdict(null), pawn, moveQuestion(pawn), "e2e1")).toBe(false);
    expect(await isRight(verdict(null), pawn, threatQuestion(pawn), "c3e5")).toBe(false);
  });

  it("takes another threat only when it does most of the damage", () => {
    // 50% to 11%: the threat costs 39 points. A third of it less still counts, so down to 24%.
    expect(threatQuestion(pawn)).toMatchObject({ right: ["b3b2"], chance: 89, slack: 13 });
    // A small one has to be nearly as good as the best, and cost 20 points in any case.
    expect(threatQuestion({ ...pawn, passed: 25 })).toMatchObject({ chance: 75, slack: 5 });
    expect(threatQuestion({ ...pawn, passed: 20 }).slack).toBeCloseTo(10);
  });
});

describe("the engine check", () => {
  /** An engine that gives the side to move after each move this many centipawns. */
  const engine = (scores: Record<string, number>) => {
    vi.spyOn(StockfishClient.prototype, "init").mockResolvedValue();
    return vi.spyOn(StockfishClient.prototype, "analyzeFen").mockImplementation(async (fen) => {
      const key = Object.keys(scores).find((move) => passTurnAfter(move) === fen);
      if (!key) throw new Error("unknown position");
      return new Map<number, AnalysisSnapshot>([[1, { depth: 18, multipv: 1, score: scores[key], mate: null, pv: ["a7a6"] }]]);
    });
  };
  const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const passTurnAfter = (move: string) => ({ e2e4: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", f2f3: "rnbqkbnr/pppppppp/8/8/8/5P2/PPPPP1PP/RNBQKBNR b KQkq - 0 1" })[move];

  it("allows the slack it is given, and says null when it can't tell", async () => {
    const calls = engine({ e2e4: -30, f2f3: 60 }); // 53% and 45%
    const check = new MoveCheck();
    expect(await check.judge(START, "f2f3", "e2e4", 53)).toBe(false);
    expect(await check.judge(START, "f2f3", "e2e4", 53, 10)).toBe(true);
    expect(await check.judge(START, "f2f3", "e2e4", null, 10)).toBe(true); // compares with the best move
    expect(await check.judge(START, "f2f3", "e2e4", null, 5)).toBe(false);
    expect(await check.isGood(START, "f2f3", "e2e4", 53)).toBe(false);
    calls.mockRejectedValue(new Error("hangs"));
    expect(await check.judge(START, "f2f3", "e2e4", 53, 10)).toBeNull();
    expect(await check.isGood(START, "f2f3", "e2e4", 53)).toBe(false);
    vi.restoreAllMocks();
  });
});

describe("the words", () => {
  it("say what was going on", () => {
    expect([threat, quiet, win].map(headline)).toEqual(["Your opponent threatened 28...Ng3+", "Nothing special was going on", "You could win something"]);
    expect(meaning(threat)).toBe("It leads to checkmate in 2 moves.");
    expect(meaning(pawn)).toBe("It wins a rook for a pawn.");
    expect(meaning(quiet)).toBe("");
    expect(meaning({ ...pawn, tag: "hangingPiece" })).toBe("It wins a rook for a pawn. Hanging piece: a piece is undefended, or defended too few times, and can simply be taken.");
    expect(meaning({ ...pawn, tag: "no such tag" })).toBe("It wins a rook for a pawn.");
  });

  it("name what a line wins only when it is that simple", () => {
    expect(prize("4k3/8/8/3r4/8/2N5/8/4K3 w - - 0 1", ["c3d5"])).toBe("a rook");
    expect(prize("4k3/8/4p3/3r4/8/2N5/8/4K3 w - - 0 1", ["c3d5"])).toBe("a rook for a knight"); // it is taken back
    expect(prize("4k3/8/4p3/3n4/8/2N5/8/4K3 w - - 0 1", ["c3d5"])).toBeNull(); // an even trade
    // Taking back would cost more than it wins: the rook on a1 stands behind.
    expect(prize("1q3rk1/r2p1p1p/Rp2p1p1/2p5/1bP1BP2/1Q1P2P1/5P1P/R5K1 w - - 6 23", ["a6a7"])).toBe("a rook");
    expect(prize("5rk1/8/8/8/8/2q5/5PPP/2R2RK1 w - - 0 1", ["c1c3"])).toBe("a queen");
    expect(prize("8/P7/8/8/8/8/8/K1k5 w - - 0 1", ["a7a8q"])).toBe("a new queen");
    expect(prize("8/P7/8/8/8/8/8/K1k5 w - - 0 1", ["a7a8r"])).toBe("a new rook");
    expect(prize("6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", ["d1d8"])).toBe("checkmate");
    expect(prize("6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", ["d1d2"])).toBeNull();
  });

  it("look at the end of a line in which a pawn becomes a queen", () => {
    expect(prize("5rk1/5ppp/8/8/8/8/3p1PPP/6K1 b - - 0 1", ["d2d1q"])).toBe("checkmate");
    expect(prize("5rk1/5ppp/8/8/8/8/3p1PPP/4R1K1 b - - 0 1", ["d2e1q"])).toBe("checkmate");
    // The new queen is taken at once: what is left is the rook it took.
    expect(prize("6k1/5ppp/8/8/8/5N2/3p1PPP/4R1K1 b - - 0 1", ["d2e1q", "f3e1"])).toBe("a rook for a pawn");
    expect(prize("6k1/5ppp/8/8/8/5N2/3p1PPP/4R1K1 b - - 0 1", ["d2e1q"])).toBe("a rook for a pawn");
  });

  it("say when a pawn can't be stopped, and only then", () => {
    const runs = readRows("win", [["sPBTF", "8/8/8/7P/4k1p1/5bK1/8/6B1 w - - 1 102", 709, "", "h5h6 e4d5 h6h7"]])[0];
    expect(meaning(runs)).toBe("The pawn can't be stopped.");
    expect(pawnRuns("8/8/8/8/6P1/8/k7/6K1 w - - 0 1", ["g4g5"])).toBe(false); // too far away to say
    expect(pawnRuns("6k1/8/6P1/8/8/8/8/6K1 w - - 0 1", ["g1g2"])).toBe(false); // the king stands in front
    expect(pawnRuns("r7/8/6P1/8/8/8/k7/6K1 w - - 0 1", ["g6g7"])).toBe(false); // the rook gets there
  });

  it("tell what the real game's mistake was", () => {
    expect(realGame(threat)).toBe("In the game this comes from, 28. Ne5 was played, and it lost to 28...Ng3+.");
    expect(realGame(quiet, "e2c4")).toBe("In the game this comes from, 20. Qc4 was played too, and it lost to 20...Rxe3.");
    expect(realGame(win)).toBeNull();
  });

  it("don't say that a move leaves the threat when it loses to something else", () => {
    // The queen has moved away, and White has another move.
    expect(wrongMove(queen, "e6e7", true)).toBe("You saw the threat, and Qe7 stops it, but it allows 24. Qf5+.");
    expect(wrongMove(queen, "e6e7", false)).toBe("Qe7 stops the threat, but it allows 24. Qf5+.");
    // The game's own mistake left the mate on the board.
    expect(wrongMove(threat, "d7e5", true)).toBe("You saw the threat, but Ne5 doesn't stop it.");
    // Nothing is claimed about other moves before the engine has looked.
    expect(wrongMove(pawn, "e2e1", true)).toBe("You saw the threat, but Re1 doesn't hold.");
    expect(wrongMove(pawn, "e2e1", false, failure(pawn, "e2e1", { reply: ["b3b2"] }))).toBe("Re1 doesn't stop it.");
    // The threat can still be played: whether it works decides. 50% was possible.
    expect(wrongMove(pawn, "e2e1", false, failure(pawn, "e2e1", { reply: ["c3e1"], ifThreat: 45 }))).toBe("Re1 stops the threat, but it allows 45...Bxe1.");
    expect(wrongMove(pawn, "e2e1", false, failure(pawn, "e2e1", { reply: ["c3e1"], ifThreat: 20 }))).toBe("Re1 doesn't hold after 45...Bxe1.");
    // The same rook takes the queen on another square. That is no other idea.
    expect(wrongMove(queen, "e6d7", true, failure(queen, "e6d7", { reply: ["d6d7"] }))).toBe("You saw the threat, but Qd7 doesn't hold after 24. Rxd7.");
    // A check only puts it off.
    expect(failure(queen, "e6e3", { reply: ["f2e3"] })).toEqual({ reply: "f2e3", stopped: true });
    expect(failure(queen, "e6e3", false)).toEqual({ reply: null, stopped: true });
    expect(wrongMove(queen, "e6e3", true, failure(queen, "e6e3", false))).toBe("You saw the threat, but Qxe3 doesn't hold.");
  });

  it("ask the engine about the threat only when something else is played", async () => {
    const line = (score: number, pv: string[]) => new Map<number, AnalysisSnapshot>([[1, { depth: 18, multipv: 1, score, mate: null, pv }]]);
    const search = vi.fn(async (fen: string) => (fen.includes(" b ") ? line(400, ["c3e1"]) : line(0, ["e1b1"])));
    expect(await whyWrong(search, pawn.fen, "e2e1", 50, "b3b2")).toMatchObject({ before: 50, after: 19, reply: ["c3e1"], ifThreat: 50 });
    expect(search).toHaveBeenCalledTimes(2);
    const same = vi.fn(async () => line(400, ["b3b2"]));
    expect(await whyWrong(same, pawn.fen, "e2e1", 50, "b3b2")).not.toHaveProperty("ifThreat");
    expect(same).toHaveBeenCalledTimes(1);
    // The rest is still told when the second search fails.
    const stuck = vi.fn(async (fen: string) => { if (fen.includes(" w ")) throw new Error("hangs"); return line(400, ["c3e1"]); });
    expect(await whyWrong(stuck, pawn.fen, "e2e1", 50, "b3b2")).toMatchObject({ after: 19, reply: ["c3e1"] });
  });

  it("give credit for what was seen", () => {
    const stays = { reply: "b3b2", stopped: false };
    expect(wrongMove(pawn, "e2e1", true, stays)).toBe("You saw the threat, but Re1 doesn't stop it.");
    expect(wrongMove(pawn, "e2e1", false, stays)).toBe("Re1 doesn't stop it.");
    expect(wrongMove(quiet, "e2c4", true)).toBe("You saw that nothing was going on, but Qc4 gives something away.");
    expect(wrongMove(win, "f3b7", true)).toBe("You saw that you can win something, but not with Qb7+.");
    expect([rightMove(pawn, "e2f2"), rightMove(win, "f3a8"), rightMove(quiet, "a1d1")]).toEqual(["Rf2 stops it.", "Qa8+ wins it.", "Rad1 is fine."]);
    const said = [threat, win, quiet].flatMap((p) => (["threat", "win", "quiet"] as const).filter((k) => k !== p.kind).map((k) => wrongKind(p, k)));
    expect(new Set(said).size).toBe(6);
    // The opponent often threatens something too, so this must not say that there was nothing to stop.
    expect(wrongKind(win, "threat")).toBe("There was something better than defending: you could win something.");
  });
});

describe("the results", () => {
  it("pass the checks of the sync server like any drill", () => {
    recordDrill({ type: STOP.id, id: threat.id, rating: 1501, clean: false, ms: 30_000, level: startRating(LEVEL) });
    recordDrill({ type: MIX.id, id: quiet.id, rating: 1636, clean: true, ms: 12_000, level: startRating(LEVEL) });
    const { log } = loadDrills();
    expect(log.map((e) => e[1])).toEqual(["defend", "whatsGoingOn"]);
    expect(validEntries("drills", log, Date.now())).toEqual(log);
  });

  it("stay out of the Drills page", () => {
    const before = (types: string[], wins: (type: string) => boolean) => {
      for (const type of types) for (let i = 0; i < 20; i++) recordDrill({ type, id: `${type}${i}`, rating: 1300, clean: wins(type) ? i % 4 > 0 : i % 4 === 0, ms: 5000, level: 1300 });
      return recommend(findings(null, loadStore(), new Map()), drillStats(loadDrills()));
    };
    // One weak drill and one strong one: too few to compare. The exercises must not make up the numbers.
    expect(before(["fork", "pin", "defend", "whatsGoingOn"], (type) => type !== "fork")).toEqual([]);
    const [best] = before(["skewer"], () => true);
    expect(best.type.id).toBe("fork");
    const rating = (type: string) => stats(type)!.rating;
    expect(best.drills!.others).toBe(Math.round((rating("pin") + rating("skewer")) / 2));
    expect(DRILL_TYPES.some((t) => EXERCISES.some((e) => (e.id as string) === t.id))).toBe(false);
  });

  it("count by kind, first tries only", () => {
    const pool = toPool([threat, pawn, quiet, win]);
    const add = (type: string, id: string, clean: boolean) => { recordDrill({ type, id, rating: 1400, clean, ms: 1, level: 1200 }); vi.setSystemTime(Date.now() + 1000); };
    add("whatsGoingOn", threat.id, false);
    add("whatsGoingOn", threat.id, true);
    add("whatsGoingOn", pawn.id, true);
    add("whatsGoingOn", quiet.id, true);
    add("whatsGoingOn", "gone", false);
    add("defend", win.id, false);
    expect(byKind(loadDrills(), pool)).toEqual([{ kind: "threat", tried: 2, clean: 1 }, { kind: "win", tried: 0, clean: 0 }, { kind: "quiet", tried: 1, clean: 1 }]);
  });
});
