import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Everything runs in the browser, so the build is plain files that any
  // static host can serve (Vercel today, S3 behind CloudFront next).
  output: "export",
  // Transpile chessground (ESM package)
  transpilePackages: ["chessground"],
};

export default nextConfig;
