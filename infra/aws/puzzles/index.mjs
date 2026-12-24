/**
 * Runs on AWS, so refreshing the puzzles needs no particular computer.
 *   { "step": "fetch" }   Lichess → puzzles/lichess_db_puzzle.csv.zst in the bucket
 *   { "step": "select" }  that file → puzzles/drills/<type>.json
 *
 * Lichess sends the file slowly, and AWS stops a function after 15 minutes. So
 * "fetch" stops in time, and goes on from there when it is started again.
 */
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, GetObjectCommand, ListMultipartUploadsCommand, ListPartsCommand,
  PutObjectCommand, S3Client, UploadPartCommand,
} from "@aws-sdk/client-s3";
import { createSelection, readLines, unpack } from "./select.mjs";

const SOURCE = "https://database.lichess.org/lichess_db_puzzle.csv.zst";
const Key = "puzzles/lichess_db_puzzle.csv.zst";
const Bucket = process.env.BUCKET;
const PART_BYTES = 16 * 1024 * 1024;
/** One part has to fit in this, also when Lichess is slow. */
const STOP_BEFORE_MS = 180_000;
const s3 = new S3Client();

/** Unfinished uploads from earlier starts, the furthest one first. S3 itself remembers them. */
async function unfinished() {
  const { Uploads = [] } = await s3.send(new ListMultipartUploadsCommand({ Bucket, Prefix: Key }));
  const uploads = await Promise.all(Uploads.map(async ({ UploadId }) => {
    const { Parts = [] } = await s3.send(new ListPartsCommand({ Bucket, Key, UploadId }));
    // Only an unbroken row of whole parts tells where to go on.
    const whole = Parts.findIndex((p, i) => p.PartNumber !== i + 1 || p.Size !== PART_BYTES);
    return { UploadId, Parts: (whole < 0 ? Parts : Parts.slice(0, whole)).map(({ PartNumber, ETag }) => ({ PartNumber, ETag })) };
  }));
  return uploads.sort((a, b) => b.Parts.length - a.Parts.length);
}

async function fetchDatabase(timeLeft) {
  const [furthest] = await unfinished();
  const { UploadId, Parts } = furthest ??
    { ...(await s3.send(new CreateMultipartUploadCommand({ Bucket, Key, ContentType: "application/zstd" }))), Parts: [] };
  const from = Parts.length * PART_BYTES;
  const response = await fetch(SOURCE, { headers: { Range: `bytes=${from}-` } });
  if (response.status !== 206) throw new Error(`Lichess answered ${response.status}`);
  const total = Number(response.headers.get("content-range").split("/")[1]);
  let waiting = [];
  let size = 0;
  const upload = async (Body) => {
    const PartNumber = Parts.length + 1;
    const { ETag } = await s3.send(new UploadPartCommand({ Bucket, Key, UploadId, PartNumber, Body }));
    Parts.push({ PartNumber, ETag });
  };
  for await (const chunk of response.body) {
    waiting.push(chunk);
    size += chunk.length;
    if (size < PART_BYTES) continue;
    const all = Buffer.concat(waiting);
    await upload(all.subarray(0, PART_BYTES));
    waiting = [all.subarray(PART_BYTES)];
    size = waiting[0].length;
    if (timeLeft() < STOP_BEFORE_MS) return { more: true, bytes: Parts.length * PART_BYTES, total };
  }
  const bytes = Parts.length * PART_BYTES + size;
  if (bytes !== total) return { more: true, bytes: Parts.length * PART_BYTES, total }; // the connection broke off
  if (size > 0) await upload(Buffer.concat(waiting));
  await s3.send(new CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts } }));
  for (const left of await unfinished()) await s3.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId: left.UploadId }));
  return { more: false, bytes, total, published: response.headers.get("last-modified") };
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

export async function handler({ step }, context) {
  if (step === "fetch") return fetchDatabase(() => context.getRemainingTimeInMillis());
  if (step === "select") return select();
  throw new Error("step must be fetch or select");
}
