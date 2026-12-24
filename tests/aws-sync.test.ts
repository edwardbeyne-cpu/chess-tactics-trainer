/**
 * The sync code and the stack are written apart from each other. This runs the
 * packaged code with the template's own settings, against a stand-in table that
 * allows what the function's role allows and nothing else.
 */
import { execFile, type ExecFileOptions } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSite } from "../infra/aws/local/site.mjs";
import { loadTemplate } from "../infra/aws/local/template.mjs";

const ROOT = resolve(__dirname, "..");
const SYNC = join(ROOT, "server/sync");
const TABLE = "the-table";

type Item = Record<string, Record<string, unknown>>;
interface Input {
  TableName?: string; Key: Item; Item: Item; UpdateExpression: string; ExpressionAttributeValues: Item;
  TransactItems: Array<Record<string, Input>>; RequestItems: Record<string, { Keys: Item[] }>;
}
type Handler = (event: object) => Promise<{ statusCode: number; headers: Record<string, string>; body: string }>;

const bodyOf = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString();
};
const listen = async (server: Server) => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const command = (file: string, args: string[], options: ExecFileOptions) => new Promise<{ code: number; text: string }>((done) => {
  execFile(file, args, options, (error, stdout, stderr) => done({ code: error ? Number(error.code) : 0, text: `${stdout}${stderr}` }));
});

// Until the sync code is merged there is nothing to compare with.
describe.skipIf(!existsSync(SYNC))("the real sync code on this stack", () => {
  const { SyncRole, SyncTable, SyncFunction } = loadTemplate().Resources;
  const role: string[] = SyncRole.Properties.Policies[0].PolicyDocument.Statement
    .find((s: { Resource: Record<string, string> }) => s.Resource["Fn::GetAtt"] === "SyncTable.Arn").Action;
  const variables = Object.entries<{ Ref?: string }>(SyncFunction.Properties.Environment.Variables)
    .map(([name, value]) => [name, value.Ref === "SyncTable" ? TABLE : String(value)]);

  let tmp: string;
  let table: Server;
  let site: Server;
  let address: string;
  let handler: Handler;
  let allowed: string[];
  const items = new Map<string, Item>();
  const used = new Set<string>();

  // Conditions are left out: the sync code has its own tests for those.
  const nameOf = (key: Item) => `${key.pk.S}|${key.sk.S}`;
  const answers: Record<string, (input: Input) => object> = {
    GetItem: ({ Key }) => ({ Item: items.get(nameOf(Key)) }),
    BatchGetItem: ({ RequestItems }) => ({ Responses: { [TABLE]: RequestItems[TABLE].Keys.map((k) => items.get(nameOf(k))).filter(Boolean) }, UnprocessedKeys: {} }),
    PutItem: ({ Item }) => { items.set(nameOf(Item), Item); return {}; },
    DeleteItem: ({ Key }) => { items.delete(nameOf(Key)); return {}; },
    UpdateItem: ({ Key, UpdateExpression, ExpressionAttributeValues }) => {
      const item = { ...items.get(nameOf(Key)), ...Key };
      for (const [, field, value] of UpdateExpression.matchAll(/(\w+) =? ?(:\w+)/g)) item[field] = ExpressionAttributeValues[value];
      items.set(nameOf(Key), item);
      return {};
    },
  };
  function ask(operation: string, input: Input): object {
    // A transaction needs the permissions of what is in it, and none of its own.
    if (operation === "TransactWriteItems") {
      for (const part of input.TransactItems) for (const [kind, inner] of Object.entries(part)) ask(kind === "ConditionCheck" ? "ConditionCheckItem" : `${kind}Item`, inner);
      return {};
    }
    if (!allowed.includes(`dynamodb:${operation}`)) throw new Error("AccessDeniedException");
    if ((input.TableName ?? Object.keys(input.RequestItems)[0]) !== TABLE) throw new Error("ResourceNotFoundException");
    used.add(`dynamodb:${operation}`);
    return answers[operation](input);
  }

  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), "aws-sync-"));
    symlinkSync(join(ROOT, "node_modules"), join(tmp, "node_modules")); // Lambda brings the AWS SDK
    const packed = await command("node", ["infra/aws/bundle-sync.mjs", "server/sync/lambda.ts", join(tmp, "index.mjs")], { cwd: ROOT });
    expect(packed.code, packed.text).toBe(0);

    table = createServer(async (req, res) => {
      try {
        res.end(JSON.stringify(ask(String(req.headers["x-amz-target"]).split(".")[1], JSON.parse(await bodyOf(req)))));
      } catch (error) {
        res.writeHead(400).end(JSON.stringify({ __type: (error as Error).message, message: "refused" }));
      }
    });
    for (const [name, value] of [
      ...variables, ["AWS_ENDPOINT_URL_DYNAMODB", await listen(table)], ["AWS_REGION", "us-east-1"], ["AWS_ACCESS_KEY_ID", "test"], ["AWS_SECRET_ACCESS_KEY", "test"],
      // Keeps this machine's own AWS settings out of it.
      ["AWS_PROFILE", undefined], ["AWS_SESSION_TOKEN", undefined], ["AWS_CONFIG_FILE", join(tmp, "none")], ["AWS_SHARED_CREDENTIALS_FILE", join(tmp, "none")],
    ] as Array<[string, string | undefined]>) vi.stubEnv(name, value);
    ({ handler } = await import(/* @vite-ignore */ pathToFileURL(join(tmp, "index.mjs")).href));

    mkdirSync(join(tmp, "out/_next/static"), { recursive: true });
    for (const [file, text] of Object.entries({
      "index.html": "front", "404.html": "This page doesn't exist", "from-www.html": "handover", "_next/static/a.js": "1", "chess.wasm": "engine",
    })) writeFileSync(join(tmp, "out", file), text);
    // What API Gateway answers when the function crashes.
    const sync = (event: object) => handler(event).catch(() => ({ statusCode: 500, headers: { "content-type": "application/json" }, body: '{"message":"Internal Server Error"}' }));
    site = createServer(async (req, res) => {
      const answer = await createSite({ folder: join(tmp, "out"), sync })({ method: req.method, url: req.url, headers: req.headers, body: await bodyOf(req) });
      res.writeHead(answer.status, answer.headers).end(answer.body);
    });
    address = await listen(site);
  }, 30_000);
  afterAll(() => { vi.unstubAllEnvs(); table?.close(); site?.close(); rmSync(tmp, { recursive: true, force: true }); });
  beforeEach(() => { items.clear(); used.clear(); allowed = role; });

  const id = "test-profile".padEnd(22, "-");
  async function call(path: string, body: object) {
    const r = await fetch(`${address}/api/sync/profiles${path}`, { method: "POST", headers: { "x-sync-secret": "s".repeat(43) }, body: JSON.stringify(body) });
    return [r.status, await r.json()];
  }
  const meta = { v: 1, epoch: { at: 1, id: "e1" }, deletedSets: {}, solved: {}, level: null, settings: {} };
  const layout = { kind: "own", setNumber: 1, createdAt: 1, targetRating: 1500, ratingFloor: 1500, ratingCeiling: 1700, puzzles: [] };
  const progress = { cursor: 0, completedAt: null, rows: [] };

  it("uses every permission the function has, and no other", () => {
    const source = readdirSync(SYNC).filter((f) => f.endsWith(".ts")).map((f) => readFileSync(join(SYNC, f), "utf8")).join("\n");
    const commands = [...source.matchAll(/new (\w+?)(?:Item)?Command\(/g)].map((m) => m[1]).filter((name) => name !== "TransactWrite");
    const inTransactions = [...source.matchAll(/\b(Put|Update|Delete|ConditionCheck): \{/g)].map((m) => m[1]);
    const needed = [...commands, ...inTransactions].map((name) => (/^(Query|Scan)$/.test(name) ? `dynamodb:${name}` : `dynamodb:${name}Item`));
    expect([...new Set(needed)].sort()).toEqual([...role].sort());
  });

  it("lets one device save and another one download it", async () => {
    expect(await call("", { id })).toMatchObject([200, { rev: 0 }]);
    const parts = { meta, "layout:own_1_a": layout, "progress:own_1_a": progress };
    expect(await call(`/${id}/push`, { base: 0, put: parts, drop: [] })).toMatchObject([200, { rev: 1 }]);
    expect(await call(`/${id}/pull`, { have: {} })).toMatchObject([200, { rev: 1, parts }]);
    expect(await call(`/${id}/push`, { base: 1, put: {}, drop: ["layout:own_1_a", "progress:own_1_a"] })).toMatchObject([200, { rev: 2 }]);
    expect([...used].sort()).toEqual([...role].sort());
  });

  it("lets the table forget its counters, and never progress", async () => {
    await call("", { id });
    await call(`/${id}/push`, { base: 0, put: { meta }, drop: [] });
    const { AttributeName, Enabled } = SyncTable.Properties.TimeToLiveSpecification;
    expect(Enabled).toBe(true);
    const expiring = [...items].filter(([, item]) => AttributeName in item).map(([name]) => name.split("#")[0]);
    expect(expiring).toEqual(["COUNTER", "COUNTER"]);
    expect([...items.keys()].filter((name) => name.startsWith("PROFILE#"))).toHaveLength(2);
  });

  it("passes the smoke test, and fails it when the table may not be read", async () => {
    const smoke = async () => (await command("node", ["infra/aws/smoke-test.mjs", address], { cwd: ROOT, env: { ...process.env, SMOKE_ATTEMPTS: "1" } })).text;
    expect(await smoke()).toMatch(/ok {4}sync/);
    allowed = role.filter((action) => action !== "dynamodb:GetItem");
    expect(await smoke()).toMatch(/FAIL {2}sync.*503/);
  }, 20_000);

  it("installs with the command from the runbook", async () => {
    const [, entry] = /`SYNC_ENTRY=(\S+) scripts\/deploy-aws\.sh deploy`/.exec(readFileSync(join(ROOT, "infra/aws/README.md"), "utf8"))!;
    const r = await command(join(ROOT, "scripts/deploy-aws.sh"), ["deploy", "--no-build", "--dry-run"], {
      env: { ...process.env, SYNC_ENTRY: entry, OUT_DIR: join(tmp, "out"), DEPLOY_ENV_FILE: join(tmp, "none") },
    });
    expect(r.code, r.text).toBe(0);
    expect(r.text).toContain("Packaging server/sync/lambda.ts");
  }, 20_000);
});
