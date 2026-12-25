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
  const captures = c.attackers(square, c.turn()).flatMap((from) => c.moves({ square: from, verbose: true })).filter((m) => m.to === square && m.captured);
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
  for (const uci of pv) {
    const m = play(c, uci);
    if (!m) break;
    const net = m.captured || m.promotion ? takes(c, m.to) : 0; // a new queen can be taken too
    gains.push(material(c, us) - start + (c.turn() === us ? net : -net));
  }
  let at = gains.length;
  while (at > 0 && gains[at - 1] >= enough) at--;
  return { gain: gains.at(-1) ?? 0, at: at + 1 };
}

/** What a move wins at once by capturing, whatever happens after that. */
export function grabs(fen, uci) {
  const c = new Chess(fen);
  const m = play(c, uci);
  return m?.captured ? WORTH[m.captured] - takes(c, m.to) : 0;
}

export const legalMoves = (fen) => new Chess(fen).moves().length;
const menOn = (fen) => fen.split(" ")[0].match(/[a-z]/gi).length;
/** Promoting to a rook instead of a queen is not another idea. */
const squares = (uci) => uci.slice(0, 4);
const mates = (line) => line.mate !== null && line.mate > 0;

// ── Rules ───────────────────────────────────────────────────────────────────

export const RULES = {
  /** Still a game after the right move: not lost, and not simply won. */
  chance: [30, 80],
  /** What ignoring the threat costs, in points of win chance. */
  threatCosts: 20,
  /**
   * There has to be one thing to see. Another move of the opponent costs at most this share of it, or it is just as
   * strong (see `asStrong`) and then the app takes it for an answer. In between, a player would be told off for a fair answer.
   */
  otherThreat: 0.55,
  /** The threat pays off within this many half moves. Longer mates than `mateIn` are nothing a player sees coming. */
  pays: 5,
  mateIn: 3,
  /**
   * A move holds when it is this close to the best. At most `holdMax` do, and one in four of all moves. The next one is `gap`
   * worse than the best and `step` worse than the last that holds.
   */
  hold: 8,
  holdMax: 4,
  holdShare: 0.25,
  /** With fewer moves than this there is not much to choose. */
  fewest: 8,
  /**
   * With this few pieces on the board and only one move that holds, the rating is wrong. It says how hard it was to
   * punish the mistake one move later, which is easy there. Finding the only defense is not.
   */
  fewMen: 7,
  gap: 16,
  step: 10,
  /** The right move wins no more material than this, or it would be a position to win. */
  gain: 0,
  /** Quiet: passing costs next to nothing, and many moves are fine. */
  quietPass: 8,
  /** Well ahead counts here too. If it didn't, being ahead would mean that there is a threat. */
  quietChance: [30, 92],
  quietHold: 8,
  quietFine: 6,
  /** Quiet: moves between fine and clearly bad, as a share of all. Calling those right or wrong would be unfair. */
  quietGray: 0.15,
  /** The mistake of the real game costs at least this. */
  mistake: 20,
};

/** Loose enough for the quick search, which sees less. */
export const LOOSE = {
  ...RULES, fewMen: 0, chance: [25, 84], threatCosts: 16, otherThreat: 1, pays: 7, hold: 9, holdMax: 5, holdShare: 0.34, gap: 13, step: 5, gain: 1,
  quietPass: 11, quietChance: [25, 94], quietHold: 10, quietFine: 5, mistake: 15,
};

/** Whether a threat costs so nearly as much as the worst one that lib/defend.ts takes it for an answer too, with a little to spare. */
const asStrong = (cost, worst) => cost >= worst - Math.max(5, Math.min(worst / 3, worst - 20)) + 2;

/** Null when the position is a good threat to stop, or the reason why it isn't. */
export function threatProblem({ fen, here, pass, mistake }, r = RULES) {
  if (!pass?.length || here.length < 2) return "no lines";
  const best = chanceOf(here[0]);
  if (best < r.chance[0] || best > r.chance[1]) return "not a game";
  const costs = best - (100 - chanceOf(pass[0]));
  if (costs < r.threatCosts) return "no threat";
  const rivals = pass.filter((l) => squares(l.move) !== squares(pass[0].move)).map((l) => best - (100 - chanceOf(l))).filter((cost) => cost > r.otherThreat * costs);
  if (rivals.length > 1 || (rivals[0] && !asStrong(rivals[0], costs))) return "two threats";
  const good = here.filter((l) => chanceOf(l) >= best - r.hold);
  if (good.length > r.holdMax) return "many moves hold";
  if (here[good.length] && chanceOf(here[good.length]) > Math.min(best - r.gap, chanceOf(good.at(-1)) - r.step)) return "a slope";
  const legal = legalMoves(fen);
  if (legal < r.fewest) return "hardly a choice";
  if (good.length === 1 && menOn(fen) <= r.fewMen) return "harder than its rating";
  if (good.length > r.holdShare * legal || (good.length === here.length && legal > here.length)) return "many moves hold";
  const won = wins(passed(fen), pass[0].pv);
  if (mates(pass[0]) ? pass[0].mate > r.mateIn : won.gain < 2 || won.at > r.pays) return "nothing to see";
  // Also when it is lost again elsewhere: a player who takes a loose piece rightly says "I can win something".
  if (wins(fen, here[0].pv).gain > r.gain || good.some((l) => grabs(fen, l.move) >= 2)) return "wins something";
  if (good.some((l) => l.move === mistake)) return "the mistake holds";
  return null;
}

/** The same for a position in which nothing is going on. `every` has all moves, when that was looked at. */
export function quietProblem({ fen, here, pass, every }, r = RULES) {
  if (!pass?.length) return "no lines";
  const best = chanceOf(here[0]);
  if (best < r.quietChance[0] || best > r.quietChance[1]) return "not a game";
  if (best - (100 - chanceOf(pass[0])) > r.quietPass) return "a threat";
  const moves = every ?? here;
  if (moves.filter((l) => chanceOf(l) >= chanceOf(moves[0]) - r.quietHold).length < r.quietFine) return "few moves are fine";
  const nul = passed(fen);
  if (pass.some((l) => mates(l) || wins(nul, l.pv, 1).gain > 0 || grabs(nul, l.move) > 0)) return "a threat";
  if (legalMoves(fen) < r.fewest) return "hardly a choice";
  if (here.slice(0, 3).some((l) => wins(fen, l.pv, 1).gain > 0 || grabs(fen, l.move) > 0)) return "wins something";
  if (every && every.filter((l) => chanceOf(l) < chanceOf(every[0]) - 10 && chanceOf(l) > chanceOf(every[0]) - 17).length > r.quietGray * every.length) return "a slope";
  return null;
}

/** For a normal puzzle: one winning move, and nothing of the opponent's to worry about first. `fen` is where the player moves. */
export function winProblem({ fen, here, pass, solution }) {
  if (!here?.length || !pass?.length) return "no lines";
  if (here[0].move !== solution[0]) return "another best move";
  if (chanceOf(here[0]) < 75) return "not winning";
  if (here[1] && chanceOf(here[1]) > chanceOf(here[0]) - 20) return "two ways to win";
  if (!mates(here[0]) && wins(fen, here[0].pv).gain < 2) return "nothing to see";
  const nul = passed(fen);
  if (pass.some((l) => mates(l) || wins(nul, l.pv).gain >= 2)) return "a threat too";
  return null;
}

// ── What is stored ──────────────────────────────────────────────────────────

/** The threat up to where it has paid off, trades finished, so that the line shows that and nothing else. */
export function payoff(fen, line) {
  if (mates(line)) return line.pv.slice(0, 2 * line.mate - 1);
  const c = new Chess(fen);
  const moves = line.pv.map((uci) => play(c, uci)).filter(Boolean);
  let end = Math.min(wins(fen, line.pv).at, moves.length);
  if (end % 2 === 0 && end < moves.length) end++; // the opponent has the last word
  return line.pv.slice(0, settled(moves, end));
}

/** Where a line of `end` moves really ends, when a trade is still going on there. */
function settled(moves, end) {
  while ((moves[end - 1].captured || moves[end - 1].promotion) && moves[end]?.captured && moves[end].to === moves[end - 1].to) end++;
  return end;
}

/**
 * The engine sometimes makes a rook where a queen is just as good, or a knight that is taken at once. Nobody plays that,
 * and the board always makes a queen. A queen does all that a rook or bishop does, so only a stalemate speaks against it.
 */
export function withQueens(fen, line) {
  const c = new Chess(fen);
  const out = [];
  for (const [i, uci] of line.entries()) {
    const any = /[rb]$/.test(uci.slice(4)) || (uci[4] === "n" && line[i + 1]?.slice(2, 4) === uci.slice(2, 4));
    const queen = any ? `${uci.slice(0, 4)}q` : uci;
    const best = new Chess(c.fen());
    play(best, queen);
    const move = best.isStalemate() ? uci : queen;
    if (!play(c, move)) return line; // the rest was about the other piece
    out.push(move);
  }
  return out;
}

/**
 * What happens when the opponent goes on with the threat although `move` was played: the threat again, as far as that
 * is still the same move, against the best answers. `best` asks the engine for the best line. Empty when the threat is
 * gone, or when the board doesn't show in time that it wins nothing.
 */
export async function refuted(fen, move, threat, best) {
  const planned = new Chess(passed(fen));
  const c = new Chess(after(fen, move));
  const start = c.fen();
  let line = [];
  let rest = [];
  for (let i = 0; i < threat.length; i += 2) {
    const was = play(planned, threat[i]);
    const now = play(c, threat[i]);
    if (!now) break;
    if (now.captured !== was.captured || now.piece !== was.piece || c.isGameOver()) { c.undo(); break; }
    const [answer, ...more] = (await best(c.fen())).pv;
    play(c, answer);
    line = [...line, threat[i], answer];
    rest = more;
    if (answer !== threat[i + 1] || !play(planned, answer)) break;
  }
  if (line.length === 0) return [];
  const all = [...line, ...rest];
  const d = new Chess(start);
  const them = d.turn();
  const had = material(d, them);
  const moves = [];
  const gains = []; // what the opponent has won after each move, as a player counts it on the board
  for (const uci of all) {
    moves.push(play(d, uci));
    gains.push(material(d, them) - had);
  }
  for (let end = settled(moves, line.length); end <= Math.min(all.length, line.length + 4); end = settled(moves, end + 1)) {
    if (gains[end - 1] < 2 && wins(start, all.slice(0, end)).gain < 2) return all.slice(0, end);
    if (end === all.length) break;
  }
  return [];
}

/** Lichess tags that name one clear idea, the most telling first. The others say little about a single move. */
const TELLING = [
  "smotheredMate", "backRankMate", "doubleCheck", "discoveredCheck", "fork", "skewer", "pin", "discoveredAttack", "trappedPiece", "xRayAttack",
  "interference", "intermezzo", "deflection", "attraction", "capturingDefender", "clearance", "advancedPawn", "hangingPiece",
  "mateIn1", "mateIn2", "mateIn3", "sacrifice", "exposedKing", "kingsideAttack", "queensideAttack", "quietMove", "zugzwang", "defensiveMove",
];
export const tellingTag = (tags) => TELLING.find((t) => tags.includes(t)) ?? "";

/** The same for a puzzle that starts with `uci`. "Quiet move" can belong to a later move, and then it explains nothing here. */
export function winTag(tags, fen, uci) {
  const c = new Chess(fen);
  const loud = play(c, uci)?.captured || c.inCheck();
  return tellingTag(loud ? tags.filter((t) => t !== "quietMove") : tags);
}

const DRILL_OF = {
  "Fork": "fork", "Pin": "pin", "Skewer": "skewer", "Discovered Attacks": "discoveredAttack", "Discovered Checks": "discoveredCheck",
  "Back Rank Mates": "backRankMate", "Smothered Mates": "smotheredMate", "Promotion": "advancedPawn",
};

/** Whether a line ends with a rook or queen giving mate from afar along the first rank, to a king behind its own pawns. */
function backRank(fen, pv) {
  const c = new Chess(fen);
  let last = null;
  for (const uci of pv) last = play(c, uci) ?? last;
  if (!c.isCheckmate() || !"rq".includes(last.promotion ?? last.piece)) return false;
  const us = c.turn();
  const king = c.findPiece({ type: "k", color: us })[0];
  if (king[1] !== (us === "w" ? "1" : "8") || last.to[1] !== king[1] || Math.abs(last.to.charCodeAt(0) - king.charCodeAt(0)) < 2) return false;
  const ahead = [-1, 0, 1].map((d) => String.fromCharCode(king.charCodeAt(0) + d) + (us === "w" ? "2" : "7"));
  return ahead.filter((at) => { const p = c.get(at); return p?.type === "p" && p.color === us; }).length >= 2;
}

/** Tags that say what a line does. The rest ("kingside attack", "quiet move") would only explain the puzzle as a whole. */
const NAMES_A_THREAT = new Set(["smotheredMate", "doubleCheck", "discoveredCheck", "fork", "skewer", "pin", "discoveredAttack", "trappedPiece", "xRayAttack", "interference", "deflection", "attraction", "capturingDefender", "clearance", "advancedPawn", "hangingPiece"]);

/**
 * The drill type of what a line does, or empty when there is no safe name for
 * it: a wrong name teaches something wrong. `puzzle` is what happened in the
 * game. When that began the same way, only its tags count.
 */
export function tacticTag(fen, line, puzzle = null) {
  const pv = payoff(fen, line);
  if (mates(line)) {
    const smothered = tacticIn(fen, pv, line.mate) === "Smothered Mates";
    return smothered ? "smotheredMate" : backRank(fen, pv) ? "backRankMate" : `mateIn${line.mate}`;
  }
  const c = new Chess(fen);
  const m = play(c, pv[0]);
  const free = m.captured && WORTH[m.captured] >= 3 && takes(c, m.to) === 0;
  const name = DRILL_OF[tacticIn(fen, line.pv, line.mate)] ?? "";
  if (puzzle?.moves.slice(1, 4).every((uci, i) => uci === line.pv[i])) {
    const tags = puzzle.tags.filter((t) => NAMES_A_THREAT.has(t));
    return tags.includes(name) ? name : free ? "hangingPiece" : tellingTag(tags);
  }
  return free ? "hangingPiece" : m.captured && m.captured !== "p" ? "" : name;
}

// ── Variety and balance ─────────────────────────────────────────────────────

/** How a move stops a threat. A rough sorting, only used to pick a mix. */
export function wayOf(fen, threat, uci) {
  const c = new Chess(fen);
  const m = play(c, uci);
  const line = new Chess(passed(fen));
  const theirs = threat.map((u) => play(line, u)).filter((x) => x && x.color !== m.color);
  if (m.captured && theirs.some((x) => x.from === m.to)) return "takes the attacker";
  if (theirs.some((x) => x.captured && x.to === m.from) || (m.piece === "k" && threat.length > 1)) return "moves away";
  if (c.inCheck()) return "counter-threat";
  const between = (x) => {
    const df = Math.sign(x.to.charCodeAt(0) - x.from.charCodeAt(0)), dr = Math.sign(x.to[1] - x.from[1]);
    for (let f = x.from.charCodeAt(0) + df, r = Number(x.from[1]) + dr; f >= 97 && f <= 104 && r >= 1 && r <= 8; f += df, r += dr) {
      const at = String.fromCharCode(f) + r;
      if (at === m.to) return true;
      if (at === x.to) return false;
    }
    return false;
  };
  if (theirs.some((x) => "brq".includes(x.piece) && between(x))) return "blocks";
  const us = m.color;
  const old = new Chess(fen);
  if (theirs.some((x) => c.attackers(x.to, us).length > old.attackers(x.to, us).length)) return "guards";
  return m.piece === "k" ? "moves away" : "other";
}

/** Material, from the side of the player. */
export function ahead(fen) {
  const c = new Chess(fen);
  return material(c, c.turn());
}

/** What could give away the kind of a position before the chess does. */
export function looks(fen) {
  const c = new Chess(fen);
  const pieces = c.board().flat().filter(Boolean);
  const bucket = (n, edges) => edges.filter((e) => n >= e).length;
  return {
    side: c.turn(),
    men: bucket(pieces.length, [9, 14, 19, 24, 28]),
    ahead: bucket(ahead(fen), [-3, -2, -1, 0, 1, 2, 3, 5]),
    move: bucket(c.moveNumber(), [10, 16, 22, 28, 36, 46]),
    queens: pieces.filter((p) => p.type === "q").length,
    choice: bucket(legalMoves(fen), [12, 22, 32, 42]),
  };
}
