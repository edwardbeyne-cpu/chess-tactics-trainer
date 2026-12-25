"use client";

/** The moves that swung the player's own Chess.com games, to redo until they are mastered. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CARD, className, CLASS_NAME, gameDate, H1, KIND_NAME, MomentPractice, moveName, PRIMARY, QUIET, tacticName, TEXT } from "@/components/MomentPractice";
import MissedCard, { inDays } from "@/components/MissedCard";
import { studyOrder } from "@/lib/study-log";
import { countKinds, daysUntil, itemsOf, pickSession, SESSION_SIZE, standings, stateOf, type Item, type KindCount, type Standing } from "@/lib/moment-practice";
import { loadAttempts, MOMENT_LOG_KEY, type Attempt } from "@/lib/moment-log";
import { gameUrl, loadGames, type CheckedGame } from "@/lib/moment-store";
import { getSyncState, startSync, subscribeSync, type SyncState } from "@/lib/moment-sync";
import type { Kind } from "@/lib/moments";
import { getUsername } from "@/lib/profile";
import { sync as devices } from "@/lib/sync/client";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const GAMES_SHOWN = 10;

interface Data {
  games: CheckedGame[];
  items: Item[];
  log: Attempt[];
  standing: Map<string, Standing>;
  /** When this was read: what is due depends on it. */
  now: number;
}

function takeData(username: string): Data {
  const games = loadGames(username);
  const log = loadAttempts();
  return { games, items: itemsOf(games), log, standing: standings(log), now: Date.now() };
}

interface Filter { kind: Kind | null; timeClass: string | null }
const NO_FILTER: Filter = { kind: null, timeClass: null };
const fits = (f: Filter) => (i: Item) =>
  (f.kind === null || i.moment.kind === f.kind) && (f.timeClass === null || i.game.timeClass === f.timeClass);

interface Practice {
  /** A new number for every session, so each starts fresh. */
  key: number;
  title: string;
  items: Item[];
  /** What a next session picks from. Null after reviewing one game, or missed ones. */
  from: Filter | null;
  /** Missed ones that still wait. */
  study?: boolean;
}

/** In the address while a session is open, so that Back leads to the overview. */
const IN_SESSION = "practice";

export default function MyGames() {
  const inSession = useSearchParams().has(IN_SESSION);
  const opened = useRef(false); // a session was started here
  const [username, setUsername] = useState("");
  const [data, setData] = useState<Data | null>(null);
  const [sync, setSync] = useState<SyncState>({ phase: "idle" });
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const [practice, setPractice] = useState<Practice | null>(null);

  useEffect(() => {
    const name = getUsername() ?? "";
    const refresh = () => setData(takeData(name));
    // Saved data only exists in the browser, so it is read after mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUsername(name);
    refresh();
    setSync(getSyncState());
    const stop = subscribeSync((s) => {
      setSync(s);
      // A game was just saved, or everything is done.
      if (s.phase === "done" || (s.phase === "checking" && s.part === 0)) refresh();
    });
    // Another tab found or solved something.
    const onStorage = (e: StorageEvent) => { if (e.key === "ctt_moments" || e.key === MOMENT_LOG_KEY) refresh(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refresh); // a new day may have started
    const stopDevices = devices.onApplied(refresh); // practiced on another device
    if (name) void startSync(name);
    return () => {
      stop();
      stopDevices();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  const open = useCallback((p: Practice) => {
    setPractice(p);
    if (!opened.current) window.history.pushState(null, "", `?${IN_SESSION}=1`);
    opened.current = true;
    window.scrollTo({ top: 0 });
  }, []);
  const close = useCallback(() => {
    opened.current = false;
    setPractice(null);
    setData(takeData(getUsername() ?? ""));
    window.scrollTo({ top: 0 });
  }, []);
  /** Closes first, or a double click would go back twice. */
  const leave = useCallback(() => { close(); window.history.back(); }, [close]);

  useEffect(() => {
    // The browser's Back button, or "My Games" in the menu.
    if (!inSession && opened.current) close();
    // Reloaded, or an old address: there is no session behind it any more.
    if (inSession && !opened.current) window.history.replaceState(null, "", window.location.pathname);
  }, [inSession, close]);

  /** Starts a session of what is due and new. */
  const start = useCallback((from: Filter, title: string) => {
    const latest = takeData(username);
    const ids = pickSession(latest.items.filter(fits(from)), latest.log);
    const byId = new Map(latest.items.map((i) => [i.id, i]));
    setData(latest);
    if (ids.length > 0) open({ key: Date.now(), title, from, items: ids.map((id) => byId.get(id)!) });
    else if (opened.current) leave();
  }, [username, open, leave]);

  /** Reads again first: at midnight the ones that waited have become ready. */
  const openMissed = useCallback((study: boolean) => {
    const latest = takeData(username);
    setData(latest);
    const items = study ? toStudy(latest) : missedOf(latest).filter((m) => stateOf(m.standing, latest.now) === "due").map((m) => m.item);
    if (items.length > 0) open({ key: Date.now(), title: study ? "Study" : "Missed", from: null, items, study });
  }, [username, open]);

  const review = useCallback((items: Item[], title: string) => {
    open({ key: Date.now(), title, from: null, items });
  }, [open]);

  if (!data) return <div style={{ minHeight: "60vh", display: "grid", placeItems: "center", color: "#94a3b8" }}>Loading…</div>;
  if (practice && inSession) {
    const { from, title } = practice;
    return <MomentPractice key={practice.key} items={practice.items} title={title} study={practice.study} onAgain={from && (() => start(from, title))} onExit={leave} />;
  }

  const again = () => void startSync(username);
  return (
    <div style={{ maxWidth: "860px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "1rem" }}>
      <div>
        <h1 style={H1}>My Games</h1>
        <p style={TEXT}>The moves that swung your own games. Redo each one until you have it.</p>
      </div>
      {data.items.length > 0 && <Today data={data} onStart={() => start(NO_FILTER, "My games")} />}
      <MissedMoments data={data} onOpen={openMissed} />
      <SyncStatus sync={sync} data={data} onAgain={again} />
      {data.items.length > 0 && (
        <Overview data={data} filter={filter} onFilter={setFilter} onStart={start} onReview={review} />
      )}
    </div>
  );
}

// ── Today ───────────────────────────────────────────────────────────────────

function Today({ data, onStart }: { data: Data; onStart: () => void }) {
  const states = data.items.map((i) => stateOf(data.standing.get(i.id), data.now));
  const count = (s: string) => states.filter((x) => x === s).length;
  const [due, fresh, mastered] = [count("due"), count("new"), count("mastered")];
  const next = Math.min(...data.items.map((i) => data.standing.get(i.id)?.dueAt ?? Infinity).filter((t) => t > data.now));
  const size = Math.min(SESSION_SIZE, due + fresh);
  const back = due === 1 ? "A moment you have seen before, back to check it stuck." : "Moments you have seen before, back to check they stuck.";
  const more = fresh === 0 ? "" : fresh === 1 ? " One more is new." : ` Another ${fresh} are new.`;
  return (
    <div style={{ ...CARD, borderColor: due > 0 ? "#fbbf24" : "#2e3a5c", padding: "1.3rem" }}>
      <h2 style={{ ...H1, fontSize: "1.3rem" }}>
        {due > 0 ? `${due} due today` : fresh > 0 ? `${plural(fresh, "new moment")} to work on` : "Done for today"}
      </h2>
      <p style={{ ...TEXT, marginBottom: size > 0 ? "1rem" : 0 }}>
        {due > 0 ? back + more
          : fresh > 0 ? "The biggest swings come first."
          : Number.isFinite(next) ? `The next one comes back ${inDays(daysUntil(next, data.now))}.` : "You have mastered every one of them."}
        {mastered > 0 && size > 0 ? ` ${mastered} mastered so far.` : ""}
      </p>
      {size > 0 && <button style={PRIMARY} onClick={onStart}>Practice {plural(size, "moment")}</button>}
    </div>
  );
}

// ── Missed ──────────────────────────────────────────────────────────────────

const seenMisses = (data: Data) => data.items.flatMap((item) => {
  const standing = data.standing.get(item.id);
  return standing && standing.misses > 0 ? [{ item, standing }] : [];
});
/** Soonest first. */
const missedOf = (data: Data) => seenMisses(data).filter((m) => m.standing.missed)
  .sort((a, b) => a.standing.dueAt! - b.standing.dueAt! || b.standing.misses - a.standing.misses);

/** What was not practiced since the miss first, the most missed at the top. */
function toStudy(data: Data): Item[] {
  const waiting = missedOf(data).filter((m) => stateOf(m.standing, data.now) === "waiting")
    .map(({ item, standing: s }) => ({ item, id: item.id, misses: s.misses, lastAt: s.practicedAt ?? s.lastAt, practicedAt: s.practicedAt }));
  return studyOrder(waiting, new Map(waiting.flatMap((m) => (m.practicedAt === null ? [] : [[m.id, m.practicedAt] as const])))).map((m) => m.item);
}

function MissedMoments({ data, onOpen }: { data: Data; onOpen: (study: boolean) => void }) {
  const missed = missedOf(data);
  return (
    <MissedCard
      items={missed.map(({ item, standing }) => ({
        key: item.id, label: `${moveName(item.moment.fen, item.moment.played)} against ${item.game.opponent}`, misses: standing.misses, dueAt: standing.dueAt!,
      }))}
      back={seenMisses(data).length - missed.length}
      how="solve it without help"
      onTry={() => onOpen(false)}
      onStudy={() => onOpen(true)}
    />
  );
}

// ── The check of the games ──────────────────────────────────────────────────

function SyncStatus({ sync, data, onAgain }: { sync: SyncState; data: Data; onAgain: () => void }) {
  const first = data.items.length === 0;
  const saved = data.games.length > 0 ? " The games checked before are still here." : "";
  const button = (label: string) => <button style={{ ...QUIET, flexShrink: 0 }} onClick={onAgain}>{label}</button>;

  if (sync.phase === "idle" || sync.phase === "fetching") return <Line text="Getting your newest games from Chess.com…" big={first} />;
  if (sync.phase === "checking") {
    const share = (sync.game - 1 + sync.part) / sync.games;
    return (
      <div style={CARD} role="status">
        <div style={{ display: "flex", justifyContent: "space-between", gap: "0.8rem", color: "#e2e8f0", fontWeight: 700, marginBottom: "0.55rem" }}>
          <span>{first ? "Looking for the moves that swung your games" : "Checking your new games"}</span>
          <span style={{ color: "#94a3b8", fontWeight: 400, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{sync.game} of {sync.games}</span>
        </div>
        <div style={{ height: "8px", backgroundColor: "#0a0a14", borderRadius: "999px", overflow: "hidden" }}>
          <div style={{ height: "100%", width: `${share * 100}%`, backgroundColor: "#4ade80", transition: "width 0.3s" }} />
        </div>
        <p style={{ ...TEXT, fontSize: "0.88rem", marginTop: "0.55rem" }}>
          {first ? "The engine goes through every move, newest game first. The first moments show up here soon."
            : "You can practice while this runs. Every finished game is kept if you leave."}
        </p>
      </div>
    );
  }
  if (sync.phase === "aside") return <Line text="First your games are checked for Training. This goes on right after." big={first} />;
  if (sync.phase === "elsewhere") return <Line text="Another tab is checking your games. What it finds shows up here." big={first} />;
  if (sync.phase === "offline") return <Line bad text={`Chess.com can't be reached right now.${saved}`} big={first} action={button("Try again")} />;
  if (sync.phase === "failed") return <Line bad text={`The chess engine stopped before all games were checked.${saved}`} big={first} action={button("Try again")} />;
  if (sync.phase === "full") return <Line bad text="This browser's storage is full, so new games can't be saved. What you see here still works." big={first} action={button("Try again")} />;
  if (sync.phase === "empty") return <Line text="There are no standard games on this Chess.com account yet. Play one, then come back." big={first} action={button("Check again")} />;
  const n = data.games.length;
  return first
    ? <Line text={`No big swings in your last ${plural(n, "game")}. New games are checked when you open this page.`} big action={button("Check for new games")} />
    : <Line text={sync.games > 0 ? `Checked ${plural(sync.games, "new game")}.` : "Your newest games are all checked."} action={button("Check for new games")} />;
}

function Line({ text, bad = false, big = false, action }: { text: string; bad?: boolean; big?: boolean; action?: React.ReactNode }) {
  return (
    <div role={bad ? "alert" : "status"} style={{
      ...(big ? { ...CARD, padding: "1.3rem" } : { padding: "0 0.2rem" }),
      display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "0.6rem 1rem",
    }}>
      <span style={{ flex: "1 1 220px", color: bad ? "#fca5a5" : big ? "#e2e8f0" : "#94a3b8", fontSize: big ? "1.02rem" : "0.9rem", lineHeight: 1.5 }}>{text}</span>
      {action}
    </div>
  );
}

// ── What the games show ─────────────────────────────────────────────────────

const MEANING: Record<Kind, string> = {
  material: "Your move gave away a piece, or two pawns and more.",
  theirs: "Your move allowed a fork, a pin, a mate or another tactic.",
  yours: "You had a move that won something, and played another one.",
  slip: "No tactic, but the position got much worse.",
};

function Overview({ data, filter, onFilter, onStart, onReview }: {
  data: Data; filter: Filter; onFilter: (f: Filter) => void;
  onStart: (f: Filter, title: string) => void; onReview: (items: Item[], title: string) => void;
}) {
  const [shown, setShown] = useState(GAMES_SHOWN);
  const classes = useMemo(() => {
    const played = new Set(data.games.map((g) => g.timeClass));
    return [...Object.keys(CLASS_NAME).filter((c) => played.has(c)), ...[...played].filter((c) => !(c in CLASS_NAME))];
  }, [data.games]);
  const games = data.games.filter((g) => filter.timeClass === null || g.timeClass === filter.timeClass);
  const kinds = countKinds(data.items.filter(fits({ kind: null, timeClass: filter.timeClass })));
  const picked = data.items.filter(fits(filter));
  const ready = picked.filter((i) => ["new", "due"].includes(stateOf(data.standing.get(i.id), data.now))).length;
  const listed = filter.kind === null ? games : games.filter((g) => g.moments.some((m) => m.kind === filter.kind));
  const change = (f: Partial<Filter>) => { onFilter({ ...filter, ...f }); setShown(GAMES_SHOWN); };
  const top = kinds[0];

  return (
    <>
      <section>
        <h2 style={{ color: "#e2e8f0", fontSize: "1.1rem", fontWeight: 800, margin: "0.4rem 0 0.2rem" }}>What costs you the most</h2>
        <p style={{ ...TEXT, marginBottom: "0.8rem" }}>
          {top && top.kind !== "slip"
            ? <><strong style={{ color: "#fbbf24" }}>{KIND_NAME[top.kind]}</strong>: {plural(top.count, "time")} in {plural(games.length, filter.timeClass ? `${className(filter.timeClass).toLowerCase()} game` : "game")}. Your win chance fell from {top.before}% to {top.after}% on average.</>
            : `Nothing stands out in ${plural(games.length, "game")}.`}
        </p>
        {classes.length > 1 && (
          <div role="group" aria-label="Kind of game" style={{ display: "flex", flexWrap: "wrap", gap: "0.45rem", marginBottom: "0.8rem" }}>
            {[null, ...classes].map((c) => (
              <Chip key={c ?? "all"} on={filter.timeClass === c} onClick={() => change({ timeClass: c })}>{c === null ? "All games" : className(c)}</Chip>
            ))}
          </div>
        )}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 190px), 1fr))", gap: "0.6rem" }}>
          {kinds.map((k) => (
            <KindCard key={k.kind} k={k} most={k === top && k.kind !== "slip"} on={filter.kind === k.kind} onClick={() => change({ kind: filter.kind === k.kind ? null : k.kind })} />
          ))}
        </div>
      </section>

      <section>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "0.6rem 1rem", margin: "0.4rem 0 0.7rem" }}>
          <h2 style={{ color: "#e2e8f0", fontSize: "1.1rem", fontWeight: 800, margin: 0 }}>
            {filter.kind === null ? "Your games" : `${KIND_NAME[filter.kind]}, by game`}
          </h2>
          {(filter.kind !== null || filter.timeClass !== null) && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
              {ready > 0 && (
                <button style={{ ...PRIMARY, padding: "0.55rem 1rem", fontSize: "0.9rem" }}
                  onClick={() => onStart(filter, filter.kind ? KIND_NAME[filter.kind] : className(filter.timeClass!))}>
                  Practice {Math.min(ready, SESSION_SIZE)} of these
                </button>
              )}
              <button style={QUIET} onClick={() => { onFilter(NO_FILTER); setShown(GAMES_SHOWN); }}>Show all</button>
            </div>
          )}
        </div>
        <div style={{ display: "grid", gap: "0.6rem" }}>
          {listed.slice(0, shown).map((g) => <GameCard key={g.id} game={g} kind={filter.kind} data={data} onReview={onReview} />)}
          {listed.length === 0 && <p style={TEXT}>No game fits this choice.</p>}
        </div>
        {listed.length > shown && (
          <button style={{ ...QUIET, marginTop: "0.8rem" }} onClick={() => setShown(shown + 20)}>Show more games ({listed.length - shown} left)</button>
        )}
      </section>
    </>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} aria-pressed={on} style={{
      ...QUIET, padding: "0.4rem 0.8rem", borderRadius: "999px", fontSize: "0.85rem",
      borderColor: on ? "#4ade80" : "#3a4a6a", color: on ? "#4ade80" : "#cbd5e1", backgroundColor: on ? "#0d2218" : "transparent",
    }}>
      {children}
    </button>
  );
}

function KindCard({ k, most, on, onClick }: { k: KindCount; most: boolean; on: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} aria-pressed={on} title={on ? "Show all kinds" : `Show only: ${KIND_NAME[k.kind]}`} style={{
      ...CARD, padding: "0.8rem 0.95rem", textAlign: "left", cursor: "pointer", font: "inherit",
      display: "flex", flexDirection: "column", gap: "0.25rem",
      borderColor: on ? "#4ade80" : most ? "#fbbf24" : "#2e3a5c", backgroundColor: on ? "#0d2218" : "#13132b",
    }}>
      <span style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "0.5rem" }}>
        <span style={{ color: "#e2e8f0", fontWeight: 700 }}>{KIND_NAME[k.kind]}</span>
        <span style={{ color: most ? "#fbbf24" : "#e2e8f0", fontWeight: 800, fontSize: "1.2rem", fontVariantNumeric: "tabular-nums" }}>{k.count}</span>
      </span>
      <span style={{ color: "#94a3b8", fontSize: "0.84rem", lineHeight: 1.45, flex: 1 }}>{MEANING[k.kind]}</span>
      <span style={{ color: "#cbd5e1", fontSize: "0.82rem" }}>Win chance {k.before}% to {k.after}% on average</span>
    </button>
  );
}

const RESULT = { won: { text: "Won", color: "#4ade80" }, lost: { text: "Lost", color: "#fca5a5" }, drawn: { text: "Drawn", color: "#cbd5e1" } };

function GameCard({ game, kind, data, onReview }: {
  game: CheckedGame; kind: Kind | null; data: Data; onReview: (items: Item[], title: string) => void;
}) {
  const items = itemsOf([game]).filter((i) => kind === null || i.moment.kind === kind);
  const result = RESULT[game.result];
  return (
    <div style={{ ...CARD, padding: "0.8rem 0.95rem" }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "0.5rem 1rem" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ color: "#e2e8f0", fontWeight: 700, overflowWrap: "anywhere" }}>
            <span style={{ color: result.color }}>{result.text}</span> against {game.opponent}{game.opponentRating !== null ? ` (${game.opponentRating})` : ""}
          </div>
          <div style={{ color: "#94a3b8", fontSize: "0.85rem" }}>
            {gameDate(game)}, {className(game.timeClass).toLowerCase()}
            {game.id.includes("/") && <>, <a href={gameUrl(game)} target="_blank" rel="noreferrer" style={{ color: "#93c5fd" }}>open the game</a></>}
          </div>
        </div>
        {items.length > 0 && (
          <button style={QUIET} aria-label={`Review the game against ${game.opponent}`} onClick={() => onReview(items, `Against ${game.opponent}`)}>
            Review {items.length > 1 ? `${items.length} moments` : "1 moment"}
          </button>
        )}
      </div>
      {items.length === 0 ? <div style={{ color: "#7c8aa0", fontSize: "0.86rem", marginTop: "0.4rem" }}>No big swings.</div> : (
        <ul style={{ listStyle: "none", padding: 0, margin: "0.5rem 0 0" }}>
          {items.map((i) => <MomentRow key={i.id} item={i} standing={data.standing.get(i.id)} now={data.now} />)}
        </ul>
      )}
    </div>
  );
}

function MomentRow({ item, standing, now }: { item: Item; standing?: Standing; now: number }) {
  const m = item.moment;
  const state = stateOf(standing, now);
  const badge = state === "new" ? { text: "New", color: "#93c5fd" } : state === "due" ? { text: standing!.missed ? "Ready to try" : "Due", color: "#fbbf24" }
    : state === "mastered" ? { text: "Mastered", color: "#4ade80" }
    : { text: `${standing!.missed ? "Missed, ready" : "Back"} ${inDays(daysUntil(standing!.dueAt!, now))}`, color: standing!.missed ? "#fca5a5" : "#94a3b8" };
  // The tactic and the better move stay hidden until the first try: they give it away.
  const tactic = state === "new" ? null : tacticName(m);
  return (
    <li style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "0.1rem 0.8rem", padding: "0.4rem 0", borderTop: "1px solid #1e2a3a", fontSize: "0.88rem" }}>
      <span style={{ color: "#94a3b8", minWidth: "4.2rem" }}>Move {Math.floor(m.ply / 2) + 1}</span>
      <span style={{ color: "#e2e8f0", flex: "1 1 170px" }}>
        {KIND_NAME[m.kind]}{tactic ? <span style={{ color: "#94a3b8" }}> ({tactic})</span> : null}
        {state !== "new" && <span style={{ color: "#94a3b8" }}>, you played {moveName(m.fen, m.played)}</span>}
        {m.clock !== undefined && <span style={{ color: "#94a3b8" }}>, in time trouble</span>}
      </span>
      <span style={{ color: "#cbd5e1", fontVariantNumeric: "tabular-nums" }}>{m.before}% to {m.after}%</span>
      <span style={{ color: badge.color, fontWeight: 600, minWidth: "5.6rem", marginLeft: "auto", textAlign: "right" }}>{badge.text}</span>
    </li>
  );
}
