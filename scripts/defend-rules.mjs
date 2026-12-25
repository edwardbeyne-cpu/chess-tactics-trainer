/**
 * What makes a position worth asking about, for scripts/build-defend.mjs.
 * Plain logic on engine lines ({ move, cp, mate, pv }), so that the rules can
 * be changed without asking the engine again.
 */

import { Chess } from "chess.js";
import { tacticIn, winChance } from "./defend-app.mjs";

const WORTH = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

export const chanceOf = (line) => winChance({ score: line.cp, mate: line.mate });
const other = (color) => (color === "w" ? "b" : "w");

export function play(c, uci) {
  try {
    return c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    return null;
  }
}

export function after(fen, uci) {
  const c = new Chess(fen);
  return play(c, uci) ? c.fen() : null;
}

/** The same position with the opponent to move, or null when that isn't possible (in check, or the game would be over). */
export function passed(fen) {
  if (new Chess(fen).inCheck()) return null;
  const f = fen.split(" ");
  f[1] = other(f[1]);
  f[3] = "-";
  try {
    return new Chess(f.join(" ")).isGameOver() ? null : f.join(" ");
  } catch {
    return null;
  }
}

export function material(c, color) {
  let sum = 0;
  for (const row of c.board()) for (const p of row) if (p) sum += p.color === color ? WORTH[p.type] : -WORTH[p.type];
  return sum;
}

/** What the side to move nets by taking on `square`, with both sides taking back only while it pays. */
function takes(c, square) {
  const captures = c.moves({ verbose: true }).filter((m) => m.to === square && m.captured);
  if (captures.length === 0) return 0;
  const m = captures.reduce((a, b) => (WORTH[b.piece] < WORTH[a.piece] ? b : a));
  c.move(m);
  const net = WORTH[m.captured] - takes(c, square);
  c.undo();
  return Math.max(0, net);
}

/**
 * What a line wins for the side that starts it, after each of its moves, with
 * a trade in progress settled. `at` is the first half move (from 1) after which
 * the win is on the board and stays there.
 */
export function wins(fen, pv, enough = 2) {
  const c = new Chess(fen);
  const us = c.turn();
  const start = material(c, us);
  const gains = [];
  let promotes = false;
  for (const uci of pv) {
    const m = play(c, uci);
    if (!m) break;
    if (m.promotion && m.color === us) promotes = true;
    const net = m.captured ? takes(c, m.to) : 0;
    gains.push(material(c, us) - start + (c.turn() === us ? net : -net));
    if (c.isGameOver()) break;
  }
  let at = gains.length;
  while (at > 0 && gains[at - 1] >= enough) at--;
  return { gain: gains.at(-1) ?? 0, at: at + 1, promotes, mates: c.isCheckmate() && c.turn() !== us };
}

export const legalMoves = (fen) => new Chess(fen).moves({ verbose: true }).map((m) => m.lan);
/** Promoting to a rook instead of a queen is not another idea. */
const squares = (uci) => uci.slice(0, 4);

export const RULES = {
  /** Still a game after the right move, and not simply won. */
  chance: [35, 70],
  /** What ignoring the threat costs, in points of win chance. */
  threatCosts: 25,
  /** Any other move of the opponent may cost at most this share of it, so that there is one thing to see. */
  otherThreat: 0.6,
  /** A move holds when it is this close to the best. At most `holdMax` do, and the next one is `gap` worse. */
  hold: 8,
  holdMax: 4,
  gap: 20,
  /** Quiet: passing costs next to nothing, and this many moves are fine. */
  quietPass: 8,
  quietHold: 7,
  quietFine: 6,
  quietChance: [35, 66],
  /** The mistake of the real game costs at least this. */
  mistake: 20,
};

/** Loose enough for the quick search, which sees less. */
export const LOOSE = {
  ...RULES, chance: [28, 78], threatCosts: 18, otherThreat: 0.8, hold: 9, holdMax: 5, gap: 13,
  quietPass: 11, quietHold: 10, quietFine: 5, quietChance: [32, 70], mistake: 15,
};

const DRILL_OF = {
  "Fork": "fork", "Pin": "pin", "Skewer": "skewer", "Discovered Attacks": "discoveredAttack", "Discovered Checks": "discoveredCheck",
  "Back Rank Mates": "backRankMate", "Smothered Mates": "smotheredMate", "Promotion": "advancedPawn",
};

/** The name of the tactic in a line, as in the drills. Empty when there is no name for it. */
export function tagOf(fen, line) {
  const name = tacticIn(fen, line.pv, line.mate);
  if (name === "Checkmates") return line.mate <= 3 ? `mateIn${line.mate}` : "";
  if (name) return DRILL_OF[name] ?? "";
  const c = new Chess(fen);
  const m = play(c, line.pv[0]);
  return m?.captured && WORTH[m.captured] - takes(c, m.to) >= 2 ? "hangingPiece" : "";
}

/** Null when the position is a good threat to stop, or the reason why it isn't. */
export function threatProblem(p, r = RULES) {
  const { fen, here, pass } = p;
  if (!pass?.length || here.length < 2) return "no lines";
  const best = chanceOf(here[0]);
  if (best < r.chance[0] || best > r.chance[1]) return "not a game";
  const left = 100 - chanceOf(pass[0]);
  const costs = best - left;
  if (costs < r.threatCosts) return "no threat";
  const nul = passed(fen);
  const mate = pass[0].mate !== null && pass[0].mate > 0;
  const won = wins(nul, pass[0].pv);
  if (mate ? pass[0].mate > 3 : won.gain < 2 || won.at > 5) return "nothing to see";
  const rival = pass.find((l) => squares(l.move) !== squares(pass[0].move));
  if (rival && best - (100 - chanceOf(rival)) > r.otherThreat * costs) return "two threats";
  const good = here.filter((l) => chanceOf(l) >= best - r.hold);
  if (good.length > r.holdMax) return "many moves hold";
  const next = here[good.length];
  if (next && chanceOf(next) > best - r.gap) return "a slope";
  if (!next && legalMoves(fen).length > here.length) return "many moves hold";
  if (wins(fen, here[0].pv).gain > 1) return "wins something";
  if (good.some((l) => l.move === p.mistake)) return "the mistake holds";
  return null;
}

export function quietProblem(p, r = RULES) {
  const { fen, here, pass } = p;
  if (!pass?.length || here.length < r.quietFine) return "no lines";
  const best = chanceOf(here[0]);
  if (best < r.quietChance[0] || best > r.quietChance[1]) return "not a game";
  if (best - (100 - chanceOf(pass[0])) > r.quietPass) return "a threat";
  const nul = passed(fen);
  if (pass.some((l) => wins(nul, l.pv).gain > 0 || (l.mate !== null && l.mate > 0))) return "a threat";
  if (here.filter((l) => chanceOf(l) >= best - r.quietHold).length < r.quietFine) return "few moves are fine";
  if (here.slice(0, 3).some((l) => wins(fen, l.pv).gain > 0)) return "wins something";
  return null;
}

/** For a normal puzzle: one winning move, and nothing of the opponent's to worry about first. */
export function winProblem(p) {
  const { fen, here, pass, solution } = p;
  if (!here?.length || !pass?.length) return "no lines";
  if (here[0].move !== solution[0]) return "another best move";
  if (chanceOf(here[0]) < 75) return "not winning";
  if (here[1] && chanceOf(here[1]) > chanceOf(here[0]) - 20) return "two ways to win";
  const won = wins(fen, here[0].pv);
  if (!(here[0].mate > 0) && won.gain < 2) return "nothing to see";
  const nul = passed(fen);
  if (pass.some((l) => (l.mate !== null && l.mate > 0) || wins(nul, l.pv).gain >= 2)) return "a threat too";
  return null;
}
