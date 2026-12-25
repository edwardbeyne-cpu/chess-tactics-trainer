import { readFileSync } from "node:fs";
import { Chess, type Color } from "chess.js";
import { describe, expect, it } from "vitest";
import { installBrowser } from "./browser-stub";
import { ahead, EXERCISES, newDefendRound, nextPosition, readRows, toPool } from "@/lib/defend";
import { loadDrills, type DrillLog } from "@/lib/drill-log";
import { afterResult, DRILL_TYPES } from "@/lib/drills";

// The files that scripts/build-defend.mjs makes. No engine here: this checks
// that every row can be played on a board and keeps the rules it was picked by.

type Threat = [id: string, fen: string, rating: number, tag: string, threat: string, good: string, best: string, chance: number, passed: number, mistake: string, punish: string, tried: string];
type Quiet = [id: string, fen: string, rating: number, best: string, chance: number, mistake: string, punish: string];
type Win = [id: string, fen: string, rating: number, tag: string, solution: string];

const read = <T>(kind: string) => JSON.parse(readFileSync(new URL(`../public/defend/${kind}.json`, import.meta.url), "utf8")) as T[];
/** Thousands of moves are played here. */
const SLOW = 30_000;
const threats = read<Threat>("threat");
const quiet = read<Quiet>("quiet");
const wins = read<Win>("win");
/** What the three kinds have in common. */
const boards = [threats, quiet, wins].map((rows) => rows.map(([id, fen, rating]): [string, string, number] => [id, fen, rating]));

const WORTH: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const TAGS = new Set(["", ...DRILL_TYPES.map((t) => t.id)]);
const moves = (line: string) => line.split(" ").filter(Boolean);

function material(c: Chess, color: Color): number {
  return c.board().flat().reduce((sum, p) => sum + (p ? (p.color === color ? WORTH[p.type] : -WORTH[p.type]) : 0), 0);
}

/** The board after a line. Throws at the first move that isn't legal. */
function played(fen: string, line: string): Chess {
  const c = new Chess(fen);
  for (const uci of moves(line)) c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  return c;
}

/** The opponent moves twice. */
function passed(fen: string): string {
  const f = fen.split(" ");
  return [f[0], f[1] === "w" ? "b" : "w", f[2], "-", f[4], f[5]].join(" ");
}

/** What is wrong with a row, for a message that names the position. */
function broken<T extends [string, ...unknown[]]>(rows: T[], check: (row: T) => string | false | null | undefined): string[] {
  return rows.flatMap((row) => {
    try {
      const problem = check(row);
      return problem ? [`${row[0]}: ${problem}`] : [];
    } catch (err) {
      return [`${row[0]}: ${err}`];
    }
  });
}

describe("the positions to defend", () => {
  it("have the fields the app reads", () => {
    const shape = (row: unknown[]) => row.map((v) => typeof v).join(" ");
    const s = "string", n = "number";
    expect(new Set(threats.map(shape))).toEqual(new Set([[s, s, n, s, s, s, s, n, n, s, s, s].join(" ")]));
    expect(new Set(quiet.map(shape))).toEqual(new Set([[s, s, n, s, n, s, s].join(" ")]));
    expect(new Set(wins.map(shape))).toEqual(new Set([[s, s, n, s, s].join(" ")]));
    expect([...threats, ...wins].filter((r) => !TAGS.has(r[3])).map((r) => r[3])).toEqual([]);
  });

  it("are used once: the log only knows the id", () => {
    const ids = boards.flat().map((r) => r[0]);
    expect(new Set(ids).size).toBe(ids.length);
    const fens = boards.flat().map((r) => r[1].split(" ").slice(0, 2).join(" "));
    expect(new Set(fens).size).toBe(fens.length);
  });

  it("are enough at every level", () => {
    for (let band = 600; band < 2200; band += 100) {
      const count = boards.map((rows) => rows.filter((r) => r[2] >= band && r[2] < band + 100).length);
      const least = band < 2000 ? [45, 30, 40] : [40, 20, 25];
      expect(count.every((n, i) => n >= least[i]), `${band}: ${count[0]} threats, ${count[1]} quiet, ${count[2]} wins`).toBe(true);
    }
  });

  it("are never a check, never over, and leave a choice", () => {
    expect(broken(boards.flat(), ([, fen]) => {
      const c = new Chess(fen);
      return (c.inCheck() && "check") || (c.isGameOver() && "over") || (c.moves().length < 8 && "few moves");
    })).toEqual([]);
  });
});

describe("threats", () => {
  it("can be played, move by move", () => {
    expect(broken(threats, ([, fen, , , threat, good, best, , , mistake, punish]) => {
      played(passed(fen), threat);
      for (const move of moves(good)) played(fen, move);
      played(fen, `${moves(good)[0]} ${best}`);
      played(fen, `${mistake} ${punish}`);
      return (moves(threat).length === 0 && "no threat") || (moves(punish).length === 0 && "no punishment");
    })).toEqual([]);
  }, SLOW);

  it("win material or give mate within three moves", () => {
    expect(broken(threats, ([, fen, , , threat]) => {
      const start = new Chess(passed(fen));
      const them = start.turn();
      const end = played(passed(fen), threat);
      if (moves(threat).length > 7) return "too long";
      if (end.isCheckmate()) return end.turn() === them && "the wrong side is mated";
      return material(end, them) - material(start, them) < 2 && "wins too little";
    })).toEqual([]);
  });

  it("have a few moves that hold, and the one of the game is not one of them", () => {
    expect(broken(threats, ([, , , , , good, , , , mistake]) =>
      ((moves(good).length < 1 || moves(good).length > 4) && `${moves(good).length} moves hold`) || (moves(good).includes(mistake) && "the mistake holds")
    )).toEqual([]);
  });

  it("cost a lot when ignored, in a game that is still one", () => {
    expect(broken(threats, ([, , , , , , , chance, left]) =>
      ((chance < 30 || chance > 80) && `chance ${chance}`) || (chance - left < 19 && `costs ${chance - left}`) // both are rounded
    )).toEqual([]);
  });

  it("show how the threat fails after the right move, when it can still be played", () => {
    const shown = threats.filter((r) => r[11] !== "");
    expect(shown.length).toBeGreaterThan(threats.length / 3);
    expect(broken(shown, ([, fen, , , threat, good, best, , , , , tried]) => {
      const start = played(fen, moves(good)[0]);
      const them = start.turn();
      const end = played(fen, `${moves(good)[0]} ${tried}`);
      return (moves(tried)[0] !== moves(threat)[0] && "not the threat") || (best.startsWith(tried) && "the best line shows it already")
        || (end.isCheckmate() && end.turn() !== them && "it works") || (material(end, them) - material(start, them) >= 2 && "it wins something");
    })).toEqual([]);
  }, SLOW);

  it("with few pieces are not left to a single move: the rating belongs to a much easier question", () => {
    expect(threats.filter((r) => moves(r[5]).length === 1 && r[1].split(" ")[0].match(/[a-z]/gi)!.length <= 7).map((r) => r[0])).toEqual([]);
  });

  it("never make a rook or a bishop of a pawn: the board always makes a queen", () => {
    expect(threats.flatMap((r) => [r[4], r[5], r[6]]).filter((line) => /\d[rb]( |$)/.test(line))).toEqual([]);
  });
});

describe("quiet positions", () => {
  it("can be played, move by move", () => {
    expect(broken(quiet, ([, fen, , best, , mistake, punish]) => {
      played(fen, best);
      played(fen, `${mistake} ${punish}`);
      return (moves(best).length === 0 && "no best move") || (moves(best)[0] === mistake && "the mistake is best") || (moves(punish).length === 0 && "no punishment");
    })).toEqual([]);
  }, SLOW);

  it("are still a game", () => {
    expect(quiet.filter((r) => r[4] < 30 || r[4] > 92).map((r) => r[0])).toEqual([]);
  });
});

describe("positions to win", () => {
  it("are called a quiet move only when they start with one", () => {
    expect(broken(wins.filter((r) => r[3] === "quietMove"), ([, fen, , , solution]) => /[x+#]/.test(played(fen, moves(solution)[0]).history()[0]) && "a capture or a check")).toEqual([]);
  });

  it("can be played to the end", () => {
    expect(broken(wins, ([, fen, , tag, solution]) => {
      const end = played(fen, solution);
      return (moves(solution).length % 2 === 0 && "the player doesn't have the last move") || (/mate/i.test(tag) && !end.isCheckmate() && "no mate");
    })).toEqual([]);
  });
});

describe("a round of What's going on here?", () => {
  it("can't be guessed by counting material", () => {
    installBrowser();
    let x = 20_261_225;
    const random = () => (x = (x * 48271) % 2147483647) / 2147483647;
    const pool = toPool([...readRows("threat", threats), ...readRows("quiet", quiet), ...readRows("win", wins)]);
    for (const level of [1000, 1250, 1500]) {
      const seen = new Map<number, Record<string, number>>();
      let served = 0;
      for (let player = 0; player < 12; player++) {
        let log: DrillLog = { ...loadDrills(), log: [] };
        for (let n = 0; n < 8; n++) {
          let round = newDefendRound(EXERCISES[1], undefined, level, pool, false, random);
          for (let p = nextPosition(round, pool, level - 100, new Set(), log, random); p; p = nextPosition(round, pool, level - 100, new Set(), log, random)) {
            const edge = Math.max(-1, Math.min(3, ahead(p.fen)));
            const count = seen.get(edge) ?? { threat: 0, win: 0, quiet: 0 };
            count[p.kind]++;
            seen.set(edge, count);
            served++;
            log = { ...log, log: [...log.log, [1, "whatsGoingOn", p.id, p.rating, 1, 1]] };
            round = afterResult(round, p.id, true, 1);
          }
        }
      }
      // Saying "threat" every time is right in half of them.
      const best = [...seen.values()].reduce((sum, c) => sum + Math.max(c.threat, c.win, c.quiet), 0) / served;
      expect(best, `right by material alone at ${level}`).toBeLessThan(0.54);
    }
  }, SLOW);
});

describe("the three kinds", () => {
  // Not proof, but the first things a player would notice. Material differs the most: Lichess has no puzzles in which
  // the side to solve starts ahead, so the wins are level and the threats, one move earlier, are a pawn up on average.
  const average = (rows: Array<[string, string, number]>, of: (c: Chess) => number) => rows.reduce((sum, r) => sum + of(new Chess(r[1])), 0) / rows.length;

  it("look alike before the first question", () => {
    const signs: Array<[name: string, apart: number, of: (c: Chess) => number]> = [
      ["White to move", 0.08, (c) => (c.turn() === "w" ? 1 : 0)],
      ["pieces on the board", 2, (c) => c.board().flat().filter(Boolean).length],
      ["move number", 3, (c) => c.moveNumber()],
      ["material", 1.5, (c) => material(c, c.turn())],
      ["queens", 0.2, (c) => c.board().flat().filter((p) => p?.type === "q").length],
    ];
    for (const [name, apart, of] of signs) {
      const values = boards.map((rows) => average(rows, of));
      expect(Math.max(...values) - Math.min(...values), `${name}: ${values.map((v) => v.toFixed(2)).join(", ")}`).toBeLessThan(apart);
    }
  });
});
