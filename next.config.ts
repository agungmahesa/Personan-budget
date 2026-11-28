import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  turbopack: {
    root: path.resolve(__dirname),
  },
  async rewrites() {
    return [
      // Live demo: the real BudgetFlow app running on sample data (public/live-demo.html)
      { source: "/demo", destination: "/live-demo.html" },
    ];
  },
};

export default nextConfig;
