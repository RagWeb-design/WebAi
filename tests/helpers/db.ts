import { randomUUID } from "node:crypto";
import { applyMigrations } from "@/db/migrations";
import { createPgliteClient } from "@/db/pglite";
import type { SqlClient } from "@/db/sql";

import type { AppRole } from "@/db/role-client";
export type { AppRole };

export interface TestDb extends SqlClient {
  /** Exécute `fn` avec les privilèges d'un rôle applicatif (SET ROLE), puis revient au propriétaire. */
  as<T>(role: AppRole, fn: () => Promise<T>, opts?: { adminUserId?: string }): Promise<T>;
  /** Identifiant d'un humain déclaré dans agency.admins. */
  adminId: string;
}

/** Base PGlite neuve, migrations appliquées, un humain déclaré. */
export async function newTestDb(): Promise<TestDb> {
  const db = await createPgliteClient();
  await applyMigrations(db);
  const adminId = randomUUID();
  await db.query("insert into agency.admins (user_id) values ($1)", [adminId]);

  const as: TestDb["as"] = async (role, fn, opts) => {
    await db.exec(`set role ${role}`);
    if (opts?.adminUserId) await db.query("select set_config('app.admin_user_id', $1, false)", [opts.adminUserId]);
    try {
      return await fn();
    } finally {
      await db.exec("reset role");
      await db.exec("reset app.admin_user_id");
    }
  };
  return Object.assign(db, { as, adminId });
}

/** Exécute une requête et renvoie le message d'erreur Postgres (ou null si elle réussit). */
export async function errorOf(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

/** Fabriques minimales de lignes valides. */
export async function insertBusiness(db: SqlClient, over: Partial<Record<string, unknown>> = {}): Promise<string> {
  const row = {
    source: "fixture",
    source_id: `fx-${randomUUID()}`,
    name: "Maison Exemple",
    normalized_name: "maison exemple",
    ...over,
  };
  const keys = Object.keys(row);
  const res = await db.query<{ id: string }>(
    `insert into agency.businesses (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(row),
  );
  return res.rows[0]!.id;
}

export { asRole as roleClient } from "@/db/role-client";
