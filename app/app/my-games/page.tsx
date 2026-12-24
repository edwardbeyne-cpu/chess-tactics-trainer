import { Suspense } from "react";
import MyGames from "@/components/MyGames";

export const metadata = {
  title: "My Games — ChessTrainer",
};

export default function MyGamesPage() {
  return (
    <Suspense>
      <MyGames />
    </Suspense>
  );
}
