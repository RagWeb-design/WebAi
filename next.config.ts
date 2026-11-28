import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // PGlite est un module WASM chargé côté serveur uniquement (base de développement locale).
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
};

export default nextConfig;
