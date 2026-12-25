/** Drives the engine that the app ships (public/stockfish) from Node, for scripts/build-defend.mjs. */

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ENGINE = fileURLToPath(new URL("../public/stockfish/stockfish-18-lite-single.js", import.meta.url));

/** One line of a search, from the side to move: { move, cp, mate, pv }. */
export class Engine {
  static async start() {
    const e = new Engine();
    e.process = spawn(process.execPath, [ENGINE], { stdio: ["pipe", "pipe", "ignore"] });
    e.process.on("exit", (code) => { e.gone = true; e.failed?.(new Error(`The engine stopped (${code}).`)); });
    let rest = "";
    e.process.stdout.on("data", (data) => {
      const lines = (rest + data).split("\n");
      rest = lines.pop();
      for (const line of lines) e.heard?.(line.trim());
    });
    await e.ask(["uci"], "uciok");
    await e.ask(["setoption name Hash value 32", "isready"], "readyok");
    return e;
  }

  ask(commands, end) {
    return new Promise((resolve, reject) => {
      const heard = [];
      if (this.gone) return reject(new Error("The engine is not running."));
      this.failed = reject;
      this.heard = (line) => {
        heard.push(line);
        if (line.startsWith(end)) { this.heard = null; this.failed = null; resolve(heard); }
      };
      this.process.stdin.write(commands.join("\n") + "\n");
    });
  }

  /** The best `count` moves, best first, each with its line. Always from a clean slate, so that a run can be repeated. */
  async search(fen, { depth, count = 1, plies = 9 }) {
    const heard = await this.ask(["ucinewgame", `setoption name MultiPV value ${count}`, `position fen ${fen}`, `go depth ${depth}`], "bestmove");
    const found = new Map();
    for (const line of heard) {
      const m = / multipv (\d+) .*?score (cp|mate) (-?\d+)( \w+bound)?.* pv (.+)$/.exec(line);
      if (!m || m[4]) continue;
      const pv = m[5].trim().split(/\s+/).slice(0, plies);
      found.set(Number(m[1]), { move: pv[0], cp: m[2] === "cp" ? Number(m[3]) : null, mate: m[2] === "mate" ? Number(m[3]) : null, pv });
    }
    return [...found.entries()].sort((a, b) => a[0] - b[0]).map(([, line]) => line);
  }

  stop() { this.process.kill(); }
}
