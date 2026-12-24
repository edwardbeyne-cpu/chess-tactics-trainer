/**
 * npm run check:site: loads the exported site in headless Chrome the way
 * CloudFront will serve it, and fails on any console error. Then moves progress
 * from www to the bare domain in every situation that matters.
 * Options: a word to run only the checks containing it. SHOTS=folder saves screenshots.
 */
import { join } from "node:path";
import { listFiles } from "../upload-plan.mjs";
import { openInternet, sleep } from "./browser.mjs";
import { createSite } from "./site.mjs";

const FOLDER = "out";
const HOME = "https://chesstacticstrainer.com";
const WWW = "https://www.chesstacticstrainer.com";
const PREVIEW = "https://d0000000000000.cloudfront.net";
const AVATAR = "https://images.chesscomfiles.com/uploads/v1/user/1.png";

// ── A small stand-in for Chess.com ──────────────────────────────────────────

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const GAME = `[Event "Live Chess"]\n[White "testplayer"]\n[Black "someone"]\n[Result "0-1"]\n\n1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. d3 Nxh5 5. Nf3 d6 6. O-O Nf4 7. Bxf4 exf4 0-1`;
const json = (value, status = 200) => ({ status, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: JSON.stringify(value) });
async function chessCom({ url }) {
  if (url.endsWith("/stats")) return json({ tactics: { highest: { rating: 1500 } }, chess_rapid: { last: { rating: 1200 } } });
  if (url.endsWith("/games/archives")) return json({ archives: ["https://api.chess.com/pub/player/testplayer/games/2026/12"] });
  if (url.endsWith("/games/2026/12")) return json({ games: [{ pgn: GAME, url: "https://www.chess.com/game/live/1", time_class: "rapid", rules: "chess", end_time: 1, white: { username: "testplayer" }, black: { username: "someone" } }] });
  return json({ username: "testplayer", avatar: AVATAR });
}

// ── Test data ───────────────────────────────────────────────────────────────

const puzzle = (i, mastered) => ({
  id: `p${i}`, fen: "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", solution: ["a1a8"], rating: 1400, theme: "backRankMate", source: "lichess",
  attempts: mastered ? 1 : 0, solves: mastered ? 1 : 0, bestTimeMs: mastered ? 4000 : null, lastAttemptAt: mastered ? Date.UTC(2026, 11, 20) + i : 0,
  ...(mastered ? { reviewStage: 1, dueAt: Date.UTC(2030, 0, 1) } : {}),
});
function progress(mastered, extra = {}) {
  return {
    ctt_custom_username: "testplayer", ctt_custom_platform: "chesscom", ctt_calibration_rating: "1400", ctt_profile_avatar: AVATAR,
    ctt_platform_ratings_refreshed: String(Date.now()), ctt_last_auto_analysis: String(Date.now()), ctt_last_auto_analysis_version: "2",
    ctt_woodpecker: JSON.stringify({ version: 1, solvedByDay: {}, sets: [{ id: "s1", kind: "speed", setNumber: 1, targetRating: 1400, ratingFloor: 1400, ratingCeiling: 1500, cursor: 0, createdAt: 1, completedAt: null, unlockedBlocks: 1, puzzles: Array.from({ length: 50 }, (_, i) => puzzle(i, i < mastered)) }] }),
    ...extra,
  };
}
const MASTERED = `JSON.parse(localStorage.ctt_woodpecker ?? '{"sets":[]}').sets.flatMap(s=>s.puzzles).filter(p=>p.bestTimeMs).length`;

// ── Harness ─────────────────────────────────────────────────────────────────

const site = createSite({ folder: FOLDER });
let homeAnswers = true;
const seen = [];
const net = await openInternet({
  "chesstacticstrainer.com": async (r) => (homeAnswers ? site(r) : { status: 404, headers: { "content-type": "text/html" }, body: "not here" }),
  "www.chesstacticstrainer.com": site,
  "d0000000000000.cloudfront.net": site,
  "api.chess.com": async (r) => { seen.push(r.url); return chessCom(r); },
  "images.chesscomfiles.com": async () => ({ status: 200, headers: { "content-type": "image/png" }, body: PIXEL }),
  "lichess.org": async () => json({}),
});

let failed = 0;
const only = process.argv[2];
async function check(name, run) {
  if (only && !name.includes(only)) return;
  const visitor = await net.newVisitor();
  try {
    const note = await run(visitor);
    console.log(`ok    ${name}${note ? ` (${note})` : ""}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(error.message).replace(/\n/g, "\n      ")}`);
  } finally {
    await visitor.leave();
  }
}
function same(actual, expected, what) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
/** Saves data for an address without starting the app there. */
async function seed(visitor, origin, keys) {
  const page = await visitor.open(`${origin}/manifest.json`);
  await page.until("document.readyState === 'complete'", "seed page");
  await page.js(`for (const [k, v] of Object.entries(${JSON.stringify(keys)})) localStorage.setItem(k, v)`);
  await page.close();
}
async function saved(visitor, origin) {
  const page = await visitor.open(`${origin}/manifest.json`);
  await page.until("document.readyState === 'complete'", "read page");
  const keys = await page.js("return {...localStorage}");
  await page.close();
  return keys;
}
const COPIES = `new Promise((done, no) => { const r = indexedDB.open('ctt_saved_copies'); r.onerror = no; r.onsuccess = () => { const g = r.result.transaction('copies').objectStore('copies').getAll(); g.onsuccess = () => { r.result.close(); done(g.result); }; g.onerror = no; }; })`;
const settled = "document.readyState === 'complete' && !/^(Loading…|Moving)/.test(document.querySelector('main')?.innerText.trim() ?? 'x')";
const shoot = async (page, name) => { if (process.env.SHOTS) await page.shot(join(process.env.SHOTS, `${name}.png`)); };

// ── Every page ──────────────────────────────────────────────────────────────

const pages = listFiles(FOLDER).filter((f) => f.endsWith(".html") && !/^(404|_not-found)/.test(f))
  .map((f) => `/${f.replace(/\.html$/, "").replace(/^index$/, "")}`).sort();

for (const [who, keys] of [["a returning player", progress(3)], ["a new visitor", {}]]) {
  await check(`pages: all ${pages.length} for ${who}`, async (visitor) => {
    await seed(visitor, HOME, keys);
    const problems = [];
    const batch = [...pages];
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let path = batch.pop(); path !== undefined; path = batch.pop()) {
        const page = await visitor.open(HOME + path);
        await page.until(settled, `${path} to settle`).catch((e) => page.problems.push(e.message));
        await sleep(500);
        const text = await page.js("return document.body.innerText.trim()");
        if (text.length < 25) page.problems.push(`almost empty: ${text}`);
        if (/doesn't exist|Application error/.test(text)) page.problems.push(text.slice(0, 80));
        for (const p of page.problems) problems.push(`${path}: ${p}`);
        await page.close();
      }
    }));
    if (problems.length) throw new Error(problems.join("\n"));
  });
}

await check("pages: redirects, old links and trailing slashes end up right", async (visitor) => {
  await seed(visitor, HOME, progress(3));
  const cases = {
    "/": "/app/training", "/app": "/app/training", "/app/": "/app/training", "/app/review": "/app/training-plan",
    "/app/achievements": "/app/dashboard", "/app/training/": "/app/training", "/app/settings/?a=1": "/app/settings?a=1",
    "/app/train/FORK01": "/app/train?code=FORK01", "/train/fork01/": "/app/train?code=fork01",
    "/app/patterns/backRankMate": "/app/patterns/backrankmate",
  };
  for (const [from, to] of Object.entries(cases)) {
    const page = await visitor.open(HOME + from);
    await page.until(`location.pathname + location.search === ${JSON.stringify(to)} && ${settled}`, `${from} to reach ${to}`);
    await page.go(await page.js("return location.href"));
    await page.until(settled, `${to} after a reload`);
    if (page.problems.length) throw new Error(`${from}: ${page.problems.join("\n")}`);
    await page.close();
  }
  const page = await visitor.open(`${HOME}/app/train/FORK01`);
  await page.until("/Fork Fundamentals/.test(document.body.innerText)", "the shared set");
});

await check("pages: clicking through the app without full page loads", async (visitor) => {
  await seed(visitor, HOME, progress(3));
  const page = await visitor.open(`${HOME}/app/training`);
  await page.until(settled, "training");
  await page.js("window.sameDocument = true");
  const click = (selector) => page.js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  for (const path of ["/app/training-plan", "/app/settings"]) {
    await click(`nav a[href="${path}"]`);
    await page.until(`location.pathname === ${JSON.stringify(path)}`, path);
  }
  await page.until(`document.querySelector('a[href="/app/patterns"]')`, "the tools list");
  await click('a[href="/app/patterns"]');
  await page.until("location.pathname === '/app/patterns' && /Smothered/.test(document.body.innerText)", "patterns");
  await page.js("[...document.querySelectorAll('main *')].filter(e => /^Smothered/.test(e.innerText ?? '')).at(-1).click()");
  await page.until("location.pathname === '/app/patterns/smotheredmate'", "a pattern page");
  same(await page.js("return window.sameDocument === true"), true, "still the same document");
  same(page.problems, [], "console errors");
});

await check("pages: an unknown address is a 404 with a way back", async (visitor) => {
  const page = await visitor.open(`${HOME}/nope/at/all`);
  await page.until("/doesn't exist/.test(document.body.innerText)", "the 404 page");
  same(await page.js("return performance.getEntriesByType('navigation')[0].responseStatus"), 404, "status");
  // Chrome logs the 404 itself. Seeing it here shows that errors are caught at all.
  same(page.problems.length, 1, "console errors noticed");
  await page.js("document.querySelector('a[href=\"/app/training\"]').click()");
  await page.until("location.pathname === '/app/training'", "training");
});

// ── Security policy with the parts it could break ───────────────────────────

await check("policy: sign-in, avatar, both engines and backup download work under the real headers", async (visitor) => {
  const page = await visitor.open(`${PREVIEW}/app/training`, { before: "window.violations=[];document.addEventListener('securitypolicyviolation',e=>window.violations.push(e.effectiveDirective+' '+e.blockedURI))" });
  await page.until("document.querySelector('#chesscom-username')", "the connect screen");
  same(await page.js("return Object.keys(localStorage)"), [], "saved before signing in");
  await page.js(`const i=document.querySelector('#chesscom-username');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'TestPlayer');i.dispatchEvent(new Event('input',{bubbles:true}));setTimeout(()=>document.querySelector('form button').click(),200)`);
  await page.until("JSON.parse(localStorage.ctt_game_analysis ?? '{}').positionsChecked > 0", "Stockfish to check a game", 60_000);
  same(await page.js("const a=JSON.parse(localStorage.ctt_game_analysis);return a.engineVerified"), true, "checked by the engine");
  await page.until("/Start training/.test(document.body.innerText)", "Set 1", 30_000);
  const violations = [...await page.js("return window.violations")];
  await page.go(`${PREVIEW}/app/training-plan`);
  await page.until("[...document.images].some(i => /chesscomfiles/.test(i.src) && i.complete && i.naturalWidth > 0)", "the avatar");
  violations.push(...await page.js("return window.violations"));
  await page.go(`${PREVIEW}/app/training`);
  const button = (words) => `[...document.querySelectorAll('button')].find(b => /${words}/.test(b.innerText))`;
  await page.until(button("Start training"), "Set 1 again");
  await page.js(`${button("Start training")}.click()`);
  await page.until(button("Study"), "a puzzle");
  await page.js(`${button("Study")}.click()`);
  await page.until("/depth \\d+/i.test(document.querySelector('[role=dialog]')?.innerText ?? '')", "the study engine", 30_000);
  violations.push(...await page.js("return window.violations"));
  await page.go(`${PREVIEW}/app/settings`);
  await page.until(button("Download Backup"), "Settings");
  await page.js(`${button("Download Backup")}.click()`);
  await page.until(button("Saved!"), "the backup download");
  violations.push(...await page.js("return window.violations"));
  same(violations, [], "blocked by the policy");
  same(page.problems, [], "console errors");
});

await check("policy: a page on another address cannot frame the app", async (visitor) => {
  const page = await visitor.open(`${WWW}/manifest.json`);
  await page.until("document.readyState === 'complete'", "a blank page");
  const framed = await page.js(`const load=(p)=>new Promise(r=>{const f=document.createElement('iframe');f.src='${HOME}'+p;let said=false;addEventListener('message',e=>{if(e.source===f.contentWindow)said=true});document.body.append(f);setTimeout(()=>r(said),2500)});return [await load('/app/training'), await load('/from-www')]`);
  same(framed, [false, true], "app, handover page");
});

// ── Moving from www to the bare domain ──────────────────────────────────────

await check("www: progress moves to an empty bare domain, and stays on www", async (visitor) => {
  const before = progress(7, { ctt_note: "ü \u{1F600} \ud800 odd text" });
  await seed(visitor, WWW, before);
  const page = await visitor.open(`${WWW}/app/training-plan?x=1#here`);
  await page.until(`location.href === '${HOME}/app/training-plan?x=1#here' && ${settled}`, "arrival");
  await page.until("/is now here/.test(document.body.innerText)", "the note");
  await shoot(page, "www-imported");
  same(await page.js(`return ${MASTERED}`), 7, "mastered on the bare domain");
  same(await page.js("return localStorage.ctt_note"), before.ctt_note, "unusual characters");
  same(page.problems, [], "console errors");
  await page.js("[...document.querySelectorAll('button')].find(b=>b.innerText==='OK').click()");
  await sleep(300);
  await page.go(`${HOME}/app/training-plan`);
  await page.until(settled, "a second visit");
  await sleep(500);
  same(await page.js("return /is now here/.test(document.body.innerText)"), false, "note shown again");
  const onWww = await saved(visitor, WWW);
  delete onWww.ctt_handed_over; // www's own note
  same(Object.entries(onWww).sort(), Object.entries(before).sort(), "data left on www");
});

await check("www: a second visit goes straight through and changes nothing", async (visitor) => {
  await seed(visitor, WWW, progress(7));
  const page = await visitor.open(`${WWW}/app/training`);
  await page.until(`location.origin === '${HOME}' && ${settled}`, "arrival");
  await page.js("localStorage.ctt_later = 'trained here since'");
  await page.go(`${WWW}/app/training`);
  await page.until(`location.origin === '${HOME}' && ${settled}`, "arrival again");
  same(await page.js("return localStorage.ctt_later"), "trained here since", "newer data on the bare domain");
  same((await page.js(`return ${COPIES}`)).length, 1, "copies");
});

for (const width of [1200, 375]) {
  await check(`www: both have progress, at ${width} px`, async (visitor) => {
    await seed(visitor, WWW, progress(30, { ctt_only_www: "1" }));
    const here = progress(4, { ctt_only_here: "1" });
    await seed(visitor, HOME, here);
    const page = await visitor.open(`${WWW}/app/training`, { width, height: 800 });
    await page.until("/You also have progress from www/.test(document.body.innerText)", "the question");
    await shoot(page, `www-both-${width}`);
    same(await page.js(`return ${MASTERED}`), 4, "bare domain untouched");
    same(await page.js("return [localStorage.ctt_only_here, localStorage.ctt_only_www ?? null]"), ["1", null], "bare domain keys");
    same(await page.js("return document.documentElement.scrollWidth <= innerWidth"), true, "fits the screen");
    same(await page.js("return /4 puzzles mastered[^]*30 puzzles mastered/.test(document.body.innerText)"), true, "both summaries");
    // Choose www, then change your mind in Settings. Training may have added a set by now.
    const atSwitch = await page.js("return localStorage.ctt_woodpecker");
    await page.js("[...document.querySelectorAll('button')].find(b=>/Use the one from www/.test(b.innerText)).click()");
    await page.until(`localStorage.ctt_only_www === '1' && ${settled}`, "the switch");
    same(await page.js(`return ${MASTERED}`), 30, "after switching");
    await sleep(500);
    same(await page.js("return /You also have/.test(document.body.innerText)"), false, "asked again");
    await page.js("window.confirm = () => true");
    await page.js("document.querySelector('nav a[href=\"/app/settings\"]').click()");
    await page.until("/Saved copies/.test(document.body.innerText)", "copies in Settings");
    await page.js("[...document.querySelectorAll('div')].find(d => d.innerText === 'Saved copies').scrollIntoView()");
    await shoot(page, `settings-copies-${width}`);
    await page.js("[...document.querySelectorAll('button')].filter(b=>/Use this progress/.test(b.innerText)).find(b=>/From chesstacticstrainer/.test(b.parentElement.parentElement.innerText)).click()");
    await page.until("localStorage.ctt_only_here === '1'", "switching back");
    const now = await saved(visitor, HOME);
    same(now.ctt_woodpecker, atSwitch, "original training data back, byte for byte");
    same(page.problems, [], "console errors");
  });
}

await check("www: no saved data means a plain redirect", async (visitor) => {
  const page = await visitor.open(`${WWW}/app/settings`);
  await page.until(`location.href === '${HOME}/app/settings' && document.querySelector('#chesscom-username')`, "the connect screen");
  same(await page.js("return Object.keys(localStorage)"), [], "saved on the bare domain");
});

await check("www: if the bare domain does not answer, everything stays usable on www", async (visitor) => {
  await seed(visitor, WWW, progress(9));
  homeAnswers = false;
  try {
    const page = await visitor.open(`${WWW}/app/training-plan`);
    await page.until("/Moving to chesstacticstrainer.com/.test(document.body.innerText)", "the moving screen");
    await page.until("/couldn't be moved/.test(document.body.innerText)", "giving up", 15_000);
    await shoot(page, "www-stuck");
    same(await page.js(`return [location.origin, ${MASTERED}, localStorage.ctt_handed_over ?? null]`), [WWW, 9, null], "still on www");
  } finally { homeAnswers = true; }
  const page = await visitor.open(`${WWW}/app/training`);
  await page.until(`location.origin === '${HOME}' && ${MASTERED} === 9`, "the next try to work");
});

await check("www: closed right after the handover, the next start finishes it", async (visitor) => {
  await seed(visitor, WWW, progress(12));
  // Stop at the moment www confirms and would navigate away.
  const page = await visitor.open(`${WWW}/app/training`);
  await page.until(`localStorage.ctt_handed_over || location.origin === '${HOME}'`, "the handover");
  await page.close();
  // Worse still: an import that was cut off half-way.
  await seed(visitor, HOME, {});
  const start = await visitor.open(`${HOME}/manifest.json`);
  await start.until("document.readyState === 'complete'", "a blank page");
  await start.js(`const [c] = await ${COPIES}; const keys = Object.entries(c.keys); localStorage.clear(); localStorage.setItem(...keys[0]); localStorage.setItem(...keys[1]);
    await new Promise(done => { const r = indexedDB.open('ctt_saved_copies'); r.onsuccess = () => { const t = r.result.transaction('copies','readwrite'); t.objectStore('copies').put({...c, state:'new'}); t.oncomplete = () => { r.result.close(); done(); }; }; })`);
  await start.go(`${HOME}/app/training`);
  await start.until(`${settled} && ${MASTERED} === 12`, "the import to finish");
  same(await start.js("return /You also have/.test(document.body.innerText)"), false, "treated as a conflict");
});

await check("www: trained on in an old www tab after the move, that is kept too", async (visitor) => {
  await seed(visitor, WWW, progress(5));
  const page = await visitor.open(`${WWW}/app/training`);
  await page.until(`location.origin === '${HOME}' && ${MASTERED} === 5`, "the move");
  await page.js("localStorage.ctt_later = 'here'");
  await seed(visitor, WWW, progress(6));
  await page.go(`${WWW}/app/training`);
  await page.until("/You also have progress from www[^]*5 puzzles mastered[^]*6 puzzles mastered/.test(document.body.innerText)", "the question");
  same(await page.js(`return [${MASTERED}, localStorage.ctt_later]`), [5, "here"], "bare domain untouched");
});

await check("www: a browser that is full to the last byte", async (visitor) => {
  // Compared by digest inside the page: megabytes do not fit through the debugger.
  const digest = "[...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(Object.entries(localStorage).sort()))))].join()";
  const blank = async (origin, script) => {
    const page = await visitor.open(`${origin}/manifest.json`);
    await page.until("document.readyState === 'complete'", "a blank page");
    const result = await page.js(script);
    await page.close();
    return result;
  };
  await seed(visitor, WWW, progress(11));
  const [size, before] = await blank(WWW, `let size = 0; for (let part = 1 << 20; part >= 1;) { try { localStorage.ctt_big = 'x'.repeat(size + part); size += part; } catch { part = Math.floor(part / 2); } } return [size, ${digest}]`);
  const page = await visitor.open(`${WWW}/app/training-plan`);
  await page.until(`location.origin === '${HOME}' && ${settled}`, "the move", 40_000);
  same(await page.js(`return [${MASTERED}, localStorage.ctt_big?.length]`), [11, size], "arrived");
  same(await blank(WWW, `return ${digest}`), before, "data left on www");
  // There was no room for www's own note, so it is sent again and must be recognised.
  await page.go(`${WWW}/app/training-plan`);
  await page.until(`location.origin === '${HOME}' && ${settled}`, "a second visit", 40_000);
  same(await page.js(`return (await ${COPIES}).length`), 1, "copies");
  return `${(size / 1e6).toFixed(1)} million characters`;
});

await check("www: ?stay opens www's own data without moving", async (visitor) => {
  await seed(visitor, WWW, progress(8));
  const page = await visitor.open(`${WWW}/app/training-plan?stay`);
  await page.until(settled, "the app");
  await sleep(500);
  same(await page.js(`return [location.origin, ${MASTERED}, localStorage.ctt_handed_over ?? null, /couldn't be moved/.test(document.body.innerText)]`), [WWW, 8, null, false], "on www");
});

await check("www: data from any other address is ignored", async (visitor) => {
  await seed(visitor, HOME, {});
  const page = await visitor.open(`${PREVIEW}/manifest.json`);
  await page.until("document.readyState === 'complete'", "a blank page");
  // The preview address is outside frame-ancestors, so use a window instead of a frame.
  await page.js(`const w = open('${HOME}/from-www'); await new Promise(r=>setTimeout(r,2500)); w.postMessage({type:'ctt-from-www:data',id:'x',keys:{ctt_custom_username:'evil'}},'*'); await new Promise(r=>setTimeout(r,800)); w.close()`);
  same(await saved(visitor, HOME), {}, "bare domain");
});

await check("www: nothing of this runs on other addresses", async (visitor) => {
  await seed(visitor, PREVIEW, progress(2));
  const page = await visitor.open(`${PREVIEW}/app/training-plan`);
  await page.until(settled, "the app");
  await sleep(1000);
  same(await page.js(`return [location.origin, ${MASTERED}, localStorage.ctt_handed_over ?? null, document.querySelectorAll('iframe').length]`), [PREVIEW, 2, null, 0], "stays put");
});

await net.close();
if (net.unknown.size) console.log(`asked for other hosts (all blocked): ${[...net.unknown].join(", ")}`);
console.log(failed ? `\n${failed} failed` : "\nall fine");
process.exit(failed ? 1 : 0);
