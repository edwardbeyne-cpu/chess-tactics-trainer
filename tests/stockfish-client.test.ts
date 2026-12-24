import { beforeEach, expect, it, vi } from "vitest";
import { StockfishClient } from "@/lib/stockfish-client";
import { installBrowser } from "./browser-stub";

/** What the engine prints during the next search. */
let output: string[];
beforeEach(() => {
  installBrowser();
  vi.stubGlobal("Worker", class {
    onmessage: (e: { data: string }) => void = () => {};
    postMessage(command: string) {
      const lines = command === "uci" ? ["uciok"] : command === "isready" ? ["readyok"] : command.startsWith("go") ? [...output, "bestmove a1a1"] : [];
      for (const data of lines) this.onmessage({ data });
    }
    terminate() {}
  });
});
const search = async (lines: string[]) => {
  output = lines;
  return [...(await new StockfishClient().analyzeFen("8/8/8/8/8/8/8/8 w - - 0 1", 18, 1500, 3)).values()].map((l) => [l.multipv, l.depth, l.score, l.pv.join(" ")]);
};

// Real output of a search that ran out of time while it looked at the best move once more.
const DONE = [
  "info depth 16 seldepth 49 multipv 1 score cp 673 nodes 710959 nps 1242935 hashfull 286 time 572 pv f3f2 f1e1 b2e2 e1d1 e7d5 a1c1 e2a2",
  "info depth 16 seldepth 25 multipv 2 score cp 283 nodes 710959 nps 1242935 hashfull 286 time 572 pv b2f2 f1e1 f2c2 a1b1 e7d5",
  "info depth 16 seldepth 31 multipv 3 score cp 162 nodes 710959 nps 1242935 hashfull 286 time 572 pv b2c2 g1g2 e7d5 f1g1 d5c3",
];
const REST = [
  "info depth 17 seldepth 25 multipv 2 score cp 283 nodes 2012667 nps 1341778 hashfull 613 time 1500 pv b2f2 f1e1 f2c2 a1b1 e7d5",
  "info depth 17 seldepth 31 multipv 3 score cp 162 nodes 2012667 nps 1341778 hashfull 613 time 1500 pv b2c2 g1g2 e7d5 f1g1 d5c3",
];

it("keeps the whole line when the engine runs out of time in the middle of one", async () => {
  const cut = "info depth 17 seldepth 64 multipv 1 score cp 801 lowerbound nodes 2012667 nps 1341778 hashfull 613 time 1500 pv f3f2";
  expect(await search([...DONE, cut, ...REST])).toEqual([
    [1, 17, 801, "f3f2 f1e1 b2e2 e1d1 e7d5 a1c1 e2a2"],
    [2, 17, 283, "b2f2 f1e1 f2c2 a1b1 e7d5"],
    [3, 17, 162, "b2c2 g1g2 e7d5 f1g1 d5c3"],
  ]);
});

it("also when that move had just overtaken another: none is lost, none is there twice", async () => {
  const lines = await search([
    ...DONE,
    "info depth 17 seldepth 40 multipv 1 score cp 690 lowerbound nodes 2012667 time 1500 pv b2f2 f1e1",
    "info depth 17 seldepth 49 multipv 2 score cp 673 nodes 2012667 time 1500 pv f3f2 f1e1 b2e2 e1d1 e7d5 a1c1 e2a2",
    REST[1],
  ]);
  expect(lines.map((l) => l[3])).toEqual(["b2f2 f1e1 f2c2 a1b1 e7d5", "f3f2 f1e1 b2e2 e1d1 e7d5 a1c1 e2a2", "b2c2 g1g2 e7d5 f1g1 d5c3"]);
});

it("a finished line replaces the one before, also when it is shorter, and nothing stays for the next position", async () => {
  const client = new StockfishClient();
  const ask = async (lines: string[]) => { output = lines; return (await client.analyzeFen("8/8/8/8/8/8/8/8 w - - 0 1", 18, 1500, 1)).get(1); };
  const mate = "info depth 17 seldepth 5 multipv 1 score mate 2 nodes 9 time 9 pv f3f2 f1e1 b2b1";
  expect(await ask([DONE[0], mate])).toMatchObject({ mate: 2, pv: ["f3f2", "f1e1", "b2b1"] });
  expect(await ask(["info depth 9 multipv 1 score cp 5 upperbound nodes 9 time 9 pv f3f2"])).toMatchObject({ depth: 9, pv: ["f3f2"] });
  expect(await ask([])).toBeUndefined();
});
