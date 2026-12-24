import AppNav from "@/components/AppNav";
import HomeAddress from "@/components/HomeAddress";
import ProfileGate from "@/components/ProfileGate";

export default function AppShellLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#0f0f1a" }}>
      <AppNav />
      <main style={{ padding: "clamp(0.5rem, 4vw, 2rem)" }}>
        <HomeAddress>
          <ProfileGate>{children}</ProfileGate>
        </HomeAddress>
      </main>
    </div>
  );
}
