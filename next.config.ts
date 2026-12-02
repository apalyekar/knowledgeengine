import type { NextConfig } from "next";

/**
 * Sent with every response. Nothing in the app is meant to be framed, so framing is refused both ways (the CSP
 * directive for current browsers, X-Frame-Options for older ones). No full Content Security Policy: Next inlines
 * scripts, and a policy without nonces would need 'unsafe-inline', which adds little.
 */
export const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  cacheComponents: true,
  // A self contained server in {distDir}/standalone for the Cloud Run image (Dockerfile). Dev servers ignore it.
  output: "standalone",
  // Browser tests run their own dev server beside a developer's (Next allows one dev server per build folder).
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // Loaded from node_modules at run time: they read worker and font files that a bundle would drop.
  serverExternalPackages: ["pdf-parse", "pdfjs-dist", "mammoth", "@google-cloud/storage"],
  // File tracing cannot see pdfjs-dist's worker, which it imports by a computed path, so the standalone server
  // needs it listed. Without it PDF ingest fails in the container ("Setting up fake worker failed").
  outputFileTracingIncludes: {
    "/**": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
  },
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
