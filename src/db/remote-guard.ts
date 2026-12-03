/**
 * Garde-fous avant TOUTE opération sur une base distante (migrations, création de rôle). Pur et testable : aucune connexion ici.
 * Objectif : ne jamais toucher un autre projet (en particulier HEALTH PLATFORM) par erreur de chaîne de connexion.
 */
export interface TargetIdentity { host: string; user: string; database: string; projectRef: string | null }

/** Extrait l'identité d'une chaîne PostgreSQL Supabase : `db.<ref>.supabase.co` (connexion directe) ou utilisateur `<rôle>.<ref>` (pooler). */
export function parseTarget(connectionString: string): TargetIdentity {
  const u = new URL(connectionString);
  const host = u.hostname.toLowerCase();
  const user = decodeURIComponent(u.username);
  const direct = /^db\.([a-z0-9]{20})\.supabase\.co$/.exec(host);
  const pooled = /^[^.]+\.([a-z0-9]{20})$/.exec(user);
  return { host, user, database: u.pathname.replace(/^\//, "") || "postgres", projectRef: direct?.[1] ?? pooled?.[1] ?? null };
}

export interface GuardInput { connectionString: string; expectedRef: string | undefined; forbiddenRefs: string[]; confirm: string | undefined }

/** Renvoie la liste des refus ; vide = la cible est bien celle attendue, confirmée. */
export function targetRefusals(i: GuardInput): string[] {
  const out: string[] = [];
  const t = parseTarget(i.connectionString);
  const local = t.host === "localhost" || t.host === "127.0.0.1" || t.host === "::1";
  if (local) return out; // base de recette locale : aucune restriction de projet
  if (!t.projectRef) out.push("Cette chaîne ne désigne pas clairement un projet Supabase (référence introuvable) : refus.");
  if (!i.expectedRef || !/^[a-z0-9]{20}$/.test(i.expectedRef)) out.push("--project-ref <référence à 20 caractères> est obligatoire : indiquez le projet que vous visez.");
  else if (t.projectRef !== i.expectedRef) out.push(`La chaîne de connexion vise le projet « ${t.projectRef ?? "inconnu"} », pas « ${i.expectedRef} » : refus.`);
  if (t.projectRef && i.forbiddenRefs.includes(t.projectRef)) out.push(`Le projet « ${t.projectRef} » figure dans la liste des projets INTERDITS : refus.`);
  if (i.expectedRef && i.confirm !== `I-CONFIRM-${i.expectedRef}`) out.push(`Confirmation absente : ajoutez --confirm I-CONFIRM-${i.expectedRef}.`);
  return out;
}

/** Schémas d'un projet Supabase vierge. Tout autre schéma signale une base qui n'est pas neuve (donc peut-être un autre produit). */
export const FRESH_SCHEMAS: readonly string[] = ["agency", "public", "auth", "storage", "extensions", "graphql", "graphql_public", "realtime", "vault", "pgbouncer", "net", "cron", "pgsodium", "pgsodium_masks", "supabase_functions", "supabase_migrations", "_realtime", "_analytics", "information_schema", "pg_catalog", "pg_toast"];

export function foreignSchemas(schemas: string[]): string[] {
  return schemas.filter((s) => !FRESH_SCHEMAS.includes(s) && !/^pg_/.test(s));
}
/** Tables de `public` autres que le registre des migrations : une base neuve n'en a aucune. */
export function foreignPublicTables(tables: string[]): string[] {
  return tables.filter((t) => t !== "_agency_migrations");
}
