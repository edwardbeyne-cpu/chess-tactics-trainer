/**
 * Headless Chrome against a local copy of the internet: every host name goes to
 * one HTTPS server on this computer, so pages run under their real addresses
 * (chesstacticstrainer.com, www, cloudfront.net) and nothing reaches the live site
 * or Chess.com. Needs Chrome and openssl, no npm packages.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `hosts` maps a host name to an async (request) => ({ status, headers, body }). */
export async function openInternet(hosts) {
  const dir = mkdtempSync(join(tmpdir(), "site-check-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=local",
    "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
  const unknown = new Set();
  const server = createServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) }, async (req, res) => {
    const host = (req.headers.host ?? "").split(":")[0];
    const answer = hosts[host];
    if (!answer) { unknown.add(host); res.writeHead(502).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    try {
      const { status, headers, body } = await answer({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
      res.writeHead(status, headers).end(body);
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  const chrome = spawn(CHROME, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${join(dir, "profile")}`,
    "--no-first-run", "--disable-background-networking", "--disable-component-update", "--disable-sync",
    `--host-resolver-rules=MAP * 127.0.0.1:${server.address().port}, EXCLUDE 127.0.0.1`,
    "--ignore-certificate-errors", "--window-size=1200,900", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const address = await new Promise((resolve, reject) => {
    let text = "";
    chrome.stderr.on("data", (d) => { text += d; const m = /ws:\/\/\S+/.exec(text); if (m) resolve(m[0]); });
    setTimeout(() => reject(new Error("Chrome did not start")), 20_000).unref();
  });

  const socket = new WebSocket(address);
  await new Promise((r) => { socket.onopen = r; });
  let nextId = 0;
  const waiting = new Map();
  const sessions = new Map();
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); } else sessions.get(m.sessionId)?.(m);
  };
  // For example after an answer over Node's message size limit. Fail rather than wait forever.
  socket.onclose = () => { for (const answer of waiting.values()) answer({ error: { message: "lost the connection to Chrome" } }); };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    waiting.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });

  /** A fresh visitor: own storage, shared by the pages opened from it. */
  async function newVisitor() {
    const { browserContextId } = await send("Target.createBrowserContext");
    return {
      async open(url, { width = 1200, height = 900, before } = {}) {
        const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
        const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
        const problems = [];
        const visited = [];
        sessions.set(sessionId, (m) => {
          const p = m.params;
          if (m.method === "Runtime.exceptionThrown") problems.push(`exception: ${p.exceptionDetails.exception?.description?.split("\n")[0] ?? p.exceptionDetails.text}`);
          if (m.method === "Runtime.consoleAPICalled" && p.type === "error") problems.push(`console: ${p.args.map((a) => a.value ?? a.description).join(" ").slice(0, 300)}`);
          if (m.method === "Log.entryAdded" && p.entry.level === "error") problems.push(`${p.entry.source}: ${p.entry.text} ${p.entry.url ?? ""}`.slice(0, 300));
          if (m.method === "Page.frameNavigated" && !p.frame.parentId) visited.push(p.frame.url);
        });
        const call = (method, params) => send(method, params, sessionId);
        for (const domain of ["Runtime", "Log", "Page"]) await call(`${domain}.enable`);
        await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
        if (before) await call("Page.addScriptToEvaluateOnNewDocument", { source: before });
        const page = {
          problems, visited, call,
          go: (to) => call("Page.navigate", { url: to }),
          async js(expression) {
            const r = await call("Runtime.evaluate", { expression: `(async()=>{${expression}})()`, awaitPromise: true, returnByValue: true, userGesture: true });
            if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
            return r.result.value;
          },
          /** Waits for a JS condition, across navigations. */
          async until(condition, what, ms = 15_000) {
            const end = Date.now() + ms;
            for (;;) {
              const ok = await page.js(`return Boolean(${condition})`).catch(() => false);
              if (ok) return;
              if (Date.now() > end) throw new Error(`timed out waiting for: ${what}\n  at ${await page.js("return location.href + ' | ' + document.body?.innerText.slice(0, 300)").catch(() => "?")}`);
              await sleep(100);
            }
          },
          async shot(file) {
            const { writeFileSync } = await import("node:fs");
            writeFileSync(file, Buffer.from((await call("Page.captureScreenshot", { format: "png" })).data, "base64"));
          },
          close: () => send("Target.closeTarget", { targetId }),
        };
        if (url) await page.go(url);
        return page;
      },
      leave: () => send("Target.disposeBrowserContext", { browserContextId }),
    };
  }

  async function close() {
    socket.close();
    chrome.kill();
    server.close();
    server.closeAllConnections();
    await sleep(500);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
  return { newVisitor, close, unknown };
}
