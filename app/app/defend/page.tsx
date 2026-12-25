import { Suspense } from "react";
import Defend from "@/components/Defend";

export const metadata = {
  title: "Defend — ChessTrainer",
};

export default function DefendPage() {
  return (
    <Suspense>
      <Defend />
    </Suspense>
  );
}
