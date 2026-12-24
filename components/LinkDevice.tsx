"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { downloadCopy } from "@/components/SyncCard";
import { problemText, sync, timeAgo, useNow } from "@/lib/sync/client";
import type { Credentials } from "@/lib/sync/api";
import { parseLink } from "@/lib/sync/link";
import { readLink, safetyCopies, type SafetyCopy } from "@/lib/sync/local";
import { completeJoin, previewJoin, type JoinPreview, type Side, type SideSummary } from "@/lib/sync/setup";

const H1: React.CSSProperties = { color: "#e2e8f0", fontSize: "1.5rem", fontWeight: 800, lineHeight: 1.25, margin: "0 0 0.6rem" };
const TEXT: React.CSSProperties = { color: "#94a3b8", fontSize: "0.98rem", lineHeight: 1.55, margin: "0 0 1.2rem" };
const PRIMARY: React.CSSProperties = {
  display: "block", width: "100%", boxSizing: "border-box", padding: "0.9rem", borderRadius: "10px", border: "none", textAlign: "center",
  backgroundColor: "#4ade80", color: "#0f0f1a", fontWeight: 800, fontSize: "1rem", textDecoration: "none", cursor: "pointer",
};

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

type Step =
  | { name: "enter" }
  | { name: "looking" }
  | { name: "found"; preview: JoinPreview }
  | { name: "linked"; already: boolean; copy: SafetyCopy | null };

function describe(side: SideSummary, now: number): string[] {
  return [
    side.sets.join(", "),
    `${plural(side.mastered, "puzzle")} mastered`,
    side.lastTrained ? `Last trained ${timeAgo(side.lastTrained, now)}` : "Not trained yet",
  ];
}

function SideOption({ title, lines, name, more, chosen, onChoose }: {
  title: string; lines: string[]; name: string | null; more: boolean; chosen: boolean; onChoose: () => void;
}) {
  return (
    <button
      role="radio" aria-checked={chosen} onClick={onChoose}
      style={{
        flex: "1 1 180px", textAlign: "left", padding: "0.9rem 1rem", borderRadius: "10px", cursor: "pointer", font: "inherit",
        backgroundColor: chosen ? "#0d2218" : "#0d1621", border: `2px solid ${chosen ? "#4ade80" : "#2e3a5c"}`,
      }}
    >
      <span style={{ display: "block", color: "#e2e8f0", fontWeight: 700, marginBottom: "0.35rem" }}>{title}{name ? ` (${name})` : ""}</span>
      {lines.map((line) => <span key={line} style={{ display: "block", color: "#94a3b8", fontSize: "0.88rem", lineHeight: 1.55 }}>{line}</span>)}
      {more && <span style={{ display: "block", color: "#4ade80", fontSize: "0.82rem", marginTop: "0.35rem" }}>More progress</span>}
    </button>
  );
}

/** Where the private link leads: shows what is behind it, then links this device. */
export default function LinkDevice() {
  const now = useNow();
  const [step, setStep] = useState<Step>({ name: "enter" });
  const [pasted, setPasted] = useState("");
  const [keep, setKeep] = useState<Side>("shared");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unanswered, setUnanswered] = useState<Credentials | null>(null);
  const [opened, setOpened] = useState(false); // and not pasted

  const look = useCallback(async (who: Credentials) => {
    setUnanswered(null);
    setError(null);
    const link = readLink();
    if (link?.profile === who.profile && link.secret === who.secret) {
      setStep({ name: "linked", already: true, copy: null });
      return;
    }
    setStep({ name: "looking" });
    try {
      const preview = await previewJoin(who);
      setKeep(preview.suggested);
      setStep({ name: "found", preview });
    } catch (e) {
      setError(problemText(e));
      setUnanswered(who); // the address no longer has it, so "Try again" must
      setStep({ name: "enter" });
    }
  }, []);

  useEffect(() => {
    const takeFromAddress = () => {
      const { hash, pathname } = window.location;
      if (!hash) return;
      const who = parseLink(hash);
      // Out of the address bar at once, so it is not bookmarked, shared or seen by accident.
      const clean = () => window.history.replaceState(null, "", pathname);
      clean();
      setTimeout(clean); // the router keeps its own copy of the address until it is told as well
      if (who) {
        setOpened(true);
        void look(who);
      } else setError("That isn't a complete link. Copy it again on the other device.");
    };
    takeFromAddress();
    window.addEventListener("hashchange", takeFromAddress);
    return () => window.removeEventListener("hashchange", takeFromAddress);
  }, [look]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const who = parseLink(pasted);
    if (!who) return setError("That isn't a complete link. Copy it again on the other device.");
    setPasted("");
    setOpened(false);
    void look(who);
  }

  async function join(preview: JoinPreview) {
    setBusy(true);
    setError(null);
    try {
      await completeJoin(sync, preview, keep);
      const copy = preview.plan === "ask" ? safetyCopies()[0] ?? null : null;
      if (copy) downloadCopy(copy);
      setStep({ name: "linked", already: false, copy });
    } catch (e) {
      setError(problemText(e));
    }
    setBusy(false);
  }

  const problem = error && <div role="alert" style={{ color: "#fca5a5", fontSize: "0.92rem", lineHeight: 1.5, margin: "0 0 1rem" }}>{error}</div>;

  return (
    <div style={{ maxWidth: "480px", margin: "clamp(1rem, 8vh, 5rem) auto 0" }}>
      {step.name === "looking" && <p style={{ ...TEXT, textAlign: "center" }}>Looking up your training…</p>}

      {step.name === "enter" && (
        <>
          <h1 style={H1}>Link this device</h1>
          <p style={TEXT}>
            On the device you already train on, open Settings, then &quot;Your devices&quot;. Scan the QR code with your phone&apos;s camera, or paste the link here.
          </p>
          {problem}
          {unanswered && <button style={{ ...PRIMARY, marginBottom: "1.2rem" }} onClick={() => void look(unanswered)}>Try again</button>}
          <form onSubmit={submit}>
            <label htmlFor="private-link" style={{ display: "block", color: "#e2e8f0", fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.4rem" }}>Private link</label>
            <input
              id="private-link" value={pasted} onChange={(e) => { setPasted(e.target.value); setError(null); }}
              autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
              style={{
                width: "100%", boxSizing: "border-box", padding: "0.85rem 1rem", fontSize: "1rem", color: "#e2e8f0",
                backgroundColor: "#0d1621", border: "1px solid #3a4a6a", borderRadius: "10px", marginBottom: "0.9rem",
              }}
            />
            <button type="submit" disabled={!pasted.trim()} style={{ ...PRIMARY, opacity: pasted.trim() ? 1 : 0.55 }}>Continue</button>
          </form>
        </>
      )}

      {step.name === "found" && step.preview.plan !== "ask" && (
        <>
          <h1 style={H1}>{step.preview.there.username ? `Train as ${step.preview.there.username} on this device?` : "Link this device?"}</h1>
          <p style={TEXT}>{describe(step.preview.there, now).join(". ")}. From now on, your devices share sets, progress, reviews and settings.</p>
          {problem}
          <button disabled={busy} onClick={() => join(step.preview)} style={{ ...PRIMARY, opacity: busy ? 0.55 : 1 }}>
            {busy ? "Linking…" : "Link this device"}
          </button>
        </>
      )}

      {step.name === "found" && step.preview.plan === "ask" && (
        <>
          <h1 style={H1}>Which progress do you want to keep?</h1>
          <p style={TEXT}>
            Both sides have sets of their own with different puzzles, so they can&apos;t be combined. The one you don&apos;t keep is saved as a backup file first.
          </p>
          <div role="radiogroup" aria-label="Which progress to keep" style={{ display: "flex", flexWrap: "wrap", gap: "0.7rem", marginBottom: "1rem" }}>
            {(["here", "shared"] as const).map((side) => {
              const { here, there, suggested } = step.preview;
              const names = here.username !== there.username;
              const summary = side === "here" ? here : there;
              return (
                <SideOption
                  key={side} title={side === "here" ? "This device" : "Your linked devices"} lines={describe(summary, now)} name={names ? summary.username : null}
                  more={suggested === side} chosen={keep === side} onChoose={() => setKeep(side)}
                />
              );
            })}
          </div>
          <p style={{ ...TEXT, fontSize: "0.9rem" }}>
            {keep === "here"
              ? "This device's progress replaces what is on your other linked devices. They keep a copy too."
              : "The sets on this device are replaced by the ones from your linked devices."}
          </p>
          {problem}
          <button disabled={busy} onClick={() => join(step.preview)} style={{ ...PRIMARY, opacity: busy ? 0.55 : 1 }}>
            {busy ? "Linking…" : keep === "here" ? "Keep this device's progress" : "Keep the shared progress"}
          </button>
        </>
      )}

      {step.name === "linked" && (
        <>
          <h1 style={{ ...H1, color: "#4ade80" }}>{step.already ? "This device is already linked" : "This device is linked"}</h1>
          <p style={TEXT}>What you train here shows up on your other devices, and the other way round.</p>
          {step.copy && (
            <p style={TEXT}>
              The progress you didn&apos;t keep was downloaded as a backup file. It also stays in Settings under &quot;Your devices&quot;.{" "}
              <button
                onClick={() => step.copy && downloadCopy(step.copy)}
                style={{ background: "none", border: "none", padding: 0, color: "#93c5fd", font: "inherit", textDecoration: "underline", cursor: "pointer" }}
              >
                Download it again
              </button>
            </p>
          )}
          {/* A page can clean its address bar, but not the browser's history. */}
          {opened && (
            <p style={{ ...TEXT, fontSize: "0.9rem" }}>
              The private link is still in this browser&apos;s history. If other people use this device, delete it there. Next time, paste the link instead of opening it.
            </p>
          )}
          <Link href="/app/training" style={PRIMARY}>Start training</Link>
        </>
      )}
    </div>
  );
}
