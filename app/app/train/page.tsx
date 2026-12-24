import { Suspense } from "react";
import TrainSetClient from "@/components/TrainSetClient";

export const metadata = {
  title: "Train — ChessTrainer",
  description: "Train a custom puzzle set shared by a chess creator.",
};

// The code is in the query (?code=FORK01) because a static site has one file
// per page and codes are made up freely. The host redirects /app/train/FORK01.
export default function TrainPage() {
  return (
    <Suspense fallback={
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "400px" }}>
        <div style={{ color: "#94a3b8", fontSize: "1rem" }}>Loading puzzle set...</div>
      </div>
    }>
      <TrainSetClient />
    </Suspense>
  );
}
