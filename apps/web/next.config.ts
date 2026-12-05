import type { NextConfig } from "next";
const config: NextConfig = { reactStrictMode: true, transpilePackages: ["@assistant/core"], serverExternalPackages: ["bullmq", "ioredis", "mongodb"] };
export default config;
