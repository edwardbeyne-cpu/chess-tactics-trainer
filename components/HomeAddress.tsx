"use client";

import { useEffect, useState } from "react";
import { copyButton, summaryLine } from "@/components/SavedCopies";
import { savedKeys } from "@/lib/backup";
import { isHome, isWww, leaveWww, receiveWaitingCopies } from "@/lib/home-address";
import { listCopies, setCopyState, switchToCopy, type SavedCopy } from "@/lib/saved-copies";
import { isLinked } from "@/lib/sync/client";

/**
 * Holds the app back until its progress is in the right place: opened on www it
 * moves the player to the bare domain, and there it first puts in place what www
 * sent along. See lib/home-address.ts.
 */
export default function HomeAddress({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<"checking" | "moving" | "stuck" | "ready">("checking");

  useEffect(() => {
    async function settle() {
      if (isWww()) {
        setState("moving");
        if (await leaveWww()) return;
        const asked = new URLSearchParams(window.location.search).has("stay");
        setState(asked ? "ready" : "stuck");
      } else {
        if (isHome()) await receiveWaitingCopies();
        setState("ready");
      }
    }
    void settle();
  }, []);

  if (state === "checking" || state === "moving") {
    return (
      <div role="status" style={{ minHeight: "60vh", display: "grid", placeItems: "center", color: "#94a3b8", textAlign: "center" }}>
        {state === "moving" ? "Moving to chesstacticstrainer.com with your progress…" : "Loading…"}
      </div>
    );
  }
  return (
    <>
      {state === "stuck" && (
        <Note>
          Your progress couldn&apos;t be moved to chesstacticstrainer.com just now. Everything is still here, so
          keep training. The app tries again next time you open it.
        </Note>
      )}
      <MovedNote />
      {children}
    </>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <div role="status" style={{ maxWidth: "720px", margin: "0 auto 1.25rem", backgroundColor: "#162030", border: "1px solid #3a4a6a", borderRadius: "12px", padding: "1rem 1.25rem", color: "#cbd5e1", fontSize: "0.92rem", lineHeight: 1.55 }}>
      {children}
    </div>
  );
}

/** Tells the player, once, what happened to the progress from www. */
function MovedNote() {
  const [copy, setCopy] = useState<SavedCopy | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!isHome()) return;
    listCopies()
      .then((all) => setCopy(all.find((c) => c.state === "imported" || c.state === "kept") ?? null))
      .catch(() => { /* nothing to tell */ });
  }, []);

  if (!copy) return null;

  function dismiss() {
    if (copy) void setCopyState(copy, "seen").catch(() => { /* shown again next time */ });
    setCopy(null);
  }

  if (copy.state === "imported") {
    return (
      <Note>
        Your progress from {copy.from} is now here. Use chesstacticstrainer.com from now on.
        <div style={{ marginTop: "0.75rem" }}>
          <button onClick={dismiss} style={copyButton(true)}>OK</button>
        </div>
      </Note>
    );
  }
  return (
    <Note>
      <strong style={{ color: "#e2e8f0" }}>You also have progress from {copy.from}.</strong>
      <div>Nothing was overwritten. Which one do you want to train with?</div>
      <div style={{ marginTop: "0.6rem" }}>Here: {summaryLine(savedKeys())}</div>
      <div>From www: {summaryLine(copy.keys)}</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", margin: "0.75rem 0 0.6rem" }}>
        <button onClick={dismiss} style={copyButton(true)}>Keep the one here</button>
        <button
          onClick={() => void switchToCopy(copy).then((ok) => { if (ok) window.location.reload(); else setFailed(true); })}
          style={copyButton(false)}
        >
          Use the one from www
        </button>
      </div>
      <div style={{ color: "#94a3b8", fontSize: "0.85rem" }}>
        {failed ? "That didn't work. Nothing was changed." : "The other one is kept under Settings, Saved copies."}
        {isLinked() && " If you use the one from www, this device stops syncing and your other devices keep what they have."}
      </div>
    </Note>
  );
}
