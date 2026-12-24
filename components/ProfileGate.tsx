"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { connectProfile, getUsername, refreshProfile } from "@/lib/profile";
import SavedCopies from "@/components/SavedCopies";
import { parseBackup, restoreBackup } from "@/lib/backup";
import { isLinked, sync } from "@/lib/sync/client";
import { SYNC_ENABLED } from "@/lib/sync/link";

/** How long a linked device waits for a newer game check before looking for one itself. */
const PULL_FIRST_MS = 8_000;

/**
 * Shows the app once we know whose games to train on, and the connect screen
 * until then. Everything downstream (level, Set 1) depends on the username.
 */
export default function ProfileGate({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<"loading" | "connect" | "ready">("loading");
  const pathname = usePathname();
  const linking = SYNC_ENABLED && /^\/app\/link\/?$/.test(pathname);
  const refreshed = useRef(false);

  useEffect(() => (SYNC_ENABLED ? sync.start() : undefined), []);

  useEffect(() => {
    // Read after mount: the server render cannot know what this browser saved.
    const known = getUsername() !== null;
    if (known && !linking && !refreshed.current) {
      refreshed.current = true;
      if (isLinked()) void Promise.race([sync.sync(), new Promise((r) => setTimeout(r, PULL_FIRST_MS))]).then(refreshProfile);
      else refreshProfile();
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState(known ? "ready" : "connect");
  }, [linking]); // linking a device can be what makes the player known

  // A new device has no player yet: the private link is what brings one.
  if (state === "ready" || (linking && state !== "loading")) return <>{children}</>;
  if (state === "connect") return <ConnectScreen onConnected={() => setState("ready")} />;
  return (
    <div style={{ minHeight: "60vh", display: "grid", placeItems: "center", color: "#94a3b8" }}>Loading…</div>
  );
}

function ConnectScreen({ onConnected }: { onConnected: () => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    const result = await connectProfile(name);
    setBusy(false);
    if (result.ok) onConnected();
    else setError(result.error);
  }

  async function restore(file: File) {
    const backup = parseBackup(await file.text());
    if (!backup) setError("That isn't a backup file from this app.");
    else if (!restoreBackup(backup)) setError("The backup doesn't fit in this browser's storage.");
    else window.location.reload();
  }

  return (
    <div style={{ maxWidth: "440px", margin: "clamp(1.5rem, 10vh, 6rem) auto 0" }}>
      <h1 style={{ color: "#e2e8f0", fontSize: "1.7rem", fontWeight: 800, lineHeight: 1.2, margin: "0 0 0.6rem" }}>
        Train on puzzles picked from your own chess
      </h1>
      <p style={{ color: "#94a3b8", fontSize: "1rem", lineHeight: 1.55, margin: "0 0 1.5rem" }}>
        Enter your Chess.com username. Your recent games get checked for missed tactics,
        then 200 puzzles are picked for your level.
      </p>
      <form onSubmit={submit}>
        <label htmlFor="chesscom-username" style={{ display: "block", color: "#e2e8f0", fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.4rem" }}>
          Chess.com username
        </label>
        <input
          id="chesscom-username"
          value={name}
          onChange={(e) => { setName(e.target.value); setError(null); }}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoComplete="username"
          aria-describedby={error ? "connect-error" : undefined}
          style={{
            width: "100%", padding: "0.85rem 1rem", fontSize: "1.05rem", color: "#e2e8f0",
            backgroundColor: "#0d1621", border: `1px solid ${error ? "#ef4444" : "#3a4a6a"}`, borderRadius: "10px",
          }}
        />
        {error && (
          <div id="connect-error" role="alert" style={{ color: "#fca5a5", fontSize: "0.9rem", marginTop: "0.5rem" }}>{error}</div>
        )}
        <button
          type="submit"
          disabled={busy || !name.trim()}
          style={{
            width: "100%", marginTop: "0.9rem", padding: "0.9rem", borderRadius: "10px", border: "none",
            backgroundColor: "#4ade80", color: "#0f0f1a", fontWeight: 800, fontSize: "1rem",
            cursor: busy || !name.trim() ? "default" : "pointer", opacity: busy || !name.trim() ? 0.55 : 1,
          }}
        >
          {busy ? "Finding you on Chess.com…" : "Get my puzzles"}
        </button>
      </form>
      <p style={{ color: "#94a3b8", fontSize: "0.88rem", lineHeight: 1.55, marginTop: "1rem" }}>
        No password needed. Your games on Chess.com are public.
      </p>
      <p style={{ color: "#94a3b8", fontSize: "0.88rem", marginTop: "1.5rem", paddingTop: "1.25rem", borderTop: "1px solid #2e3a5c" }}>
        {SYNC_ENABLED ? (
          <>
            Already training on another device?{" "}
            <Link href="/app/link" style={{ color: "#93c5fd", textDecoration: "underline" }}>Link this one</Link> or{" "}
          </>
        ) : "Trained on another computer? "}
        <button
          onClick={() => fileRef.current?.click()}
          style={{ background: "none", border: "none", padding: 0, color: "#93c5fd", font: "inherit", textDecoration: "underline", cursor: "pointer" }}
        >
          {SYNC_ENABLED ? "restore a backup file" : "Restore a backup file"}
        </button>
      </p>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void restore(f);
          e.target.value = "";
        }}
      />
      <div style={{ marginTop: "1.5rem" }}><SavedCopies /></div>
    </div>
  );
}
