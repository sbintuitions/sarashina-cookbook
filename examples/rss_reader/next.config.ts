import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // RSSやAPIの応答サイズが大きくなるため、静的最適化には依存しない
  reactStrictMode: true,
};

export default nextConfig;
