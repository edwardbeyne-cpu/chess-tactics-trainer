"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const mainNavItems: Array<{ href: string; label: string }> = [
  { href: "/app/training", label: "Training" },
  { href: "/app/drills", label: "Drills" },
  { href: "/app/defend", label: "Defend" },
  { href: "/app/my-games", label: "My Games" },
  { href: "/app/training-plan", label: "Progress" },
];
/** Next to the settings as an icon where the names don't all fit. */
const AS_ICON = "/app/training-plan";

export default function AppNav() {
  const pathname = usePathname();

  return (
    <nav
      className="nav-bar"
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
      <style>{`
        nav::-webkit-scrollbar { display: none; }
        .nav-icon { display: none !important; }
        @media (max-width: 640px) { .nav-long { display: none; } }
        @media (max-width: 520px) {
          .nav-word { display: none !important; }
          .nav-icon { display: flex !important; }
          .nav-items a { padding-left: clamp(0.1rem, 1.4vw, 0.5rem) !important; padding-right: clamp(0.1rem, 1.4vw, 0.5rem) !important; font-size: clamp(0.75rem, 3.8vw, 0.92rem) !important; }
          .nav-bar { gap: clamp(0.1rem, 1vw, 0.5rem) !important; }
          .nav-side { padding-left: 0.3rem !important; padding-right: 0.3rem !important; }
        }
      `}</style>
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

      <div className="nav-items" style={{ display: "flex", gap: "0.1rem", flex: 1, overflowX: "auto", scrollbarWidth: "none" }}>
        {mainNavItems.map((item) => {
          const isActive = pathname === item.href || (item.href === "/app/training" && pathname === "/app/speedrun");
          return (
            <Link
              key={item.href}
              href={item.href}
              className={item.href === AS_ICON ? "nav-word" : undefined}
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
        href={AS_ICON}
        className="nav-icon nav-side"
        title="Progress"
        aria-label="Progress"
        style={{ color: pathname === AS_ICON ? "#4ade80" : "#94a3b8", padding: "0.5rem", alignItems: "center", flexShrink: 0 }}
      >
        <svg width="19" height="19" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M2 2v16h16" /><path d="M6 13l4-5 3 3 5-7" />
        </svg>
      </Link>

      <Link
        href="/app/settings"
        className="nav-side"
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
