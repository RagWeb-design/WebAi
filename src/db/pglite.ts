import { PGlite, type Transaction } from "@electric-sql/pglite";
import type { SqlClient } from "./sql";

/**
 * Base locale isolée. Sans `dataDir` : en mémoire. Avec : persistée sur disque (dossier ignoré par git).
 * Aucun accès réseau, aucun projet Supabase.
 */
export async function createPgliteClient(dataDir?: string): Promise<SqlClient & { raw: PGlite }> {
  const raw = dataDir ? new PGlite(dataDir) : new PGlite();
  await raw.waitReady;
  const wrapTx = (tx: Transaction): SqlClient => ({
    async query<T>(sql: string, params?: unknown[]) {
      const res = await tx.query<T>(sql, params);
      return { rows: res.rows };
    },
    async exec(sql: string) {
      await tx.exec(sql);
    },
    async transaction<T>(fn: (inner: SqlClient) => Promise<T>) {
      return fn(wrapTx(tx)); // pas de transaction imbriquée : on reste dans la transaction courante
    },
    async close() {
      /* la transaction ne ferme pas la base */
    },
  });
  return {
    raw,
    async query<T>(sql: string, params?: unknown[]) {
      const res = await raw.query<T>(sql, params);
      return { rows: res.rows };
    },
    async exec(sql: string) {
      await raw.exec(sql);
    },
    async transaction<T>(fn: (tx: SqlClient) => Promise<T>) {
      return raw.transaction((tx) => fn(wrapTx(tx)));
    },
    async close() {
      await raw.close();
    },
  };
}
