"use client";

import { useEffect } from "react";
import { receiveFromWww } from "@/lib/home-address";

export default function FromWww() {
  useEffect(() => receiveFromWww(), []);
  return (
    <p style={{ padding: "2rem 1rem", textAlign: "center", color: "#94a3b8" }}>
      Nothing to do here.{" "}
      <a href="/app/training" style={{ color: "#93c5fd" }}>Go to training</a>
    </p>
  );
}
