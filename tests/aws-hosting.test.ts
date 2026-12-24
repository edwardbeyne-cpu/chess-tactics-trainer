import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import vercel from "../vercel.json";
import { generateStaticParams } from "../app/app/patterns/[theme]/page";
import { createSite } from "../infra/aws/local/site.mjs";
import { loadTemplate } from "../infra/aws/local/template.mjs";
import { headersFor, uploadPlan } from "../infra/aws/upload-plan.mjs";

const ROOT = resolve(__dirname, "..");

/** The smallest export that has one of everything. */
function writeExport(folder: string, files: Record<string, string> = {}) {
  const all: Record<string, string> = {
    "index.html": "front", "404.html": "This page doesn't exist", "from-www.html": "handover",
    "app/training.html": '<script src="/_next/static/chunks/one.js"></script>', "app/training.txt": "data",
    "app/train.html": "set", "app/train/__next._tree.txt": "data", "app/patterns/fork.html": "fork",
    "_next/static/chunks/one.js": "1", "stockfish/stockfish-18-lite-single.wasm": "engine", ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
}

let tmp: string;
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "aws-hosting-")); writeExport(join(tmp, "out")); });
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("addresses, as CloudFront will answer them", () => {
  const ask = (url: string) => createSite({ folder: join(tmp, "out") })({ method: "GET", url, headers: { authorization: "Bearer x" } });

  it.each([
    ["/", "front"], ["/app/training", '<script src="/_next/static/chunks/one.js"></script>'], ["/app/train?code=FORK01", "set"],
    ["/app/training.txt?_rsc=1", "data"], ["/app/train/__next._tree.txt", "data"], ["/app/patterns/fork", "fork"],
  ])("%s is a page", async (url, body) => {
    const r = await ask(url);
    expect([r.status, r.body.toString()]).toEqual([200, body]);
  });

  it.each([
    ["/app/training/", "/app/training"], ["/app/training/?a=1&b=%20x&a=2", "/app/training?a=1&a=2&b=%20x"], ["/app//training", "/app/training"],
    ["/app/train/FORK01", "/app/train?code=FORK01"], ["/train/fork01/?x=1", "/app/train?code=fork01&x=1"], ["/app/train/a&b", "/app/train?code=a%26b"],
    ["/app/patterns/backRankMate", "/app/patterns/backrankmate"],
    ["//evil.example/", "/evil.example"], ["///evil.example//x/", "/evil.example/x"],
  ])("%s redirects to %s", async (url, to) => {
    const r = await ask(url);
    expect([r.status, r.headers.location]).toEqual([307, to]);
    expect((await ask(to)).status, "no redirect loop").not.toBe(307);
  });

  it.each(["/nope", "/app/patterns/nope", "/APP/training", "/%", "/../package.json", "/app/training.html/x.y"])("%s is a 404", async (url) => {
    const r = await ask(url);
    expect([r.status, r.body.toString()]).toEqual([404, "This page doesn't exist"]);
  });

  it("keeps hashed files for good and pages for minutes", async () => {
    expect((await ask("/_next/static/chunks/one.js")).headers["cache-control"]).toMatch(/max-age=31536000, immutable/);
    expect((await ask("/app/training")).headers["cache-control"]).toMatch(/max-age=0, s-maxage=300/);
    expect((await ask("/stockfish/stockfish-18-lite-single.wasm")).headers).toMatchObject({ "content-type": "application/wasm", "cache-control": "public, max-age=86400" });
  });

  it("lets only www frame the handover page, and nobody the rest", async () => {
    const page = (await ask("/app/training")).headers;
    const handover = (await ask("/from-www")).headers;
    expect(page["x-frame-options"]).toBe("DENY");
    expect(page["content-security-policy"]).toMatch(/frame-ancestors 'none'$/);
    expect(handover["x-frame-options"]).toBeUndefined();
    expect(handover["content-security-policy"]).toMatch(/frame-ancestors https:\/\/www\.chesstacticstrainer\.com$/);
  });

  it("reaches the sync API with the Authorization header", async () => {
    const r = await ask("/api/sync/state");
    expect([r.status, JSON.parse(r.body.toString()).authorizationReceived]).toEqual([501, true]);
  });

  it("passes the API's own errors on, except 403, which S3 needs for missing files", async () => {
    const withStatus = (statusCode: number) => createSite({ folder: join(tmp, "out"), sync: async () => ({ statusCode, body: "{}" }) })({ method: "GET", url: "/api/sync/x", headers: {} });
    expect((await withStatus(401)).body.toString()).toBe("{}");
    expect((await withStatus(404)).body.toString()).toBe("{}");
    expect((await withStatus(403)).body.toString()).toMatch(/doesn't exist/);
  });
});

describe("static pages", () => {
  it("never differ in capitals only, which a Mac would merge into one file", () => {
    const themes = generateStaticParams().map((p) => p.theme);
    expect(themes).toEqual([...new Set(themes.map((t) => t.toLowerCase()))]);
    expect(themes).toEqual(expect.arrayContaining(["fork", "backrankmate", "x-rayattack", "greekgiftsacrifice"]));
  });

  it("redirect old set links on Vercel too", () => {
    expect(vercel.redirects.map((r) => r.source)).toEqual(["/app/train/:code([^/.]+)", "/train/:code([^/.]+)"]);
  });

  it("reach the sync API from Vercel, while the domain is still there", () => {
    expect(vercel.rewrites).toEqual([{ source: "/api/sync/:path*", destination: expect.stringMatching(/^https:\/\/\w+\.cloudfront\.net\/api\/sync\/:path\*$/) }]);
  });

  it("stop the upload for a file type without a known Content-Type", () => {
    writeExport(join(tmp, "out"), { "odd.xyz": "?" });
    expect(() => uploadPlan(join(tmp, "out"))).toThrow(/odd\.xyz/);
    expect(headersFor("a.wasm")?.type).toBe("application/wasm");
  });
});

describe("the stack", () => {
  const { Resources: R, Parameters } = loadTemplate();
  const statements = (name: string) => R[name].Properties.PolicyDocument?.Statement ?? R[name].Properties.Policies[0].PolicyDocument.Statement;

  it("keeps the bucket private and shows visitors live/ only", () => {
    expect(Object.values(R.SiteBucket.Properties.PublicAccessBlockConfiguration)).toEqual([true, true, true, true]);
    const allows = statements("SiteBucketPolicy").filter((s: { Effect: string }) => s.Effect === "Allow");
    expect(allows).toHaveLength(1);
    expect(allows[0]).toMatchObject({ Action: "s3:GetObject", Resource: { "Fn::Sub": "${SiteBucket.Arn}/live/*" } });
    expect(allows[0].Condition.StringEquals["AWS:SourceArn"]).toBeTruthy();
  });

  it("does not lose the table or the files when the stack goes", () => {
    for (const name of ["SyncTable", "SiteBucket"]) expect([R[name].DeletionPolicy, R[name].UpdateReplacePolicy]).toEqual(["Retain", "Retain"]);
    expect(R.SyncTable.Properties).toMatchObject({ DeletionProtectionEnabled: true, PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true } });
  });

  it("gives the function its one table, without a wildcard", () => {
    for (const s of statements("SyncRole")) {
      expect(s.Resource["Fn::GetAtt"]).toMatch(/^(SyncTable|SyncLogs)\.Arn$/);
      expect([s.Action].flat().join()).not.toContain("*");
    }
  });

  it("starts without the domain and has no email address in it", () => {
    expect(Parameters.CertificateArn.Default).toBe("");
    expect(Parameters.AlertEmail.Default).toBeUndefined();
  });
});

describe("scripts/deploy-aws.sh", () => {
  let site: Server;
  let address: string;
  /** Stands in for the installed sync code; the placeholder when not set. */
  let sync: ((event: { headers: Record<string, string>; body: string }) => Promise<{ statusCode: number; headers?: Record<string, string>; body: string }>) | undefined;
  const work = () => ({ s3: join(tmp, "s3"), live: join(tmp, "s3", "live") });

  beforeAll(async () => {
    // Serves whatever is live in the pretend bucket, so the smoke test is real.
    site = createServer(async (req, res) => {
      const folder = join(tmp, "live-clean");
      rmSync(folder, { recursive: true, force: true });
      cpSync(work().live, folder, { recursive: true, filter: (f) => !f.endsWith(".meta") });
      const sent: Buffer[] = [];
      for await (const chunk of req) sent.push(chunk as Buffer);
      const { status, headers, body } = await createSite({ folder, sync: sync as Parameters<typeof createSite>[0]["sync"] })({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(sent).toString() });
      res.writeHead(status, headers).end(req.method === "HEAD" ? undefined : body);
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    address = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  });
  afterAll(() => { site.close(); });
  beforeEach(() => { sync = undefined; mkdirSync(join(tmp, "bin")); symlinkSync(join(ROOT, "tests/fake-aws.mjs"), join(tmp, "bin/aws")); });

  function run(args: string[], env: Record<string, string> = {}): Promise<{ code: number; text: string }> {
    return new Promise((done) => {
      execFile(join(ROOT, "scripts/deploy-aws.sh"), args, {
        env: {
          PATH: `${join(tmp, "bin")}:${process.env.PATH}`, HOME: tmp, TMPDIR: tmp, FAKE_AWS_DIR: tmp, FAKE_AWS_ACCOUNT: "111122223333",
          EXPECTED_AWS_ACCOUNT_ID: "111122223333", ALERT_EMAIL: "someone@example.com", OUT_DIR: join(tmp, "out"), SMOKE_ADDRESS: address, SMOKE_ATTEMPTS: "1",
          // Not there, so a developer's own infra/aws/.env has no say here.
          DEPLOY_ENV_FILE: join(tmp, "deploy.env"), DOMAIN_STAGE: "off", SYNC_ENTRY: "keep", STACK_NAME: "test", AWS_PROFILE: "test", ...env,
        } as unknown as NodeJS.ProcessEnv,
      }, (error, stdout, stderr) => done({ code: error ? Number(error.code) : 0, text: stdout + stderr }));
    });
  }
  const calls = () => (existsSync(join(tmp, "calls.log")) ? readFileSync(join(tmp, "calls.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]) : []);
  const live = (path: string) => readFileSync(join(work().live, path), "utf8");
  const stack = () => JSON.parse(readFileSync(join(tmp, "stack.json"), "utf8"));

  it.each([
    ["another account", { FAKE_AWS_ACCOUNT: "999999999999" }, /different AWS account/],
    ["a mistyped account id", { EXPECTED_AWS_ACCOUNT_ID: "12345" }, /12 digits/],
  ])("refuses %s before doing anything", async (_, env, message) => {
    for (const command of [["deploy", "--no-build"], ["rollback"], ["releases"]]) {
      const r = await run(command, env);
      expect(r.code).not.toBe(0);
      expect(r.text).toMatch(message);
      expect(r.text).not.toContain("999999999999");
    }
    expect(calls().filter((c) => c[0] !== "sts")).toEqual([]);
  });

  it("contacts nobody in a dry run, and hides the email address", async () => {
    for (const args of [["deploy", "--no-build", "--dry-run"], ["rollback", "--dry-run"]]) {
      const r = await run(args);
      expect(r.code, r.text).toBe(0);
      expect(r.text).toMatch(/create-invalidation/);
      expect(r.text).not.toContain("someone@example.com");
    }
    expect(calls()).toEqual([]);
  });

  it("deploys, updates and rolls back", async () => {
    const first = await run(["deploy", "--no-build"]);
    expect(first.code, first.text).toBe(0);
    expect(first.text).toMatch(/https:\/\/d111\.cloudfront\.net/);
    expect(JSON.parse(live("stockfish/stockfish-18-lite-single.wasm.meta"))).toEqual({ type: "application/wasm", cache: "public, max-age=86400" });
    expect(JSON.parse(live("_next/static/chunks/one.js.meta")).cache).toMatch(/immutable/);
    expect(JSON.parse(live("app/training.html.meta"))).toMatchObject({ type: "text/html; charset=utf-8" });

    // Same length on purpose: a size comparison alone would keep the old page.
    rmSync(join(tmp, "out"), { recursive: true });
    writeExport(join(tmp, "out"), {
      "app/training.html": '<script src="/_next/static/chunks/two.js"></script>', "_next/static/chunks/two.js": "2", "app/new.html": "new",
    });
    rmSync(join(tmp, "out/_next/static/chunks/one.js"));
    await new Promise((r) => setTimeout(r, 1100)); // releases are named by the second
    const second = await run(["deploy", "--no-build"]);
    expect(second.code, second.text).toBe(0);
    expect(live("app/training.html")).toContain("two.js");
    expect(live("_next/static/chunks/one.js"), "open tabs still need the old script").toBe("1");

    const back = await run(["rollback"]);
    expect(back.code, back.text).toBe(0);
    expect(live("app/training.html")).toContain("one.js");
    expect(existsSync(join(work().live, "app/new.html")), "a page the old release did not have").toBe(false);
    expect(JSON.parse(live("app/training.html.meta")).type).toBe("text/html; charset=utf-8");

    const list = await run(["releases"]);
    expect(list.text).toMatch(/\(live\)\n.*\(previous\)/);
    expect((await run(["rollback", "no-such-release"])).text).toMatch(/no complete upload/);
  }, 60_000);

  it("leaves the live site alone when an upload is incomplete", async () => {
    const r = await run(["deploy", "--no-build"], { FAKE_AWS_LOSE: "1" });
    expect(r.code).not.toBe(0);
    expect(r.text).toMatch(/files arrived/);
    expect(existsSync(work().live)).toBe(false);
  });

  /** Deploys a version of the training page that says `text`. Releases are named by the second. */
  async function deployPage(text: string, env: Record<string, string> = {}) {
    await new Promise((r) => setTimeout(r, 1100));
    writeExport(join(tmp, "out"), { "app/training.html": `<script src="/_next/static/chunks/one.js"></script>${text}` });
    return run(["deploy", "--no-build"], env);
  }
  const page = () => live("app/training.html").replace(/.*>/, "");

  it("goes back to the last good version when a deploy broke off half-way", async () => {
    for (const text of ["A", "B"]) { const r = await deployPage(text); expect(r.code, r.text).toBe(0); }
    const cut = { FAKE_AWS_FAIL: "s3 sync" }; // by then the pages have been copied
    expect((await deployPage("C", cut)).code).not.toBe(0);
    expect(page()).toBe("C");
    const [a, b, c] = readdirSync(join(work().s3, "releases"), { withFileTypes: true }).filter((f) => f.isDirectory()).map((f) => f.name).sort();
    expect((await run(["releases"])).text.trim().split("\n")).toEqual([a, `${b}  (last good one; rollback puts it back)`, `${c}  (only partly live)`]);

    expect((await run(["rollback"])).code).toBe(0);
    expect(page()).toBe("B");
    // As if C had never happened.
    expect((await run(["releases"])).text.trim().split("\n")).toEqual([`${a}  (previous)`, `${b}  (live)`, c]);

    // A rollback that breaks off is finished by the next one, not undone.
    expect((await run(["rollback"], cut)).code).not.toBe(0);
    expect((await run(["rollback"])).code).toBe(0);
    expect(page()).toBe("A");

    // A deploy after a broken one still knows the last good version.
    expect((await deployPage("D", cut)).code).not.toBe(0);
    expect((await deployPage("E")).code).toBe(0);
    expect(page()).toBe("E");
    expect((await run(["rollback"])).code).toBe(0);
    expect(page()).toBe("A");
  }, 60_000);

  it("has nothing to go back to when the very first deploy broke off", async () => {
    expect((await deployPage("A", { FAKE_AWS_FAIL: "s3 sync" })).code).not.toBe(0);
    expect((await run(["rollback"])).text).toMatch(/no earlier upload/);
    expect((await deployPage("B")).code).toBe(0);
    expect((await run(["rollback"])).text).toMatch(/no earlier upload/);
  }, 30_000);

  it("never puts an incomplete upload live", async () => {
    expect((await deployPage("A")).code).toBe(0);
    const before = readFileSync(join(work().s3, "releases/live.txt"), "utf8");
    expect((await deployPage("B", { FAKE_AWS_FAIL: "--include _next/static/*.js" })).code).not.toBe(0);
    const [a, b] = readdirSync(join(work().s3, "releases"), { withFileTypes: true }).filter((f) => f.isDirectory()).map((f) => f.name).sort();
    expect(existsSync(join(work().s3, "releases", b, "index.html")), "pages go up before scripts").toBe(true);
    expect((await run(["releases"])).text.trim().split("\n")).toEqual([`${a}  (live)`, `${b}  (incomplete upload)`]);
    const r = await run(["rollback", b]);
    expect(r.code).not.toBe(0);
    expect(r.text).toMatch(/no complete upload/);
    expect([page(), readFileSync(join(work().s3, "releases/live.txt"), "utf8")]).toEqual(["A", before]);
  }, 30_000);

  it("reads its settings file, and lets the environment win", async () => {
    mkdirSync(join(tmp, "sync"));
    for (const name of ["one", "two"]) writeFileSync(join(tmp, `sync/${name}.ts`), "export const handler = async () => ({ statusCode: 200 });");
    writeFileSync(join(tmp, "deploy.env"), `SYNC_ENTRY=${join(tmp, "sync/one.ts")}\nSTACK_NAME=from-the-file\n`);
    const fromFile = await run(["deploy", "--no-build", "--dry-run"], { SYNC_ENTRY: "" });
    expect(fromFile.text).toMatch(/Packaging .*one\.ts/);
    expect(fromFile.text).toContain("--stack-name test ");
    expect((await run(["deploy", "--no-build", "--dry-run"], { SYNC_ENTRY: join(tmp, "sync/two.ts") })).text).toMatch(/Packaging .*two\.ts/);
  }, 30_000);

  it("takes lambda.ts from a folder that also has a handler.ts", async () => {
    mkdirSync(join(tmp, "sync"));
    writeFileSync(join(tmp, "sync/handler.ts"), "export const createSyncHandler = () => 200;");
    writeFileSync(join(tmp, "sync/lambda.ts"), 'import { createSyncHandler } from "./handler.ts";\nexport const handler = async () => ({ statusCode: createSyncHandler() });');
    const r = await run(["deploy", "--no-build", "--dry-run"], { SYNC_ENTRY: join(tmp, "sync") });
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/Packaging .*lambda\.ts/);
  }, 30_000);

  const json = (statusCode: number) => ({ statusCode, headers: { "content-type": "application/json" }, body: "{}" });
  it.each<[string, NonNullable<typeof sync>, RegExp]>([
    ["passes when an unknown profile is looked up", async (e) => json(!e.headers["x-sync-secret"] || JSON.parse(e.body).have ? 401 : 400), /ok {4}sync/],
    ["fails when the table cannot be read", async (e) => json(JSON.parse(e.body).have ? 503 : 400), /FAIL {2}sync.*503/],
    ["fails when the request is not understood", async () => json(404), /FAIL {2}sync.*404/],
    ["fails when the secret does not arrive", async () => json(401), /FAIL {2}sync.*X-Sync-Secret/],
  ])("the sync check %s", async (_, installed, result) => {
    sync = installed;
    const r = await run(["deploy", "--no-build"]);
    expect(r.text).toMatch(result);
    expect(r.code === 0).toBe(result.source.startsWith("ok"));
  }, 30_000);

  it("installs the sync handler: a stack with the placeholder first, then the code", async () => {
    mkdirSync(join(tmp, "sync"));
    writeFileSync(join(tmp, "sync/part.ts"), "export const answer: number = 200;");
    writeFileSync(join(tmp, "sync/index.ts"), 'import { DynamoDBClient } from "@aws-sdk/client-dynamodb";\nimport { fingerprint } from "@/lib/saved-copies";\nimport { answer } from "./part";\nexport const handler = async () => ({ statusCode: answer, body: fingerprint({}) + String(DynamoDBClient) });');
    const r = await run(["deploy", "--no-build"], { SYNC_ENTRY: join(tmp, "sync") });
    expect(r.code, r.text).toBe(0);
    const [zip] = readdirSync(join(work().s3, "lambda")).filter((f) => f.endsWith(".zip"));
    expect(stack()).toMatchObject({ SyncCodeKey: `lambda/${zip}`, AlertEmail: "someone@example.com" });
    const deploys = calls().filter((c) => c[1] === "deploy");
    expect(deploys.map((c) => c.some((a) => a.startsWith("SyncCodeKey=")))).toEqual([false, true]);

    // Not named again: the stack keeps it.
    await run(["deploy", "--no-build"]);
    expect(stack().SyncCodeKey).toBe(`lambda/${zip}`);

    for (const [code, message] of [
      ["export const other = 1;", /does not export a function called handler/],
      ['import x from "not-installed"; export const handler = x;', /not-installed/],
    ] as const) {
      writeFileSync(join(tmp, "sync/index.ts"), code);
      const broken = await run(["deploy", "--no-build"], { SYNC_ENTRY: join(tmp, "sync") });
      expect(broken.code).not.toBe(0);
      expect(broken.text).toMatch(message);
    }
  }, 60_000);

  it("takes the domain only with a certificate, and gives it back", async () => {
    const without = await run(["deploy", "--no-build"], { DOMAIN_STAGE: "on" });
    expect([without.code, without.text]).toEqual([1, expect.stringMatching(/no certificate.*deploy-aws\.sh certificate/)]);
    expect(existsSync(join(tmp, "stack.json")), "nothing was created").toBe(false);

    const request = await run(["certificate"]);
    expect(request.code, request.text).toBe(0);
    expect(request.text).toMatch(/_a\.chesstacticstrainer\.com[^]*_b\.www\.chesstacticstrainer\.com[^]*ready/);
    expect((await run(["certificate"])).text.trim()).toBe("The certificate is ready.");
    expect(calls().filter((c) => c[1] === "request-certificate")).toHaveLength(1);

    const arn = "arn:aws:acm:us-east-1:111122223333:certificate/abc";
    expect(arn).toMatch(new RegExp(loadTemplate().Parameters.CertificateArn.AllowedPattern));
    expect((await run(["deploy", "--no-build"], { DOMAIN_STAGE: "on" })).code).toBe(0);
    expect(stack().CertificateArn).toBe(arn);
    await run(["deploy", "--no-build"], { DOMAIN_STAGE: "" });
    expect(stack().CertificateArn, "kept when not given").toBe(arn);
    await run(["deploy", "--no-build"], { DOMAIN_STAGE: "off" });
    expect(stack().CertificateArn).toBe("");
  }, 60_000);

  it("says so when the site does not work after a deploy", async () => {
    rmSync(join(tmp, "out/from-www.html"));
    const r = await run(["deploy", "--no-build"]);
    expect(r.code).not.toBe(0);
    expect(r.text).toMatch(/FAIL {2}handover page[^]*rollback/);
  }, 30_000);
});
