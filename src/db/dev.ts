import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { applyMigrations } from "./migrations";
import { createPgClient } from "./pg";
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
/**
 * Recette sur un PostgreSQL RÉEL ET LOCAL (scripts uniquement) : `AGENCY_RECETTE_DATABASE_URL` redirige les scripts de démonstration vers une base locale
 * (localhost seulement, jamais un hôte distant) pour exercer les mêmes parcours avec de vrais rôles. Refusé en production et pour tout hôte non local.
 */
async function recetteDb(url: string): Promise<DevDb> {
  const host = new URL(url).hostname;
  if (host !== "localhost" && host !== "127.0.0.1") throw new Error("AGENCY_RECETTE_DATABASE_URL n'accepte qu'une base locale.");
  const admin = process.env.AGENCY_RECETTE_ADMIN_USER_ID ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(admin)) throw new Error("AGENCY_RECETTE_ADMIN_USER_ID (UUID déclaré dans agency.admins) est obligatoire.");
  const pg = createPgClient({ connectionString: url, disableTls: true });
  return { db: Object.assign(pg.scoped("app_prospecting"), { scoped: pg.scoped }), adminUserId: admin };
}

export function getDevDb(dataDir: string = process.env.AGENCY_DEV_DB_DIR ?? join(process.cwd(), ".data", "dev-db")): Promise<DevDb> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("La base de développement locale n'est pas disponible en production.");
  }
  if (process.env.AGENCY_RECETTE_DATABASE_URL) return (g[KEY] ??= recetteDb(process.env.AGENCY_RECETTE_DATABASE_URL));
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
