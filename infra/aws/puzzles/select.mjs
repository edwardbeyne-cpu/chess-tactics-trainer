/**
 * Picks the drill puzzles from the Lichess puzzle database: for every type and
 * every 100 rating points the best examples, in which that tactic is the point
 * rather than one of many.
 *
 * Columns: PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl,OpeningTags
 */
import { zstdDecompressSync } from "node:zlib";

/** Keep in step with DRILL_TYPES in lib/drills.ts; tests/drills.test.ts compares them. */
export const TYPES = [
  "fork", "pin", "skewer", "xRayAttack", "discoveredAttack", "discoveredCheck", "hangingPiece", "trappedPiece",
  "mateIn1", "mateIn2", "mateIn3", "backRankMate", "smotheredMate", "doubleCheck", "exposedKing",
  "capturingDefender", "deflection", "attraction", "interference", "clearance", "intermezzo", "sacrifice",
  "kingsideAttack", "queensideAttack", "advancedPawn", "quietMove", "defensiveMove", "zugzwang",
];
const TACTICS = new Set([...TYPES.filter((t) => !/^mateIn|Attack$/.test(t)), "xRayAttack", "discoveredAttack", "promotion", "underPromotion", "enPassant"]);

export const LOWEST = 600;
export const HIGHEST = 2600;
const BAND = 100;
const PER_BAND = 60;
/** Most quiet and defensive moves are king moves in pawn endings. Those have a type of their own: zugzwang. */
const NOT_IN_PAWN_ENDINGS = new Set(["quietMove", "defensiveMove"]);
const MAX_DEVIATION = 90; // a settled rating
const MIN_PLAYS = 300;
const MIN_POPULARITY = 80;

/** Higher is a better example of `type`. */
function quality(type, tags, solutionMoves, popularity, plays) {
  const others = tags.reduce((n, t) => n + (t !== type && TACTICS.has(t) ? 1 : 0), 0);
  return -30 * others - 6 * Math.max(0, solutionMoves - 3) + popularity / 4 + 4 * Math.min(4, Math.log10(plays));
}

export function createSelection() {
  const best = new Map(TYPES.map((t) => [t, Array.from({ length: (HIGHEST - LOWEST) / BAND }, () => [])]));
  let rows = 0;
  let fit = 0;

  function add(line) {
    // No commas inside the first eight columns.
    const [id, fen, moves, ratingText, deviation, popularity, plays, tagText] = line.split(",", 8);
    const rating = Number(ratingText);
    if (!tagText || !Number.isFinite(rating)) return; // the header, or a damaged line
    rows++;
    if (rating < LOWEST || rating >= HIGHEST || +deviation > MAX_DEVIATION || +popularity < MIN_POPULARITY || +plays < MIN_PLAYS) return;
    fit++;
    const tags = tagText.split(" ");
    const solutionMoves = moves.split(" ").length / 2;
    for (const type of tags) {
      const list = best.get(type)?.[Math.floor((rating - LOWEST) / BAND)];
      if (!list || (NOT_IN_PAWN_ENDINGS.has(type) && tags.includes("pawnEndgame"))) continue;
      const q = quality(type, tags, solutionMoves, +popularity, +plays);
      if (list.length === PER_BAND && q <= list[PER_BAND - 1].q) continue;
      const at = list.findIndex((p) => p.q < q);
      list.splice(at < 0 ? list.length : at, 0, { q, puzzle: [id, fen, moves, rating, tags.filter((t) => best.has(t)).join(" ")] });
      if (list.length > PER_BAND) list.pop();
    }
  }

  return {
    add,
    /** type → [id, position before the opponent's move, moves, rating, tags], easiest first. */
    result: () => new Map([...best].map(([type, bands]) => [type, bands.flat().map((p) => p.puzzle).sort((a, b) => a[3] - b[3])])),
    counts: () => ({ rows, fit }),
  };
}

/**
 * Unpacks a file made with pzstd, as Lichess does: many separate pieces, each
 * after a 12-byte note that says how long it is. Node's own stream stops at the
 * first note without an error, so the pieces are cut out here.
 */
export async function* unpack(chunks) {
  let waiting = [];
  let have = 0;
  let need = 12;
  let inPiece = false;
  for await (const chunk of chunks) {
    waiting.push(chunk);
    have += chunk.length;
    while (have >= need) {
      const all = Buffer.concat(waiting);
      const part = all.subarray(0, need);
      waiting = [all.subarray(need)];
      have = all.length - need;
      if (inPiece) {
        yield zstdDecompressSync(part);
        need = 12;
      } else {
        if (part.readUInt32LE(0) !== 0x184d2a50 || part.readUInt32LE(4) !== 4) throw new Error("the file is not packed the way Lichess used to do it");
        need = part.readUInt32LE(8);
      }
      inPiece = !inPiece;
    }
  }
  if (have > 0 || inPiece) throw new Error("the file ends too early");
}

/** Splits a stream of bytes into lines. */
export async function readLines(chunks, onLine) {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of chunks) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop();
    for (const line of lines) onLine(line);
  }
  if (rest) onLine(rest);
}
