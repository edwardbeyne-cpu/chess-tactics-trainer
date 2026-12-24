"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { downloadFile } from "@/lib/storage";
import { problemText, sync, timeAgo, useNow, useSyncStatus } from "@/lib/sync/client";
import type { SyncPhase } from "@/lib/sync/engine";
import { linkUrl } from "@/lib/sync/link";
import { copyAsFile, dropSafetyCopy, readLink, safetyCopies, type SafetyCopy } from "@/lib/sync/local";
import { replaceLink, turnOn } from "@/lib/sync/setup";

const CARD: React.CSSProperties = {
  backgroundColor: "#1a1a2e", border: "1px solid #2e3a5c", borderRadius: "12px", padding: "1.25rem 1.5rem", marginBottom: "1.5rem",
};
const TEXT: React.CSSProperties = { color: "#94a3b8", fontSize: "0.88rem", lineHeight: 1.55, margin: "0 0 0.9rem" };
const PRIMARY: React.CSSProperties = {
  backgroundColor: "#4ade80", color: "#0f0f1a", border: "none", borderRadius: "8px", padding: "0.6rem 1.1rem",
  fontWeight: 700, fontSize: "0.9rem", cursor: "pointer",
};
const QUIET: React.CSSProperties = {
  backgroundColor: "transparent", color: "#cbd5e1", border: "1px solid #3a4a6a", borderRadius: "8px",
  padding: "0.55rem 1rem", fontSize: "0.88rem", fontWeight: 600, cursor: "pointer",
};
const ROW: React.CSSProperties = { display: "flex", flexWrap: "wrap", gap: "0.6rem", alignItems: "center" };

/** What is wrong, for the states the player can do something about. */
const TROUBLE: Partial<Record<SyncPhase, string>> = {
  offline: "No connection right now. Your progress is saved here and goes out later.",
  auth: "The link was replaced on another device. Open the new link here to keep syncing. Your progress is still on this device.",
  clock: "This device's clock is wrong, so syncing is paused. Set the time to automatic, then reload this page.",
  storage: "This browser's storage is full or blocked, so syncing is paused.",
  update: "Your other devices use a newer version of the app. Reload this page to keep syncing.",
  paused: "Some data on this device couldn't be shared, so syncing is paused. Your progress is still on this device.",
};

function QrCode({ text }: { text: string }) {
  const [code, setCode] = useState<{ size: number; path: string } | null>(null);
  useEffect(() => {
    let gone = false;
    void import("qrcode").then(({ create }) => {
      if (gone) return;
      const { size, data } = create(text, { errorCorrectionLevel: "M" }).modules;
      let path = "";
      for (let i = 0; i < data.length; i++) if (data[i]) path += `M${i % size} ${Math.floor(i / size)}h1v1h-1z`;
      setCode({ size, path });
    });
    return () => { gone = true; };
  }, [text]);
  if (!code) return <div style={{ width: "220px", height: "220px" }} />;
  // Scanners need the dark-on-light colours and the empty border.
  return (
    <svg
      role="img" aria-label="QR code with your private link" shapeRendering="crispEdges"
      viewBox={`-4 -4 ${code.size + 8} ${code.size + 8}`}
      style={{ width: "220px", maxWidth: "100%", backgroundColor: "#ffffff", borderRadius: "8px", display: "block" }}
    >
      <path d={code.path} fill="#000000" />
    </svg>
  );
}

function AddDevice({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* the field below can be copied by hand */ }
  }
  return (
    <div style={{ backgroundColor: "#0d1621", border: "1px solid #2e3a5c", borderRadius: "10px", padding: "1rem", marginBottom: "0.9rem" }}>
      <p style={{ ...TEXT, color: "#e2e8f0" }}>
        Scan this with your phone&apos;s camera, or open the link on your other computer. Each device needs it once.
      </p>
      <QrCode text={url} />
      <div style={{ ...ROW, margin: "0.9rem 0" }}>
        <input
          readOnly value={url} aria-label="Private link" onFocus={(e) => e.target.select()}
          style={{
            flex: "1 1 160px", minWidth: 0, backgroundColor: "#13132b", border: "1px solid #2e3a5c", borderRadius: "8px",
            padding: "0.55rem 0.75rem", color: "#cbd5e1", fontSize: "0.85rem",
          }}
        />
        <button onClick={copy} style={QUIET}>{copied ? "Copied" : "Copy link"}</button>
      </div>
      <p style={{ ...TEXT, color: "#fbbf24", margin: 0 }}>
        Keep this link private. Anyone who has it can see and change your progress. An opened link stays in the browser&apos;s history: on a
        computer that other people use, open this site and paste the link there instead.
      </p>
    </div>
  );
}

function Copies({ copies, onChange }: { copies: SafetyCopy[]; onChange: () => void }) {
  const now = useNow();
  return (
    <div style={{ marginTop: "1rem", paddingTop: "0.9rem", borderTop: "1px solid #2e3a5c" }}>
      <div style={{ color: "#e2e8f0", fontWeight: 600, fontSize: "0.9rem", marginBottom: "0.5rem" }}>Kept from before linking</div>
      {copies.map((c) => (
        <div key={c.savedAt} style={{ ...ROW, justifyContent: "space-between", padding: "0.35rem 0" }}>
          <span style={{ color: "#94a3b8", fontSize: "0.85rem", flex: "1 1 180px" }}>{c.what} ({timeAgo(c.savedAt, now)})</span>
          <span style={ROW}>
            <button style={{ ...QUIET, padding: "0.4rem 0.75rem" }} onClick={() => downloadCopy(c)}>Download</button>
            <button
              style={{ ...QUIET, padding: "0.4rem 0.75rem", color: "#fca5a5" }}
              onClick={() => { if (window.confirm("Delete this copy? This can't be undone.")) { dropSafetyCopy(c.savedAt); onChange(); } }}
            >
              Delete
            </button>
          </span>
        </div>
      ))}
    </div>
  );
}

export function downloadCopy(copy: SafetyCopy): void {
  downloadFile(`chess-trainer-backup-${new Date(copy.savedAt).toISOString().slice(0, 10)}.json`, copyAsFile(copy), "application/json");
}

/** Settings: link this player's devices. Only rendered when the build has sync. */
export default function SyncCard() {
  const status = useSyncStatus();
  const now = useNow();
  const [showLink, setShowLink] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copies, setCopies] = useState(safetyCopies);
  const refreshCopies = () => setCopies(safetyCopies());
  useEffect(() => sync.onApplied(refreshCopies), []);
  // Read each time: the status changes whenever the link does.
  const link = readLink();

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await work(); setShowLink(true); } catch (e) { setError(problemText(e)); }
    setBusy(false);
  }

  return (
    <div id="devices" style={CARD}>
      <div style={{ color: "#e2e8f0", fontWeight: "bold", fontSize: "1rem", marginBottom: "0.35rem" }}>Your devices</div>
      {!link ? (
        <>
          <p style={TEXT}>
            Train on your computer and your phone with the same sets, progress and reviews. No account needed: you link each device once.
          </p>
          <button disabled={busy} onClick={() => run(() => turnOn(sync))} style={{ ...PRIMARY, opacity: busy ? 0.55 : 1 }}>
            {busy ? "Turning on…" : "Turn on sync"}
          </button>
          <p style={{ ...TEXT, margin: "0.9rem 0 0" }}>
            Already on, on another device? Open Settings there and choose &quot;Add a device&quot;, then{" "}
            <Link href="/app/link" style={{ color: "#93c5fd", textDecoration: "underline" }}>paste the link here</Link>.
          </p>
        </>
      ) : (
        <>
          <p role="status" style={{ ...TEXT, color: TROUBLE[status.phase] ? "#fbbf24" : "#94a3b8" }}>
            {TROUBLE[status.phase] ?? (status.syncedAt ? `Synced ${timeAgo(status.syncedAt, now)}.` : "Syncing…")}
            {status.leftOut && " One set couldn't be shared. It stays on this device, and you can keep training it here."}
            {TROUBLE[status.phase] && status.syncedAt ? ` Last synced ${timeAgo(status.syncedAt, now)}.` : ""}
          </p>
          {showLink && status.syncedAt !== null && <AddDevice url={linkUrl(link)} />}
          <div style={ROW}>
            {status.phase === "auth" && <Link href="/app/link" style={{ ...PRIMARY, textDecoration: "none" }}>Enter the new link</Link>}
            {!showLink && status.phase !== "auth" && <button onClick={() => setShowLink(true)} style={PRIMARY}>Add a device</button>}
            {showLink && <button onClick={() => setShowLink(false)} style={QUIET}>Hide the link</button>}
            {status.phase !== "auth" && (
              <>
                <button onClick={() => void sync.sync()} disabled={status.phase === "syncing"} style={QUIET}>Sync now</button>
                <button
                  disabled={busy}
                  style={QUIET}
                  onClick={() => {
                    if (window.confirm("Replace the link?\n\nThe old one stops working at once. Your other devices stop syncing until you open the new link on them. They keep their progress.")) {
                      void run(() => replaceLink(sync));
                    }
                  }}
                >
                  Replace the link
                </button>
              </>
            )}
            <button
              style={QUIET}
              onClick={() => {
                if (!window.confirm("Stop syncing on this device?\n\nEverything you trained stays here. Your other devices keep syncing.")) return;
                sync.unlink();
                setShowLink(false);
              }}
            >
              Stop syncing on this device
            </button>
          </div>
        </>
      )}
      {error && <div role="alert" style={{ color: "#fca5a5", fontSize: "0.88rem", marginTop: "0.8rem" }}>{error}</div>}
      {copies.length > 0 && <Copies copies={copies} onChange={refreshCopies} />}
    </div>
  );
}
