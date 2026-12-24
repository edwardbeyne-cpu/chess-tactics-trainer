/**
 * Which headers each file of the export gets in S3. CloudFront passes them on.
 *
 * Run as a script it prints one upload per line (tab separated: pattern, "hashed"
 * or "plain", Content-Type, Cache-Control) for scripts/deploy-aws.sh.
 */
import { readdirSync } from "node:fs";
import { extname, basename } from "node:path";
import { pathToFileURL } from "node:url";

/** Spelled out because the AWS CLI guesses, and gets .wasm wrong on some machines. */
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".txt": "text/plain; charset=utf-8", // Next.js page data; the router insists on text/plain
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const HASHED = "public, max-age=31536000, immutable";
// Browsers always ask again; CloudFront may answer from its copy for 5 minutes.
const PAGE = "public, max-age=0, s-maxage=300, must-revalidate";
const OTHER = "public, max-age=86400";

/** The file name changes whenever the content does, so it can be kept for good. */
const isHashed = (path) => path.startsWith("_next/static/");

/** `path` is relative to the export folder. Null for a type nobody has thought about yet. */
export function headersFor(path) {
  const ext = extname(path);
  const type = TYPES[ext];
  if (!type) return null;
  const cache = isHashed(path) ? HASHED : ext === ".html" || ext === ".txt" ? PAGE : OTHER;
  return { type, cache };
}

export function listFiles(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && !basename(f.name).startsWith("."))
    .map((f) => `${f.parentPath}/${f.name}`.slice(folder.length).replace(/^\/+/, ""));
}

export function uploadPlan(folder) {
  const lines = new Set();
  for (const path of listFiles(folder)) {
    const headers = headersFor(path);
    if (!headers) throw new Error(`No Content-Type known for ${path}. Add it to infra/aws/upload-plan.mjs.`);
    lines.add([`*${extname(path)}`, isHashed(path) ? "hashed" : "plain", headers.type, headers.cache].join("\t"));
  }
  return [...lines].sort();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    console.log(uploadPlan(process.argv[2] ?? "out").join("\n"));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
