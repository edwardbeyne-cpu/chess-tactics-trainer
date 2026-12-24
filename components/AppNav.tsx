"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const mainNavItems: Array<{ href: string; label: string }> = [
  { href: "/app/training", label: "Training" },
  { href: "/app/drills", label: "Drills" },
  { href: "/app/my-games", label: "My Games" },
  { href: "/app/training-plan", label: "Progress" },
];

export default function AppNav() {
  const pathname = usePathname();

  return (
    <nav
      style={{
        backgroundColor: "#13132b",
        borderBottom: "1px solid #2e3a5c",
        padding: "0 clamp(0.6rem, 3vw, 1rem)",
        display: "flex",
        alignItems: "center",
        gap: "clamp(0.3rem, 2vw, 1rem)",
        overflowX: "auto",
        WebkitOverflowScrolling: "touch",
        scrollbarWidth: "none",
      }}
    >
      <style>{`nav::-webkit-scrollbar { display: none; } @media (max-width: 430px) { .nav-long { display: none; } }`}</style>
      <Link
        href="/app/training"
        aria-label="Chess Trainer"
        style={{
          color: "#e2e8f0",
          fontWeight: "bold",
          fontSize: "1rem",
          textDecoration: "none",
          padding: "0.9rem 0",
          display: "flex",
          alignItems: "center",
          gap: "0.25rem",
          flexShrink: 0,
          whiteSpace: "nowrap",
        }}
      >
        ♔ <span className="nav-long"><span style={{ color: "#4ade80" }}>Chess</span> Trainer</span>
      </Link>

      <div style={{ display: "flex", gap: "0.1rem", flex: 1, overflowX: "auto", scrollbarWidth: "none" }}>
        {mainNavItems.map((item) => {
          const isActive = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              style={{
                backgroundColor: "transparent",
                borderBottom: isActive ? "2px solid #4ade80" : "2px solid transparent",
                color: isActive ? "#e2e8f0" : "#94a3b8",
                padding: "0.9rem clamp(0.4rem, 2vw, 0.75rem)",
                fontWeight: isActive ? "bold" : "normal",
                fontSize: "0.92rem",
                textDecoration: "none",
                display: "inline-flex",
                alignItems: "center",
                gap: "0.35rem",
                transition: "color 0.15s",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {item.label}
            </Link>
          );
        })}
      </div>

      <Link
        href="/app/settings"
        title="Settings"
        aria-label="Settings"
        style={{
          color: pathname === "/app/settings" ? "#4ade80" : "#64748b",
          textDecoration: "none",
          fontSize: "1.1rem",
          padding: "0.5rem",
          display: "flex",
          alignItems: "center",
          transition: "color 0.15s",
          flexShrink: 0,
        }}
      >
        ⚙️
      </Link>
    </nav>
  );
}
