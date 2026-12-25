#!/usr/bin/env node
/** Work in progress: the header follows with the final rules. */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Chess } from "chess.js";
import { Engine } from "./defend-engine.mjs";
import { after, chanceOf, legalMoves, LOOSE, passed, quietProblem, RULES, tagOf, threatProblem, winProblem } from "./defend-rules.mjs";

const DRILLS = fileURLToPath(new URL("../public/drills/", import.meta.url));
const OUT = fileURLToPath(new URL("../public/defend/", import.meta.url));
const { values: opt, positionals: [step] } = parseArgs({ allowPositionals: true, options: { work: { type: "string" }, engines: { type: "string", default: "4" }, only: { type: "string", default: "1" }, from: { type: "string", default: "600" }, to: { type: "string", default: "2200" } } });
mkdirSync(opt.work, { recursive: true });

/** Shuffled the same way every time: by a hash of the id. */
const order = (id) => { let h = 2166136261; for (const ch of id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); return (h ^ (h >>> 15)) >>> 0; };

function puzzles() {
  const all = new Map();
  for (const file of readdirSync(DRILLS)) for (const [id, fen, moves, rating, tags] of JSON.parse(readFileSync(DRILLS + file, "utf8"))) {
    if (rating >= Number(opt.from) && rating < Number(opt.to)) all.set(id, { id, fen, moves: moves.split(" "), rating, tags: tags.split(" ") });
  }
  return [...all.values()].sort((a, b) => order(a.id) - order(b.id));
}

const saved = (name) => new Map(existsSync(`${opt.work}/${name}.jsonl`) ? readFileSync(`${opt.work}/${name}.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => { const r = JSON.parse(l); return [r.id, r]; }) : []);

/** Does `work` for everything on the list that isn't saved yet, with several engines side by side. */
async function run(name, list, work) {
  const done = saved(name);
  const todo = list.filter((p) => !done.has(p.id));
  let next = 0;
  const started = Date.now();
  await Promise.all(Array.from({ length: Number(opt.engines) }, async () => {
    const engine = await Engine.start();
    while (next < todo.length) {
      const p = todo[next++];
      appendFileSync(`${opt.work}/${name}.jsonl`, JSON.stringify({ id: p.id, ...(await work(engine, p)) }) + "\n");
      if (next % 500 === 0) console.log(name, next, "of", todo.length, Math.round((Date.now() - started) / 1000), "s");
    }
    engine.stop();
  }));
  return saved(name);
}

const look = async (engine, fen, depth, count) => {
  const nul = passed(fen);
  if (!nul || legalMoves(fen).length < 6) return {};
  return { pass: await engine.search(nul, { depth, count: 3 }), here: await engine.search(fen, { depth, count }) };
};

const all = puzzles().filter((_, i) => i % Number(opt.only) === 0);
const scan = await run("scan", all, async (engine, p) => {
  const c = new Chess(p.fen);
  if (c.inCheck()) return {};
  return look(engine, p.fen, 10, 6);
});
const view = (p, r) => ({ ...p, ...r, mistake: p.moves[0] });
const maybe = all.filter((p) => { const r = scan.get(p.id); return r.here && (!threatProblem(view(p, r), LOOSE) || !quietProblem(view(p, r), LOOSE)); });
console.log(all.length, "looked at,", maybe.length, "to check");
if (step !== "scan") {
  const deep = await run("deep", maybe, async (engine, p) => ({ ...(await look(engine, p.fen, 16, 8)), slip: await engine.search(after(p.fen, p.moves[0]), { depth: 14 }) }));
  const bad = (p) => { const r = deep.get(p.id); return !r.slip?.[0] || chanceOf(r.here[0]) - (100 - chanceOf(r.slip[0])) < RULES.mistake; };
  const threats = maybe.filter((p) => !bad(p) && !threatProblem(view(p, deep.get(p.id))));
  const quiet = maybe.filter((p) => !bad(p) && !quietProblem(view(p, deep.get(p.id))));
  const used = new Set([...threats, ...quiet, ...maybe].map((p) => p.id));
  const forWins = all.filter((p) => !used.has(p.id)).filter((p) => !new Chess(after(p.fen, p.moves[0])).inCheck()).slice(0, 4 * (quiet.length + 10));
  const won = await run("win", forWins, (engine, p) => look(engine, after(p.fen, p.moves[0]), 14, 2));
  const wins = forWins.filter((p) => !winProblem({ ...won.get(p.id), fen: after(p.fen, p.moves[0]), solution: p.moves.slice(1) }));
  console.log(threats.length, quiet.length, wins.length);
  const pct = (line) => Math.round(chanceOf(line));
  mkdirSync(OUT, { recursive: true });
  const write = (name, rows) => writeFileSync(`${OUT}${name}.json`, `[${rows.map((r) => JSON.stringify(r)).join(",\n")}]\n`);
  write("threat", threats.map((p) => {
    const { here, pass } = deep.get(p.id);
    const best = chanceOf(here[0]);
    return [p.id, p.fen, p.rating, tagOf(passed(p.fen), pass[0]), pass[0].pv.slice(0, 7).join(" "), here.filter((l) => chanceOf(l) >= best - RULES.hold).map((l) => l.move).join(" "), here[0].pv.slice(1, 7).join(" "), pct(here[0]), 100 - pct(pass[0]), p.moves[0], p.moves.slice(1).join(" ")];
  }));
  write("quiet", quiet.map((p) => { const { here } = deep.get(p.id); return [p.id, p.fen, p.rating, here[0].pv.slice(0, 7).join(" "), pct(here[0]), p.moves[0], p.moves.slice(1).join(" ")]; }));
  write("win", wins.map((p) => [p.id, after(p.fen, p.moves[0]), p.rating, p.tags.find((t) => !/Attack$|mateIn/.test(t) || t.startsWith("disc")) ?? p.tags[0], p.moves.slice(1).join(" ")]));
}
