import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Live admin dashboard: every request reads fresh DB state, so no component caching.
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
