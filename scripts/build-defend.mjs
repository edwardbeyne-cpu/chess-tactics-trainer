#!/usr/bin/env node
/**
 * Makes the positions for Defend: public/defend/threat.json, quiet.json and win.json.
 *
 *   node scripts/build-defend.mjs --work <folder>               everything: about 3 hours with 4 engines
 *   node scripts/build-defend.mjs --work <folder> --engines 2
 *   node scripts/build-defend.mjs --work <folder> --pick        only choose again from what is in the folder
 *
 * It can be stopped at any time. What the engine found is kept in the work
 * folder, and the next run goes on from there. The rules (defend-rules.mjs) are
 * applied afterwards, so changing one only costs the positions that were never
 * looked at closely before.
 *
 * Where they come from: a Lichess puzzle starts with a mistake from a real
 * game, and its solution punishes that. One move earlier, seen from the side
 * about to go wrong, it is a position to defend if something was threatened
 * already, and a quiet one if a natural move lost out of nothing.
 *
 *   1. scan     every puzzle, quickly (depth 10), to drop what is clearly neither
 *   2. check    the rest (depth 15), with the real rules
 *   3. confirm  what is left (depth 18). The rules have to hold both times, with the same threat and the same
 *               right moves. Otherwise the answer depends on how long the engine looks.
 *   4. pick     a set for every 100 rating points
 *   5. refute   what happens if the opponent goes on with the threat after the right move. The best line rarely shows
 *               that, because a good opponent gives up on the threat.
 *
 * Whether something is threatened is measured by passing: the opponent moves
 * twice. The rules are strict because a player is told "wrong" on the strength
 * of them. One threat stands out, and it wins material or mates within three
 * moves, so there is something to see. Few moves stop it, with a clear gap to
 * the next one. The right move doesn't win anything: that is a position to win.
 *
 * "What's going on here?" mixes the three kinds, so nothing but the chess may
 * tell them apart. None is a check, which is always something to stop. The
 * quiet ones and the wins are picked to look like the threats: side to move,
 * pieces on the board, material, move number, queens and number of legal moves.
 * Material is the one thing that can't be evened out (see toSolve below).
 *
 * The files are rows without names, moves are UCI, chances are the player's in percent:
 *   threat  id, fen, rating, tag, threat, good, best, chance, passed, mistake, punish, tried
 *           threat: the opponent's line after a pass, up to where it pays off.
 *           good: every move that holds, best first. best: how it goes on after the first of them.
 *           tag: the drill type of the threat, or "" when it has no name.
 *           tried: the threat played all the same after the first of good, and how it fails. "" when that move makes it
 *           impossible, or when best shows it.
 *   quiet   id, fen, rating, best, chance, mistake, punish   (best starts with the best move)
 *   win     id, fen, rating, tag, solution
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Chess } from "chess.js";
import { Engine } from "./defend-engine.mjs";
import { after, ahead, chanceOf, legalMoves, looks, LOOSE, passed, payoff, quietProblem, refuted, RULES, tacticTag, threatProblem, wayOf, winProblem, winTag, withQueens } from "./defend-rules.mjs";

const DRILLS = fileURLToPath(new URL("../public/drills/", import.meta.url));
const OUT = fileURLToPath(new URL("../public/defend/", import.meta.url));
const { values: opt } = parseArgs({
  options: { work: { type: "string" }, engines: { type: "string", default: "4" }, pick: { type: "boolean", default: false }, out: { type: "string", default: OUT } },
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

/** Those of the drills first, then those the training sets are made from: the drills alone don't give enough. */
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
  const key = (p) => p.key ?? p.id;
  const todo = opt.pick ? [] : list.filter((p) => !done.has(key(p)));
  const started = Date.now();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(Number(opt.engines), todo.length) }, async () => {
    const engine = await Engine.start();
    while (next < todo.length) {
      const p = todo[next++];
      const found = { id: key(p), ...(await work(engine, p)) };
      done.set(found.id, found);
      appendFileSync(`${opt.work}/${name}.jsonl`, `\n${JSON.stringify(found)}`);
      if (next % 200 === 0) console.log(`${name}: ${next} of ${todo.length}, ${Math.round((Date.now() - started) / 60_000)} min`);
    }
    engine.stop();
  }));
  return (p) => done.get(key(p)) ?? {};
}

const askable = (fen) => passed(fen) !== null && legalMoves(fen) >= RULES.fewest;
const look = async (engine, fen, depth, count) => ({ here: await engine.search(fen, { depth, count }), pass: await engine.search(passed(fen), { depth, count: 3 }) });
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

// ── 2. Check ────────────────────────────────────────────────────────────────

const check = await run("check", maybe, async (engine, p) => ({ ...(await look(engine, p.fen, 15, 7)), slip: await slip(engine, p, 13) }));
const likely = maybe.filter((p) => kindOf(p, check(p), RULES));
console.log(`${likely.length} to confirm`);

// ── 3. Confirm ──────────────────────────────────────────────────────────────

/** The moves that hold, best first. */
const holds = (found) => found.here.filter((l) => chanceOf(l) >= chanceOf(found.here[0]) - RULES.hold).map((l) => l.move);
/** Only as many moves as the rules need: these searches take most of the time. */
const confirm = await run("confirm", likely, async (engine, p) => {
  const before = check(p);
  const quiet = kindOf(p, before, RULES) === "quiet";
  return {
    here: await engine.search(p.fen, { depth: 18, count: quiet ? 2 : holds(before).length + 1 }),
    pass: await engine.search(passed(p.fen), { depth: 17, count: 2 }),
    slip: await slip(engine, p, 15),
    ...(quiet && { every: await engine.search(p.fen, { depth: 12, count: 218, plies: 1 }) }),
  };
});
/** Short games and pawn endings repeat themselves: a board that was there before is not a new position. */
const boards = new Set();
const isNew = (p) => boards.size < boards.add(p.fen.split(" ").slice(0, 2).join(" ")).size;
const sure = { threat: [], quiet: [] };
for (const p of likely) {
  const kind = kindOf(p, check(p), RULES);
  const found = confirm(p);
  if (kind !== kindOf(p, found, RULES)) continue;
  if (kind === "threat" && (holds(check(p)).sort().join() !== holds(found).sort().join() || check(p).pass[0].move !== found.pass[0].move)) continue;
  if (isNew(p)) sure[kind].push(p);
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

const threatLine = (p) => withQueens(passed(p.fen), payoff(passed(p.fen), confirm(p).pass[0]));
/**
 * What a threat trains: the tactic, the way to stop it and the piece that does, in an even mix. The rating says how hard
 * the punishment in the game was to see, so it fits best when that began with the threat: those are preferred.
 */
function lesson(p) {
  const { here, pass } = confirm(p);
  const move = here[0].move;
  return [
    `tag ${tacticTag(passed(p.fen), pass[0], p)}`, `way ${wayOf(p.fen, threatLine(p), move)}`, `piece ${new Chess(p.fen).get(move.slice(0, 2)).type}`,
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

/** How a position looks before anything is known about it. Material counts three times: it is the first thing players count. */
const appearance = (p) => Object.entries(looks(p.fen)).flatMap(([k, v]) => Array(k === "ahead" ? 3 : 1).fill(`${k} ${v}`));
function likeThese(list) {
  const goal = {};
  for (const key of list.flatMap(appearance)) goal[key] = (goal[key] ?? 0) + 1 / list.length;
  return goal;
}

const used = new Set([...sure.threat, ...sure.quiet].map((p) => p.id));
/**
 * A normal puzzle, from where the player moves. Lichess has none in which that
 * side is ahead at the start, and most often it is behind. The other two kinds
 * are the reverse. So counting material would be enough to tell them apart.
 * That is why only puzzles that start level are used, and those that have the
 * player ahead after the first two moves of the solution, with more to win.
 */
function toSolve(p) {
  const start = after(p.fen, p.moves[0]);
  const later = p.moves.length > 3 ? after(after(start, p.moves[1]), p.moves[2]) : null;
  return later && ahead(later) > 0 ? { ...p, key: `${p.id} later`, fen: later, solution: p.moves.slice(3) } : { ...p, fen: start, solution: p.moves.slice(1) };
}
const picked = { threat: [], quiet: [], win: [] };
let win;
for (let band = FROM; band < TO; band += 100) {
  const wanted = WANTED(band);
  const threats = sure.threat.filter((p) => bandOf(p) === band);
  const quiet = sure.quiet.filter((p) => bandOf(p) === band);
  const found = { threat: pickLike(threats, wanted.threat, lesson, evenly(threats)) };
  found.quiet = pickLike(quiet, wanted.quiet, appearance, likeThese(found.threat));
  // The engine only looks at wins that could be picked.
  const goal = likeThese([...found.threat, ...found.quiet]);
  const normal = all.filter((p) => bandOf(p) === band && !used.has(p.id)).map(toSolve).filter((p) => ahead(p.fen) >= 0 && askable(p.fen) && isNew(p));
  const candidates = pickLike(normal, 5 * wanted.win, appearance, goal);
  win = await run("win", candidates, (engine, p) => look(engine, p.fen, 15, 2));
  const wins = candidates.filter((p) => !winProblem({ ...p, ...win(p) }));
  found.win = pickLike(wins, wanted.win, appearance, goal);
  console.log(band, `threat ${found.threat.length} of ${threats.length}, quiet ${found.quiet.length} of ${quiet.length}, win ${found.win.length} of ${wins.length}`);
  for (const kind in found) picked[kind].push(...found[kind]);
}

// ── 5. Refute ───────────────────────────────────────────────────────────────

/** The right move and the threat are part of the key: when a rule changes them, it is another question. */
const tries = picked.threat.map((p) => ({ p, key: [p.id, confirm(p).here[0].move, ...threatLine(p)].join(" ") }));
const refute = await run("refute", tries, async (engine, { p }) => ({
  line: await refuted(p.fen, confirm(p).here[0].move, threatLine(p), async (fen) => (await engine.search(fen, { depth: 16 }))[0]),
}));
const tried = new Map(tries.map((t) => [t.p.id, refute(t).line ?? []]));
console.log(`${[...tried.values()].filter((line) => line.length > 0).length} threats can be tried after the right move`);

// ── The files ───────────────────────────────────────────────────────────────

const LINE = 6;
const percent = (chance) => Math.round(chance);
const rows = {
  threat: (p) => {
    const { here, pass } = confirm(p);
    const best = withQueens(p.fen, here[0].pv.slice(0, LINE));
    const good = [...new Set([best[0], ...holds(confirm(p)).flatMap((uci) => withQueens(p.fen, [uci]))])];
    const again = withQueens(after(p.fen, best[0]), tried.get(p.id)).join(" ");
    return [
      p.id, p.fen, p.rating, tacticTag(passed(p.fen), pass[0], p), threatLine(p).join(" "), good.join(" "), best.slice(1).join(" "),
      percent(chanceOf(here[0])), percent(100 - chanceOf(pass[0])), p.mistake, p.moves.slice(1).join(" "), best.slice(1).join(" ").startsWith(again) ? "" : again,
    ];
  },
  quiet: (p) => [p.id, p.fen, p.rating, confirm(p).here[0].pv.slice(0, LINE).join(" "), percent(chanceOf(confirm(p).here[0])), p.mistake, p.moves.slice(1).join(" ")],
  // The tags belong to the whole puzzle, so they don't fit one that starts later.
  win: (p) => [p.id, p.fen, p.rating, p.key ? tacticTag(p.fen, win(p).here[0]) : winTag(p.tags, p.fen, p.solution[0]), p.solution.join(" ")],
};
mkdirSync(opt.out, { recursive: true });
for (const kind in rows) {
  const list = picked[kind].sort((a, b) => a.rating - b.rating || order(a.id) - order(b.id)).map(rows[kind]);
  writeFileSync(`${opt.out}/${kind}.json`, `[\n${list.map((r) => JSON.stringify(r)).join(",\n")}\n]\n`);
}
