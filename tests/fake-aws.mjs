#!/usr/bin/env node
/**
 * Stands in for the `aws` command, so the deploy script can be tested without an
 * account. Keeps a pretend bucket in FAKE_AWS_DIR/s3 and logs every call.
 * FAKE_AWS_FAIL: the connection is lost at the first call containing these words.
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const dir = process.env.FAKE_AWS_DIR;
const args = process.argv.slice(2);
appendFileSync(join(dir, "calls.log"), JSON.stringify(args) + "\n");
const option = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
const stackFile = join(dir, "stack.json");
const stack = () => (existsSync(stackFile) ? JSON.parse(readFileSync(stackFile, "utf8")) : null);
const fail = (message) => { console.error(message); process.exit(254); };
if (process.env.FAKE_AWS_FAIL && args.join(" ").includes(process.env.FAKE_AWS_FAIL)) fail("Could not connect to the endpoint URL");

const s3 = (url) => join(dir, "s3", url.replace("s3://test-bucket/", ""));
const isRemote = (url) => url.startsWith("s3://");
const walk = (folder) => (existsSync(folder) ? readdirSync(folder, { recursive: true }).map(String).filter((f) => statSync(join(folder, f)).isFile()) : []);
const meta = (file) => `${file}.meta`;
const isMeta = (f) => f.endsWith(".meta");

/** The AWS CLI rule: filters in order, the last match wins, * also matches slashes. */
function selected(path) {
  let yes = true;
  args.forEach((a, i) => {
    if (a !== "--exclude" && a !== "--include") return;
    const pattern = new RegExp(`^${args[i + 1].replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
    if (pattern.test(path)) yes = a === "--include";
  });
  return yes;
}
function put(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  const type = option("--content-type");
  if (type) writeFileSync(meta(to), JSON.stringify({ type, cache: option("--cache-control") }));
  else if (existsSync(meta(from))) copyFileSync(meta(from), meta(to));
}

const [service, action] = args;
if (service === "sts") console.log(process.env.FAKE_AWS_ACCOUNT);
else if (service === "cloudformation" && action === "describe-stacks") {
  if (!stack()) fail("Stack does not exist");
  const wanted = /OutputKey=='(\w+)'/.exec(option("--query") ?? "")?.[1];
  if (wanted) console.log({ BucketName: "test-bucket", DistributionId: "EDIST", DistributionDomain: "d111.cloudfront.net" }[wanted] ?? "None");
} else if (service === "cloudformation" && action === "deploy") {
  const i = args.indexOf("--parameter-overrides");
  const given = Object.fromEntries((i < 0 ? [] : args.slice(i + 1)).map((p) => p.split(/=(.*)/s).slice(0, 2)));
  writeFileSync(stackFile, JSON.stringify({ ...stack(), ...given }));
} else if (service === "s3" && (action === "cp" || action === "sync")) {
  const [from, to] = [args[2], args[3]];
  if (to === "-") { if (!existsSync(s3(from))) fail("404"); process.stdout.write(readFileSync(s3(from))); process.exit(0); }
  const source = isRemote(from) ? s3(from) : from;
  if (action === "cp" && !args.includes("--recursive")) { put(source, to.endsWith("/") ? fail("needs a key") : s3(to)); process.exit(0); }
  const names = walk(source).filter((f) => !isMeta(f) && selected(f));
  for (const f of names) {
    const target = join(s3(to), f);
    if (action === "sync" && existsSync(target) && statSync(target).size === statSync(join(source, f)).size) continue;
    put(join(source, f), target);
  }
  if (args.includes("--delete")) {
    for (const f of walk(s3(to))) if (!isMeta(f) && selected(f) && !names.includes(f)) { rmSync(join(s3(to), f)); rmSync(meta(join(s3(to), f)), { force: true }); }
  }
} else if (service === "s3" && action === "ls") {
  for (const f of readdirSync(s3(args[2]), { withFileTypes: true })) console.log(f.isDirectory() ? `                           PRE ${f.name}/` : `2026-12-24 12:00:00         10 ${f.name}`);
} else if (service === "s3api" && action === "list-objects-v2") {
  const lost = Number(process.env.FAKE_AWS_LOSE ?? 0);
  console.log(walk(s3(`s3://test-bucket/${option("--prefix")}`)).filter((f) => !isMeta(f)).slice(lost).join("\t"));
} else if (service === "s3api" && action === "head-object") {
  if (!existsSync(s3(`s3://test-bucket/${option("--key")}`))) fail("404");
} else if (service === "cloudfront" && action === "create-invalidation") console.log("I1");
else if (service === "acm" && option("--region") !== "us-east-1") fail("CloudFront only takes certificates from us-east-1");
else if (service === "acm" && action === "list-certificates") {
  const file = join(dir, "certificate.txt");
  console.log(existsSync(file) && readFileSync(file, "utf8") === option("--certificate-statuses") ? "arn:aws:acm:us-east-1:111122223333:certificate/abc" : "None");
} else if (service === "acm" && action === "request-certificate") {
  writeFileSync(join(dir, "certificate.txt"), "PENDING_VALIDATION");
  console.log("arn:aws:acm:us-east-1:111122223333:certificate/abc");
} else if (service === "acm" && action === "wait") writeFileSync(join(dir, "certificate.txt"), "ISSUED");
else if (service === "acm") console.log("_a.chesstacticstrainer.com.\tCNAME\t_x.acm-validations.aws.\n_b.www.chesstacticstrainer.com.\tCNAME\t_y.acm-validations.aws.");
else if (!(service === "cloudfront" && action === "wait") && !(service === "cloudformation" && action === "validate-template")) fail(`not imitated: ${args.join(" ")}`);
