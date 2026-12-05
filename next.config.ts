import type { NextConfig } from "next";

/** En-têtes communs. Les aperçus de démonstration ajoutent leur propre politique CSP stricte (route dédiée). */
const COMMON_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }, // outil interne : jamais indexé
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // PGlite est un module WASM chargé côté serveur uniquement (base de développement locale) ; pg est le client PostgreSQL de production.
  // playwright-core ne doit pas être empaqueté : le navigateur n'existe pas dans une fonction Vercel (voir docs/DEPLOYMENT-VERCEL.md).
  serverExternalPackages: ["@electric-sql/pglite", "pg", "playwright-core", "@sparticuz/chromium"],
  // Chromium serverless (Vercel) : les fichiers lus à l'exécution (binaire compressé, browsers.json de Playwright) ne sont pas suivis automatiquement.
  outputFileTracingIncludes: {
    "/api/worker/tick": ["./node_modules/@sparticuz/chromium/bin/**/*", "./node_modules/playwright-core/**/*"],
    "/auditor": ["./node_modules/@sparticuz/chromium/bin/**/*", "./node_modules/playwright-core/**/*"],
    "/auditor/*": ["./node_modules/@sparticuz/chromium/bin/**/*", "./node_modules/playwright-core/**/*"],
    "/builder": ["./node_modules/@sparticuz/chromium/bin/**/*", "./node_modules/playwright-core/**/*"],
    "/builder/*": ["./node_modules/@sparticuz/chromium/bin/**/*", "./node_modules/playwright-core/**/*"],
  },
  async headers() {
    return [{ source: "/:path*", headers: COMMON_HEADERS }];
  },
};

export default nextConfig;
