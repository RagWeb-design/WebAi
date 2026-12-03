import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { applyMigrations } from "./migrations";
import { createPgliteClient } from "./pglite";
import type { SqlClient } from "./sql";

/**
 * Base de développement locale : PGlite persisté dans `.data/dev-db` (ignoré par git).
 * Isolée de tout Supabase. Refuse de s'ouvrir en production.
 */
const KEY = Symbol.for("ai-web-agency.dev-db");
const g = globalThis as unknown as Record<symbol, Promise<DevDb> | undefined>;

export interface DevDb {
  db: SqlClient;
  /** Humain de développement déclaré dans agency.admins. */
  adminUserId: string;
}

/** `AGENCY_DEV_DB_DIR` isole une base de démonstration ou de test navigateur (jamais lue en production) ; par défaut `.data/dev-db`. */
export function getDevDb(dataDir: string = process.env.AGENCY_DEV_DB_DIR ?? join(process.cwd(), ".data", "dev-db")): Promise<DevDb> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("La base de développement locale n'est pas disponible en production.");
  }
  g[KEY] ??= init(dataDir);
  return g[KEY]!;
}

async function init(dataDir: string): Promise<DevDb> {
  mkdirSync(dirname(dataDir), { recursive: true }); // PGlite ne crée pas les dossiers parents
  const db = await createPgliteClient(dataDir);
  await applyMigrations(db);
  const found = await db.query<{ user_id: string }>("select user_id from agency.admins order by created_at limit 1");
  let adminUserId = found.rows[0]?.user_id;
  if (!adminUserId) {
    adminUserId = randomUUID();
    await db.query("insert into agency.admins (user_id) values ($1)", [adminUserId]);
  }
  return { db, adminUserId };
}
