import { headers } from "next/headers";
import { GATE_HEADER, gateIsValid, readAccessConfig } from "@/core/access";
import { getDevDb, type DevDb } from "./dev";
import { createPgClient, type ScopedSqlClient } from "./pg";

/**
 * Point d'entrée UNIQUE de la base pour l'interface (pages, actions, routes).
 *  - Développement / tests : base locale PGlite (`getDevDb`), comme avant.
 *  - Production (Vercel) : PostgreSQL réel (`DATABASE_URL`, rôle de connexion `app_web`) ; jamais PGlite.
 * En production, l'accès est refusé si la requête n'a pas franchi la garde d'accès du proxy (défense en profondeur, fermée par défaut).
 */
const KEY = Symbol.for("ai-web-agency.pg");
const g = globalThis as unknown as Record<symbol, ScopedSqlClient | undefined>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class AccessDeniedError extends Error {
  constructor(message = "Accès refusé : la requête n'a pas franchi la protection d'accès.") { super(message); this.name = "AccessDeniedError"; }
}

export async function getAppDb(): Promise<DevDb> {
  if (process.env.NODE_ENV !== "production") return getDevDb();
  let token: string | null;
  try { token = (await headers()).get(GATE_HEADER); } catch { throw new AccessDeniedError("Accès à la base hors d'une requête protégée : refusé."); }
  if (!gateIsValid(token, readAccessConfig(process.env))) throw new AccessDeniedError();
  const url = process.env.DATABASE_URL;
  const admin = process.env.APP_ADMIN_USER_ID ?? "";
  if (!url) throw new Error("DATABASE_URL n'est pas configurée.");
  if (!UUID.test(admin)) throw new Error("APP_ADMIN_USER_ID doit être un UUID déclaré dans agency.admins.");
  g[KEY] ??= createPgClient({
    connectionString: url,
    caPem: process.env.DATABASE_SSL_CA?.replace(/\\n/g, "\n"),
    disableTls: process.env.DATABASE_SSL === "disable",
  });
  // Client par défaut = rôle de prospection (lecture/écriture limitées) ; `asRole(db, …)` choisit un autre rôle explicitement. Jamais de privilège « par défaut » plus large.
  const pg = g[KEY]!;
  return { db: Object.assign(pg.scoped("app_prospecting"), { scoped: pg.scoped }), adminUserId: admin };
}
