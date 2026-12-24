/**
 * Runs on AWS, so refreshing the puzzles needs no particular computer.
 *   { "step": "fetch" }   Lichess → puzzles/lichess_db_puzzle.csv.zst in the bucket
 *   { "step": "select" }  that file → puzzles/drills/<type>.json
 */
import { AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, GetObjectCommand, PutObjectCommand, S3Client, UploadPartCommand } from "@aws-sdk/client-s3";
import { createSelection, readLines, unpack } from "./select.mjs";

const SOURCE = "https://database.lichess.org/lichess_db_puzzle.csv.zst";
const Key = "puzzles/lichess_db_puzzle.csv.zst";
const Bucket = process.env.BUCKET;
const PART_BYTES = 16 * 1024 * 1024;
const s3 = new S3Client();

async function fetchDatabase() {
  const response = await fetch(SOURCE);
  if (!response.ok) throw new Error(`Lichess answered ${response.status}`);
  const expected = Number(response.headers.get("content-length"));
  const { UploadId } = await s3.send(new CreateMultipartUploadCommand({ Bucket, Key, ContentType: "application/zstd" }));
  try {
    const Parts = [];
    let bytes = 0;
    let waiting = [];
    let size = 0;
    const flush = async () => {
      const PartNumber = Parts.length + 1;
      const { ETag } = await s3.send(new UploadPartCommand({ Bucket, Key, UploadId, PartNumber, Body: Buffer.concat(waiting) }));
      Parts.push({ PartNumber, ETag });
      waiting = [];
      size = 0;
    };
    for await (const chunk of response.body) {
      waiting.push(chunk);
      size += chunk.length;
      bytes += chunk.length;
      if (size >= PART_BYTES) await flush();
    }
    if (size > 0) await flush();
    if (expected && bytes !== expected) throw new Error(`only ${bytes} of ${expected} bytes arrived`);
    await s3.send(new CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts } }));
    return { bytes, published: response.headers.get("last-modified") };
  } catch (error) {
    await s3.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId }));
    throw error;
  }
}

async function select() {
  const { Body } = await s3.send(new GetObjectCommand({ Bucket, Key }));
  const selection = createSelection();
  await readLines(unpack(Body), selection.add);
  const { rows, fit } = selection.counts();
  // The database has millions of puzzles. Far fewer means the file was only read in part.
  if (rows < 4_000_000) throw new Error(`only ${rows} puzzles were read`);
  const types = {};
  for (const [type, puzzles] of selection.result()) {
    types[type] = puzzles.length;
    await s3.send(new PutObjectCommand({ Bucket, Key: `puzzles/drills/${type}.json`, Body: JSON.stringify(puzzles), ContentType: "application/json" }));
  }
  return { rows, fit, types };
}

export async function handler({ step }) {
  if (step === "fetch") return fetchDatabase();
  if (step === "select") return select();
  throw new Error("step must be fetch or select");
}
