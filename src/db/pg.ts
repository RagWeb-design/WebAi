import { Pool, types, type PoolClient, type PoolConfig } from "pg";
import type { AppRole } from "./role-client";
import type { SqlClient } from "./sql";

/**
 * Client SQL vers un PostgreSQL réel (le projet Supabase DÉDIÉ à l'agence), via `pg`.
 *
 * Séparation des privilèges : l'application se connecte avec UN rôle de connexion sans aucun privilège propre (`app_web`), membre des rôles
 * `app_prospecting` et `app_admin` (jamais `app_production`). Chaque requête s'exécute dans une transaction courte avec `SET LOCAL ROLE`,
 * ce qui est sûr derrière un pooler en mode transaction (le rôle ne survit jamais à la transaction, il ne « fuit » pas vers un autre utilisateur de la connexion).
 */
export interface ScopedSqlClient extends SqlClient {
  scoped(role: AppRole, opts?: { adminUserId?: string }): SqlClient;
}

const ROLES: readonly AppRole[] = ["app_prospecting", "app_production", "app_admin"];

export interface PgOptions {
  connectionString: string;
  /** Certificat de l'autorité (PEM), pour les fournisseurs dont la CA n'est pas dans le magasin de Node (ex. Supabase). */
  caPem?: string | undefined;
  /** Connexion locale sans TLS : refusée sauf pour localhost / 127.0.0.1. */
  disableTls?: boolean | undefined;
  max?: number | undefined;
}

/**
 * Parité avec PGlite (utilisé par les tests) : int8 → nombre (BigInt seulement s'il dépasse la plage sûre), interval → texte. Sans cela, `count(*)` ou `sum()`
 * reviendraient en chaîne de caractères et casseraient les comparaisons et additions du code.
 */
const TYPE_PARSERS = {
  getTypeParser: (oid: number, format?: "text" | "binary") => {
    if (oid === 20) return (v: string) => { const n = Number(v); return Number.isSafeInteger(n) ? n : BigInt(v); }; // int8
    if (oid === 1186) return (v: string) => v; // interval
    return types.getTypeParser(oid, format as "text");
  },
};

export function poolConfig(o: PgOptions): PoolConfig {
  const host = new URL(o.connectionString).hostname;
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  if (o.disableTls && !local) throw new Error("Connexion sans TLS refusée : seule une base locale peut être jointe sans chiffrement.");
  return {
    connectionString: o.connectionString,
    max: o.max ?? 3, // serverless : peu de connexions par instance (le pooler du fournisseur les mutualise)
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 8_000,
    statement_timeout: 25_000,
    types: TYPE_PARSERS,
    ssl: o.disableTls ? false : { rejectUnauthorized: true, ...(o.caPem ? { ca: o.caPem } : {}) },
  };
}

export function createPgClient(o: PgOptions): ScopedSqlClient {
  const pool = new Pool(poolConfig(o));
  pool.on("error", () => undefined); // une connexion inactive coupée par le serveur ne doit pas faire tomber le processus

  const header = async (c: PoolClient, role: AppRole | null, adminUserId?: string) => {
    if (role === null) return;
    if (!ROLES.includes(role)) throw new Error("Rôle applicatif inconnu.");
    await c.query(`set local role ${role}`); // nom issu d'une liste fermée
    if (adminUserId) await c.query("select set_config('app.admin_user_id', $1, true)", [adminUserId]);
  };
  const inTx = async <T>(role: AppRole | null, adminUserId: string | undefined, fn: (c: PoolClient) => Promise<T>): Promise<T> => {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await header(c, role, adminUserId);
      const out = await fn(c);
      await c.query("commit");
      return out;
    } catch (e) {
      await c.query("rollback").catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  };
  const bound = (c: PoolClient): SqlClient => ({
    async query<T>(sql: string, params?: unknown[]) { return { rows: (await c.query(sql, params as unknown[] | undefined)).rows as T[] }; },
    async exec(sql: string) { await c.query(sql); },
    async transaction<T>(fn: (tx: SqlClient) => Promise<T>) { return fn(bound(c)); }, // pas d'imbrication : on reste dans la transaction courante
    async close() { /* la transaction ne ferme pas le pool */ },
  });
  const make = (role: AppRole | null, adminUserId?: string): SqlClient => ({
    query: <T>(sql: string, params?: unknown[]) => inTx(role, adminUserId, async (c) => ({ rows: (await c.query(sql, params as unknown[] | undefined)).rows as T[] })),
    exec: (sql) => inTx(role, adminUserId, async (c) => { await c.query(sql); }),
    transaction: <T>(fn: (tx: SqlClient) => Promise<T>) => inTx(role, adminUserId, (c) => fn(bound(c))),
    close: () => pool.end(),
  });
  return { ...make(null), scoped: (role, opts) => make(role, opts?.adminUserId) };
}
