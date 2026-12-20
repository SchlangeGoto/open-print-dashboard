import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  reactCompiler: true,
  // Preserve trailing slashes on /api/v1/... requests so the runtime API proxy
  // (app/api/[...path]/route.ts) forwards FastAPI endpoints verbatim without a
  // 308 -> 307 redirect loop.
  skipTrailingSlashRedirect: true,
  // The production image sets NEXT_OUTPUT=standalone and runs the
  // self-contained server instead of copying the whole node_modules tree.
  output:
    process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
};

export default nextConfig;
