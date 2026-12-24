import type { Metadata } from "next";
import { notFound } from "next/navigation";
import LinkDevice from "@/components/LinkDevice";
import { SYNC_ENABLED } from "@/lib/sync/link";

export const metadata: Metadata = {
  title: "Link a device — ChessTrainer",
  robots: { index: false },
  referrer: "no-referrer",
};

export default function LinkPage() {
  if (!SYNC_ENABLED) notFound();
  return <LinkDevice />;
}
