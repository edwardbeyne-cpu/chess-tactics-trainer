import { Readable } from "node:stream";
import * as zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { createSelection, readLines, TYPES, unpack } from "../infra/aws/puzzles/select.mjs";
import { DRILL_TYPES } from "@/lib/drills";

// Newer than the type definitions in this project.
const { zstdCompressSync } = zlib as unknown as { zstdCompressSync(text: string): Buffer };

const row = (id: string, rating: number, tags: string, { popularity = 95, plays = 5000, deviation = 75, moves = "e2e4 e7e5" } = {}) =>
  [id, "fen w - - 0 1", moves, rating, deviation, popularity, plays, tags, "https://lichess.org/x", ""].join(",");

describe("picking the drill puzzles", () => {
  it("covers exactly the types the app has", () => {
    expect([...TYPES].sort()).toEqual(DRILL_TYPES.map((t) => t.id).sort());
  });

  it("prefers puzzles in which the tactic is the point", () => {
    const s = createSelection();
    s.add("PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl,OpeningTags");
    for (let i = 0; i < 80; i++) s.add(row(`mixed${i}`, 1210, "crushing deflection fork pin short"));
    for (let i = 0; i < 60; i++) s.add(row(`pure${i}`, 1290, "crushing fork short"));
    s.add(row("unsettled", 1250, "fork", { deviation: 200 }));
    s.add(row("disliked", 1250, "fork", { popularity: 20 }));
    s.add(row("hardly-played", 1250, "fork", { plays: 12 }));
    const forks = s.result().get("fork")!;
    expect(forks).toHaveLength(60);
    expect(forks.every((p) => String(p[0]).startsWith("pure"))).toBe(true);
    expect(forks[0]).toEqual(["pure0", "fen w - - 0 1", "e2e4 e7e5", 1290, "fork"]);
    expect(s.result().get("pin")).toHaveLength(60);
    expect(s.counts()).toEqual({ rows: 143, fit: 140 });
  });

  it("keeps pawn endings out of quiet and defensive moves", () => {
    const s = createSelection();
    s.add(row("ending", 1250, "defensiveMove endgame pawnEndgame quietMove zugzwang"));
    s.add(row("game", 1250, "defensiveMove middlegame quietMove"));
    const ids = (type: string) => s.result().get(type)!.map((p) => p[0]);
    expect([ids("quietMove"), ids("defensiveMove"), ids("zugzwang")]).toEqual([["game"], ["game"], ["ending"]]);
  });

  it("reads a file packed in pieces, and notices when the end is missing", async () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `row ${i} é`);
    const piece = (text: string) => {
      const packed = zstdCompressSync(text);
      const note = Buffer.alloc(12);
      note.writeUInt32LE(0x184d2a50, 0);
      note.writeUInt32LE(4, 4);
      note.writeUInt32LE(packed.length, 8);
      return Buffer.concat([note, packed]);
    };
    const file = Buffer.concat([piece(lines.slice(0, 1800).join("\n")), piece("\n" + lines.slice(1800).join("\n"))]);
    const inChunks = (b: Buffer) => Readable.from(Array.from({ length: Math.ceil(b.length / 777) }, (_, i) => b.subarray(i * 777, (i + 1) * 777)));
    const got: string[] = [];
    await readLines(unpack(inChunks(file)), (l: string) => got.push(l));
    expect(got).toEqual(lines);
    await expect(readLines(unpack(inChunks(file.subarray(0, -5))), () => {})).rejects.toThrow(/too early/);
  });
});
