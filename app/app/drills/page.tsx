import { Suspense } from "react";
import Drills from "@/components/Drills";

export const metadata = {
  title: "Drills — ChessTrainer",
};

export default function DrillsPage() {
  return (
    <Suspense>
      <Drills />
    </Suspense>
  );
}
