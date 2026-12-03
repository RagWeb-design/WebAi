import type { SqlClient } from "./sql";

export type AppRole = "app_prospecting" | "app_production" | "app_admin";

/**
 * Client SQL qui exécute chaque requête avec les privilèges d'un rôle applicatif (SET ROLE).
 * Réservé aux bases locales à connexion unique (PGlite) : en production, chaque runner se connecte
 * directement avec son propre rôle. Sert à prouver qu'un agent fonctionne avec ses seuls privilèges.
 */
export function asRole(db: SqlClient, role: AppRole, opts?: { adminUserId?: string }): SqlClient {
  // PostgreSQL réel (pool) : chaque requête porte son propre `SET LOCAL ROLE` dans sa transaction (voir src/db/pg.ts).
  const scoped = (db as { scoped?: (r: AppRole, o?: { adminUserId?: string }) => SqlClient }).scoped;
  if (typeof scoped === "function") return scoped.call(db, role, opts);
  const wrap = (base: SqlClient): SqlClient => {
    const run = async <T>(fn: () => Promise<T>): Promise<T> => {
      await base.exec(`set role ${role}`);
      if (opts?.adminUserId) await base.query("select set_config('app.admin_user_id', $1, false)", [opts.adminUserId]);
      try {
        return await fn();
      } finally {
        // après une erreur dans une transaction, RESET échoue : la transaction annulera de toute façon le SET
        await base.exec("reset role").catch(() => undefined);
      }
    };
    return {
      query: (sql, params) => run(() => base.query(sql, params)),
      exec: (sql) => run(() => base.exec(sql)),
      transaction: (fn) => base.transaction((tx) => fn(wrap(tx))),
      close: () => base.close(),
    } as SqlClient;
  };
  return wrap(db);
}
