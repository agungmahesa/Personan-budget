import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  turbopack: {
    root: path.resolve(__dirname),
  },
  async rewrites() {
    return [
      // Live demo: the real BudgetFlow app on sample data. On the static Vercel deploy,
      // /demo is served from public/demo/index.html; this rewrite covers `next start`.
      { source: "/demo", destination: "/demo/index.html" },
    ];
  },
};

export default nextConfig;
