"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

// The app-shell layout's ProfileGate handles the first visit;
// this route just forwards to training.
export default function AppRoot() {
  const router = useRouter();

  useEffect(() => {
    router.replace("/app/training");
  }, [router]);

  return null;
}
