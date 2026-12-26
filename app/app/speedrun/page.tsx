import { Suspense } from "react";
import Speedrun from "@/components/Speedrun";

export const metadata = {
  title: "Speedrun — ChessTrainer",
};

export default function SpeedrunPage() {
  return (
    <Suspense>
      <Speedrun />
    </Suspense>
  );
}
