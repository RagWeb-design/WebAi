import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // PGlite démarre une base Postgres en mémoire par fichier de test : on laisse le temps.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
