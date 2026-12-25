#!/usr/bin/env node
/**
 * Makes the positions for Defend: public/defend/threat.json, quiet.json and win.json.
 *
 *   node scripts/build-defend.mjs --work <folder>             everything, about 3 hours with 4 engines
 *   node scripts/build-defend.mjs --work <folder> --engines 2
 *   node scripts/build-defend.mjs --work <folder> --pick      only choose again from what is in the folder
 *
 * It can be stopped at any time. What the engine found is in the work folder,
 * and the next run goes on from there. The rules are not in there, so after a
 * change in defend-rules.mjs only positions that were never looked at take time.
 *
 * Where they come from: a Lichess puzzle starts with a mistake from a real
 * game, and the solution punishes it. One move earlier, seen from the side
 * about to go wrong, it is a position to defend, if something was threatened
 * already, or a quiet one in which a natural move lost.
 *
 *   1. scan     every puzzle, quickly: is there a threat, or nothing at all?
 *   2. check    what is left, deeper, with loose rules in step 1 and the real ones here
 *   3. confirm  once more, deeper still. The rules have to hold both times and
 *               the same moves have to be right, or the answer hangs by a thread.
 *   4. pick     a set for every 100 rating points
 *
 * Whether there is a threat is measured by passing: the opponent moves twice.
 * The rules (defend-rules.mjs) are strict because a player is told "wrong" on
 * the strength of them: one threat that stands out, that wins material or mates
 * within three moves, few moves that stop it, and a clear gap to the next one.
 * A right move that also wins something is out: that is a position to win.
 *
 * The three kinds are mixed in "What's going on here?", so nothing but the
 * chess may tell them apart. No position is a check (that is always something
 * to stop), and the quiet ones and the wins are picked to match the threats in
 * side to move, pieces on the board, material, move number and queens.
 *
 * The files are rows without names, moves are UCI, chances are the player's in percent:
 *   threat  id, fen, rating, tag, threat, good, best, chance, passed, mistake, punish
 *           threat: the opponent's line after a pass, up to where it pays off.
 *           good: every move that holds, best first. best: how it goes on after the first of them.
 *           tag: the drill type of the threat, or "" when it has no name.
 *   quiet   id, fen, rating, best, chance, mistake, punish   (best starts with the best move)
 *   win     id, fen, rating, tag, solution
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Chess } from "chess.js";
import { Engine } from "./defend-engine.mjs";
import { after, chanceOf, legalMoves, looks, LOOSE, passed, payoff, quietProblem, RULES, tellingTag, threatProblem, threatTag, wayOf, winProblem } from "./defend-rules.mjs";

const DRILLS = fileURLToPath(new URL("../public/drills/", import.meta.url));
const OUT = fileURLToPath(new URL("../public/defend/", import.meta.url));
const { values: opt } = parseArgs({
  options: { work: { type: "string" }, engines: { type: "string", default: "4" }, pick: { type: "boolean", default: false }, until: { type: "string", default: "pick" }, out: { type: "string", default: OUT } },
});
if (!opt.work) throw new Error("Say where to keep the work: --work <folder>");
mkdirSync(opt.work, { recursive: true });

const FROM = 600;
const TO = 2200;
/** How many of each kind for every 100 rating points. Few players need the hardest ones. */
const WANTED = (band) => (band < 2000 ? { threat: 100, quiet: 50, win: 50 } : { threat: 60, quiet: 30, win: 30 });
const bandOf = (p) => Math.floor(p.rating / 100) * 100;

// ── The puzzles ─────────────────────────────────────────────────────────────

/** A shuffle that comes out the same every time. */
function order(id) {
  let h = 2166136261;
  for (const ch of id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  return (h ^ (h >>> 15)) >>> 0;
}

/** Those of the drills first, then those the training sets are made from. */
async function puzzles() {
  const all = new Map();
  const add = (id, fen, moves, rating, tags) => {
    if (rating >= FROM && rating < TO && !all.has(id)) all.set(id, { id, fen, moves, rating, tags, mistake: moves[0] });
  };
  for (const file of readdirSync(DRILLS).sort()) {
    for (const [id, fen, moves, rating, tags] of JSON.parse(readFileSync(DRILLS + file, "utf8"))) add(id, fen, moves.split(" "), rating, tags.split(" "));
  }
  const drills = [...all.values()].sort((a, b) => order(a.id) - order(b.id));
  const { cachedPuzzlesByTheme } = await import("../data/lichess-puzzles.ts");
  for (const p of Object.values(cachedPuzzlesByTheme).flat()) add(p.id, p.fen, p.moves, p.rating, p.themes);
  return [...drills, ...[...all.values()].slice(drills.length).sort((a, b) => order(a.id) - order(b.id))];
}

// ── Work that can go on after a stop ────────────────────────────────────────

function saved(name) {
  const file = `${opt.work}/${name}.jsonl`;
  const out = new Map();
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    try {
      const found = JSON.parse(line);
      out.set(found.id, found);
    } catch {
      // Empty, or cut off by a stop: it is done again.
    }
  }
  return out;
}

/** Does `work` for every puzzle on the list that isn't saved yet, with several engines side by side. */
async function run(name, list, work) {
  const done = saved(name);
  const todo = opt.pick ? [] : list.filter((p) => !done.has(p.id));
  const started = Date.now();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(Number(opt.engines), todo.length) }, async () => {
    const engine = await Engine.start();
    while (next < todo.length) {
      const p = todo[next++];
      const found = { id: p.id, ...(await work(engine, p)) };
      done.set(p.id, found);
      appendFileSync(`${opt.work}/${name}.jsonl`, `\n${JSON.stringify(found)}`);
      if (next % 200 === 0) console.log(`${name}: ${next} of ${todo.length}, ${Math.round((Date.now() - started) / 60_000)} min`);
    }
    engine.stop();
  }));
  return (p) => done.get(p.id) ?? {};
}

const askable = (fen) => passed(fen) !== null && legalMoves(fen) >= RULES.fewest;
const look = async (engine, fen, depth, count, threats = 3) => ({ here: await engine.search(fen, { depth, count }), pass: await engine.search(passed(fen), { depth, count: threats }) });
/** What the player has left after the mistake of the real game. */
const slip = async (engine, p, depth) => 100 - chanceOf((await engine.search(after(p.fen, p.mistake), { depth }))[0]);

const all = await puzzles();

// ── 1. Scan ─────────────────────────────────────────────────────────────────

const scan = await run("scan", all, async (engine, p) => (askable(p.fen) ? look(engine, p.fen, 10, 6) : {}));
/** What a position is by one search: "threat", "quiet" or null. */
function kindOf(p, found, rules) {
  if (!found.here) return null;
  const seen = { fen: p.fen, mistake: p.mistake, ...found };
  if (found.slip !== undefined && chanceOf(found.here[0]) - found.slip < rules.mistake) return null;
  return !threatProblem(seen, rules) ? "threat" : !quietProblem(seen, rules) ? "quiet" : null;
}
const maybe = all.filter((p) => kindOf(p, scan(p), LOOSE));
console.log(`${all.length} puzzles, ${maybe.length} to check`);
if (opt.until === "scan") process.exit();

// ── 2. Check ────────────────────────────────────────────────────────────────

const check = await run("check", maybe, async (engine, p) => ({ ...(await look(engine, p.fen, 15, 7)), slip: await slip(engine, p, 13) }));
const likely = maybe.filter((p) => kindOf(p, check(p), RULES));
console.log(`${likely.length} to confirm`);

// ── 3. Confirm ──────────────────────────────────────────────────────────────

/** Only as many moves as the rules need: the deep search takes most of the time. */
const confirm = await run("confirm", likely, async (engine, p) => {
  const quiet = kindOf(p, check(p), RULES) === "quiet";
  return {
    ...(await look(engine, p.fen, 18, quiet ? 3 : RULES.holdMax + 1, 2)), slip: await slip(engine, p, 16),
    ...(quiet && { every: await engine.search(p.fen, { depth: 12, count: 218, plies: 1 }) }),
  };
});
const holds = (found) => found.here.filter((l) => chanceOf(l) >= chanceOf(found.here[0]) - RULES.hold).map((l) => l.move);
const sure = { threat: [], quiet: [] };
for (const p of likely) {
  const kind = kindOf(p, check(p), RULES);
  const found = confirm(p);
  if (kind !== kindOf(p, found, RULES)) continue;
  if (kind === "threat" && (holds(check(p)).sort().join() !== holds(found).sort().join() || check(p).pass[0].move !== found.pass[0].move)) continue;
  sure[kind].push(p);
}
console.log(`${sure.threat.length} threats, ${sure.quiet.length} quiet positions`);

// ── 4. Pick ─────────────────────────────────────────────────────────────────

/** Adds one at a time whatever brings the counts closest to what is wanted. `traits` gives keys, `goal` the share each should have. */
function pickLike(list, count, traits, goal) {
  const left = list.map((p) => ({ p, has: traits(p) }));
  const counts = {};
  const out = [];
  const off = (key, more) => Math.abs((counts[key] ?? 0) + more - (goal[key] ?? 0) * (out.length + 1));
  while (out.length < count && left.length > 0) {
    let best = 0, least = Infinity;
    for (const [i, { has }] of left.entries()) {
      const miss = has.reduce((sum, key) => sum + off(key, 1) - off(key, 0), 0);
      if (miss < least - 1e-9) [best, least] = [i, miss];
    }
    const [{ p, has }] = left.splice(best, 1);
    for (const key of has) counts[key] = (counts[key] ?? 0) + 1;
    out.push(p);
  }
  return out;
}

const threatLine = (p) => payoff(passed(p.fen), confirm(p).pass[0]);
/**
 * What a threat trains: the tactic, the way to stop it and the piece that does, in an even mix. The rating says how hard
 * the punishment in the game was to see, so it fits best when that began with the threat: those are preferred.
 */
function lesson(p) {
  const { here, pass } = confirm(p);
  const move = here[0].move;
  return [
    `tag ${threatTag(passed(p.fen), pass[0], p)}`, `way ${wayOf(p.fen, threatLine(p), move)}`, `piece ${new Chess(p.fen).get(move.slice(0, 2)).type}`,
    `rating ${pass[0].move === p.moves[1] ? "fits" : "is about something else"}`,
  ];
}
function evenly(list) {
  const goal = {};
  for (const sort of ["tag", "way", "piece"]) {
    const keys = [...new Set(list.flatMap(lesson).filter((k) => k.startsWith(sort)))];
    for (const key of keys) goal[key] = 1 / keys.length;
  }
  return { ...goal, "rating fits": 1 };
}

/** How a position looks before anything is known about it. */
const appearance = (p) => Object.entries(looks(p.fen)).map(([k, v]) => `${k} ${v}`);
function likeThese(list) {
  const goal = {};
  for (const key of list.flatMap(appearance)) goal[key] = (goal[key] ?? 0) + 1 / list.length;
  return goal;
}

const taken = new Set(maybe.map((p) => p.id));
/** A normal puzzle, from where the player moves. */
const toSolve = (p) => ({ ...p, fen: after(p.fen, p.moves[0]), solution: p.moves.slice(1) });
const picked = { threat: [], quiet: [], win: [] };
for (let band = FROM; band < TO; band += 100) {
  const wanted = WANTED(band);
  const threats = sure.threat.filter((p) => bandOf(p) === band);
  const quiet = sure.quiet.filter((p) => bandOf(p) === band);
  const mine = pickLike(threats, wanted.threat, lesson, evenly(threats));
  const goal = likeThese(mine);
  // Solvers are mostly behind, because the mistake before was often a capture. So the wins are chosen by their looks first.
  const normal = all.filter((p) => bandOf(p) === band && !taken.has(p.id)).map(toSolve).filter((p) => askable(p.fen));
  const tries = pickLike(normal, 6 * wanted.win, appearance, goal);
  const win = await run("win", tries, (engine, p) => look(engine, p.fen, 15, 2));
  const wins = tries.filter((p) => !winProblem({ ...p, ...win(p) }));
  const found = { threat: mine, quiet: pickLike(quiet, wanted.quiet, appearance, goal), win: pickLike(wins, wanted.win, appearance, goal) };
  console.log(band, `threat ${mine.length} of ${threats.length}, quiet ${found.quiet.length} of ${quiet.length}, win ${found.win.length} of ${wins.length}`);
  for (const kind in found) picked[kind].push(...found[kind]);
}

// ── The files ───────────────────────────────────────────────────────────────

const LINE = 6;
const percent = (chance) => Math.round(chance);
const rows = {
  threat: (p) => {
    const { here, pass } = confirm(p);
    return [
      p.id, p.fen, p.rating, threatTag(passed(p.fen), pass[0], p), threatLine(p).join(" "), holds(confirm(p)).join(" "), here[0].pv.slice(1, LINE).join(" "),
      percent(chanceOf(here[0])), percent(100 - chanceOf(pass[0])), p.mistake, p.moves.slice(1).join(" "),
    ];
  },
  quiet: (p) => [p.id, p.fen, p.rating, confirm(p).here[0].pv.slice(0, LINE).join(" "), percent(chanceOf(confirm(p).here[0])), p.mistake, p.moves.slice(1).join(" ")],
  win: (p) => [p.id, p.fen, p.rating, tellingTag(p.tags), p.solution.join(" ")],
};
mkdirSync(opt.out, { recursive: true });
for (const kind in rows) {
  const list = picked[kind].sort((a, b) => a.rating - b.rating || order(a.id) - order(b.id)).map(rows[kind]);
  writeFileSync(`${opt.out}/${kind}.json`, `[\n${list.map((r) => JSON.stringify(r)).join(",\n")}\n]\n`);
}
