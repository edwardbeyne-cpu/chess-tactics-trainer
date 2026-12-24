import Link from "next/link";

export const metadata = {
  title: "Page not found — ChessTrainer",
};

export default function NotFound() {
  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: "1rem", textAlign: "center" }}>
      <div>
        <h1 style={{ color: "#e2e8f0", fontSize: "1.5rem", margin: "0 0 0.5rem" }}>This page doesn&apos;t exist</h1>
        <p style={{ color: "#94a3b8", margin: "0 0 1.25rem" }}>Your progress is safe.</p>
        <Link href="/app/training" style={{ backgroundColor: "#4ade80", color: "#0f0f1a", borderRadius: "10px", padding: "0.75rem 1.5rem", fontWeight: 700, textDecoration: "none" }}>
          Go to training
        </Link>
      </div>
    </main>
  );
}
