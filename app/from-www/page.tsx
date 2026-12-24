import type { Metadata } from "next";
import FromWww from "@/components/FromWww";

export const metadata: Metadata = {
  title: "Moving your progress — ChessTrainer",
  robots: { index: false },
};

// Outside /app on purpose: it runs in a hidden frame on www (see
// lib/home-address.ts), where the app itself must not start.
export default function FromWwwPage() {
  return <FromWww />;
}
