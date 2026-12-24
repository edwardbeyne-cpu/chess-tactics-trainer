"use client";

import { useEffect, useState } from "react";
import { toBackup } from "@/lib/backup";
import { describeKeys, listCopies, switchToCopy, type SavedCopy } from "@/lib/saved-copies";
import { downloadFile } from "@/lib/storage";
import { isLinked } from "@/lib/sync/client";

const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** "eddy · 140 puzzles mastered · last trained 24 Dec 2026" */
export function summaryLine(keys: Record<string, string>): string {
  const s = describeKeys(keys);
  return [
    s.username,
    `${s.mastered} ${s.mastered === 1 ? "puzzle" : "puzzles"} mastered`,
    s.lastTrainedAt ? `last trained ${day(s.lastTrainedAt)}` : "not trained yet",
  ].filter(Boolean).join(" · ");
}

export function copyButton(primary: boolean): React.CSSProperties {
  return {
    backgroundColor: primary ? "#4ade80" : "transparent", color: primary ? "#0f0f1a" : "#cbd5e1",
    border: primary ? "1px solid #4ade80" : "1px solid #3a4a6a", borderRadius: "8px",
    padding: "0.55rem 1rem", fontSize: "0.88rem", fontWeight: 600, cursor: "pointer",
  };
}

/** Progress kept aside, for example from www. Shows nothing when there is none. */
export default function SavedCopies() {
  const [copies, setCopies] = useState<SavedCopy[]>([]);
  const [error, setError] = useState(false);

  useEffect(() => {
    listCopies().then(setCopies).catch(() => { /* no copies to offer */ });
  }, []);

  if (copies.length === 0) return null;

  async function use(copy: SavedCopy) {
    const sure = window.confirm(
      "Use this progress?\n\nIt replaces what is saved in this browser now. The current progress is kept here as a copy, so you can switch back." +
      (isLinked() ? "\n\nThis device also stops syncing, so your other devices keep what they have." : "")
    );
    if (!sure) return;
    if (await switchToCopy(copy)) window.location.reload();
    else setError(true);
  }

  return (
    <div style={{ backgroundColor: "#1a1a2e", border: "1px solid #2e3a5c", borderRadius: "12px", padding: "1.25rem 1.5rem", margin: "0 0 1.5rem", textAlign: "left" }}>
      <div style={{ color: "#e2e8f0", fontWeight: "bold", fontSize: "1rem", marginBottom: "0.25rem" }}>Saved copies</div>
      <div style={{ color: "#94a3b8", fontSize: "0.85rem", marginBottom: "0.5rem" }}>Progress kept aside in this browser.</div>
      {copies.map((copy) => (
        <div key={copy.id} style={{ borderTop: "1px solid #2e3a5c", padding: "0.75rem 0" }}>
          <div style={{ color: "#e2e8f0", fontSize: "0.92rem" }}>From {copy.from}, saved {day(copy.savedAt)}</div>
          <div style={{ color: "#94a3b8", fontSize: "0.85rem", margin: "0.15rem 0 0.6rem" }}>{summaryLine(copy.keys)}</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
            <button onClick={() => void use(copy)} style={copyButton(false)}>Use this progress</button>
            <button
              onClick={() => downloadFile(
                `chess-trainer-copy-${new Date(copy.savedAt).toISOString().slice(0, 10)}.json`,
                JSON.stringify(toBackup(copy.keys, copy.savedAt), null, 2),
                "application/json"
              )}
              style={copyButton(false)}
            >
              Download
            </button>
          </div>
        </div>
      ))}
      {error && <div role="alert" style={{ color: "#fca5a5", fontSize: "0.85rem", marginTop: "0.5rem" }}>That didn&apos;t work. Nothing was changed.</div>}
    </div>
  );
}
