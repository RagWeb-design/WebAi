import { PgDemoStore } from "@/agents/website-builder/pg-store";
import { LocalDemoStore, type DemoStore } from "@/agents/website-builder/store";
import { PgScreenshotStore } from "@/agents/website-auditor/pg-screenshots";
import { LocalScreenshotStore, type ScreenshotStore } from "@/agents/website-auditor/screenshots";
import type { SqlClient } from "@/db/sql";
import { DEFAULT_BUILDER_SHOT_DIR, DEFAULT_DEMO_DIR, DEFAULT_SCREENSHOT_DIR } from "./paths";

export interface Stores { demo: DemoStore; auditShots: ScreenshotStore; builderShots: ScreenshotStore }

/**
 * Choix du stockage des fichiers générés.
 *  - Production (Vercel : disque en lecture seule, instances éphémères) : PostgreSQL, table `agency.file_objects`.
 *  - Développement local : dossier `.data/` (comme avant).
 * `STORAGE_BACKEND=postgres|local` force le choix.
 */
export function storageBackend(env: Record<string, string | undefined> = process.env): "postgres" | "local" {
  const forced = env["STORAGE_BACKEND"];
  if (forced === "postgres" || forced === "local") return forced;
  return env["NODE_ENV"] === "production" ? "postgres" : "local";
}

/** Des dossiers explicites (scripts de démonstration et d'essai isolés, tests) imposent le stockage local pour la partie concernée : l'isolation prévaut. */
export function createStores(db: SqlClient, env: Record<string, string | undefined> = process.env, dirs: { demoDir?: string | undefined; screenshotDir?: string | undefined } = {}): Stores {
  const pg = storageBackend(env) === "postgres";
  return {
    demo: dirs.demoDir || !pg ? new LocalDemoStore(dirs.demoDir ?? DEFAULT_DEMO_DIR) : new PgDemoStore(db),
    auditShots: dirs.screenshotDir || !pg ? new LocalScreenshotStore(dirs.screenshotDir ?? DEFAULT_SCREENSHOT_DIR) : new PgScreenshotStore(db, "shot_audit"),
    builderShots: pg ? new PgScreenshotStore(db, "shot_builder") : new LocalScreenshotStore(DEFAULT_BUILDER_SHOT_DIR),
  };
}
