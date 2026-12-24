/**
 * Asks a deployed site for one of everything and checks the answers.
 * Usage: node infra/aws/smoke-test.mjs https://d111111abcdef8.cloudfront.net
 */
const base = process.argv[2]?.replace(/\/$/, "");
if (!base) { console.error("Give the address to test."); process.exit(1); }

const get = (path, options = {}) => fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(20_000), ...options });
const expect = (ok, what) => { if (!ok) throw new Error(what); };
const redirectsTo = (response, path) => {
  const to = new URL(response.headers.get("location") ?? "", base);
  expect(response.status === 307 && to.pathname + to.search === path, `expected a redirect to ${path}, got ${response.status} ${to}`);
};

const checks = {
  "training page": async () => {
    const r = await get("/app/training");
    expect(r.status === 200, `status ${r.status}`);
    expect(r.headers.get("content-type")?.startsWith("text/html"), "not served as HTML");
    for (const name of ["content-security-policy", "strict-transport-security", "x-content-type-options", "referrer-policy", "x-frame-options"]) {
      expect(r.headers.get(name), `header ${name} is missing`);
    }
    const script = /\/_next\/static\/[^"\\]+\.js/.exec(await r.text())?.[0];
    expect(script, "no script in the page");
    const s = await get(script);
    expect(s.status === 200 && /immutable/.test(s.headers.get("cache-control") ?? ""), `${script}: status ${s.status}, cached as ${s.headers.get("cache-control")}`);
  },
  "front page": async () => { const r = await get("/"); expect(r.status === 200, `status ${r.status}`); },
  "pattern page": async () => { const r = await get("/app/patterns/fork"); expect(r.status === 200, `status ${r.status}`); },
  "trailing slash": async () => redirectsTo(await get("/app/training/?a=1"), "/app/training?a=1"),
  "old set link": async () => redirectsTo(await get("/app/train/FORK01"), "/app/train?code=FORK01"),
  "unknown page is a 404": async () => {
    const r = await get("/no/such/page");
    expect(r.status === 404 && /doesn(&#x27;|')t exist/.test(await r.text()), `status ${r.status}`);
  },
  "chess engine": async () => {
    const r = await get("/stockfish/stockfish-18-lite-single.wasm", { method: "HEAD" });
    expect(r.status === 200 && r.headers.get("content-type") === "application/wasm", `status ${r.status}, type ${r.headers.get("content-type")}`);
  },
  "handover page may be framed by www only": async () => {
    const r = await get("/from-www");
    expect(r.status === 200, `status ${r.status}`);
    expect(/frame-ancestors https:\/\/www\./.test(r.headers.get("content-security-policy") ?? ""), "frame-ancestors is wrong");
    expect(!r.headers.get("x-frame-options"), "X-Frame-Options would block the handover");
  },
  "sync API is reached, with its key": async () => {
    const r = await get("/api/sync/smoke-test", { headers: { authorization: "Bearer smoke-test" } });
    expect(/json/.test(r.headers.get("content-type") ?? ""), `answered ${r.status} as ${r.headers.get("content-type")}; a 403 from the API shows up as the 404 page`);
    if (r.status !== 501) { expect(r.status < 500, `status ${r.status}`); return; }
    expect((await r.json()).authorizationReceived, "the Authorization header got lost on the way");
    return "still the placeholder, which is fine until sync is installed";
  },
};

let failed = 0;
for (const [name, run] of Object.entries(checks)) {
  // A fresh distribution can take a moment to answer everywhere.
  for (let attempt = 1; ; attempt++) {
    try {
      const note = await run();
      console.log(`  ok    ${name}${note ? ` (${note})` : ""}`);
      break;
    } catch (error) {
      if (attempt < Number(process.env.SMOKE_ATTEMPTS ?? 5)) { await new Promise((r) => setTimeout(r, 5000)); continue; }
      console.log(`  FAIL  ${name}: ${error.message}`);
      failed++;
      break;
    }
  }
}
process.exit(failed ? 1 : 0);
