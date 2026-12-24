import type { NextConfig } from "next";

// In production the sync API is served next to the site under /api/sync. The
// site itself is only files, so forwarding exists for `next dev` alone.
const syncDevApi = process.env.NODE_ENV === "development" ? process.env.SYNC_DEV_API : undefined;

const nextConfig: NextConfig = {
  // Everything runs in the browser, so the build is plain files that any
  // static host can serve (Vercel today, S3 behind CloudFront next).
  output: "export",
  // Transpile chessground (ESM package)
  transpilePackages: ["chessground"],
  ...(syncDevApi && {
    rewrites: async () => [{ source: "/api/sync/:path*", destination: `${syncDevApi}/api/sync/:path*` }],
  }),
};

export default nextConfig;
