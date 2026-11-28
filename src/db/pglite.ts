import { PGlite } from "@electric-sql/pglite";
import type { SqlClient } from "./sql";

/**
 * Base locale isolée. Sans `dataDir` : en mémoire. Avec : persistée sur disque (dossier ignoré par git).
 * Aucun accès réseau, aucun projet Supabase.
 */
export async function createPgliteClient(dataDir?: string): Promise<SqlClient & { raw: PGlite }> {
  const raw = dataDir ? new PGlite(dataDir) : new PGlite();
  await raw.waitReady;
  return {
    raw,
    async query<T>(sql: string, params?: unknown[]) {
      const res = await raw.query<T>(sql, params);
      return { rows: res.rows };
    },
    async exec(sql: string) {
      await raw.exec(sql);
    },
    async close() {
      await raw.close();
    },
  };
}
