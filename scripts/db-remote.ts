import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { applyMigrations, listMigrations } from "@/db/migrations";
import { poolConfig } from "@/db/pg";
import { foreignPublicTables, foreignSchemas, parseTarget, targetRefusals } from "@/db/remote-guard";
import type { SqlClient } from "@/db/sql";

/**
 * Opérations de base de données sur le projet Supabase DÉDIÉ. À LANCER PAR UN HUMAIN, sur sa machine : la chaîne d'administration ne doit jamais
 * être saisie dans une conversation, ni placée dans Vercel ou GitHub.
 *
 *   MIGRATE_DATABASE_URL=… npx tsx scripts/db-remote.ts check            --project-ref <ref>
 *   MIGRATE_DATABASE_URL=… npx tsx scripts/db-remote.ts migrate          --project-ref <ref> --confirm I-CONFIRM-<ref>
 *   MIGRATE_DATABASE_URL=… npx tsx scripts/db-remote.ts provision-web    --project-ref <ref> --confirm I-CONFIRM-<ref>
 *   MIGRATE_DATABASE_URL=… npx tsx scripts/db-remote.ts bootstrap-admin  --project-ref <ref> --confirm I-CONFIRM-<ref> [--user-id <uuid>]
 *
 * Variables : FORBIDDEN_PROJECT_REFS (références interdites, séparées par des virgules, ex. HEALTH PLATFORM), DATABASE_SSL_CA (PEM), DATABASE_SSL=disable (base LOCALE seulement).
 * `check` ne modifie rien. Les autres commandes refusent si la cible n'est pas exactement le projet annoncé, ou si la base n'est pas neuve.
 */
const arg = (n: string): string | undefined => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const out = (s: string) => process.stdout.write(`${s}\n`);

async function main(): Promise<void> {
  const cmd = process.argv[2];
  const url = process.env["MIGRATE_DATABASE_URL"];
  if (!url || !["check", "migrate", "provision-web", "bootstrap-admin"].includes(cmd ?? "")) throw new Error("Usage : voir l'en-tête du script (MIGRATE_DATABASE_URL obligatoire).");
  const forbidden = (process.env["FORBIDDEN_PROJECT_REFS"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const refusals = targetRefusals({ connectionString: url, expectedRef: arg("project-ref"), forbiddenRefs: forbidden, confirm: cmd === "check" ? `I-CONFIRM-${arg("project-ref")}` : arg("confirm") });
  if (refusals.length) { for (const r of refusals) out(`REFUS : ${r}`); process.exit(2); }

  const t = parseTarget(url);
  out(`Cible : hôte ${t.host} · utilisateur ${t.user.replace(/\.[a-z0-9]{20}$/, ".<ref>")} · base ${t.database} · projet ${t.projectRef ?? "(local)"}`);
  const cfg = poolConfig({ connectionString: url, caPem: process.env["DATABASE_SSL_CA"]?.replace(/\\n/g, "\n"), disableTls: process.env["DATABASE_SSL"] === "disable" });
  const c = new Client({ connectionString: cfg.connectionString, ssl: cfg.ssl as never, statement_timeout: 120_000 });
  await c.connect();
  const db: SqlClient = {
    async query<T>(sql: string, params?: unknown[]) { return { rows: (await c.query(sql, params as unknown[] | undefined)).rows as T[] }; },
    async exec(sql: string) { await c.query(sql); },
    async transaction<T>(fn: (tx: SqlClient) => Promise<T>) { await c.query("begin"); try { const r = await fn(db); await c.query("commit"); return r; } catch (e) { await c.query("rollback"); throw e; } },
    async close() { await c.end(); },
  };
  try {
    const schemas = (await db.query<{ s: string }>("select nspname s from pg_namespace order by 1")).rows.map((r) => r.s);
    const pubTables = (await db.query<{ t: string }>("select tablename t from pg_tables where schemaname = 'public'")).rows.map((r) => r.t);
    const strangers = foreignSchemas(schemas); const strangerTables = foreignPublicTables(pubTables);
    const ledger = (await db.query<{ n: number }>("select count(*)::int n from pg_tables where schemaname = 'public' and tablename = '_agency_migrations'")).rows[0]!.n > 0;
    const applied = ledger ? (await db.query<{ name: string }>("select name from public._agency_migrations order by name")).rows.map((r) => r.name) : [];
    const pending = listMigrations().map((m) => m.name).filter((n) => !applied.includes(n));
    out(`Schémas étrangers : ${strangers.length ? strangers.join(", ") : "aucun"} · tables publiques étrangères : ${strangerTables.length ? strangerTables.join(", ") : "aucune"}`);
    out(`Migrations : ${applied.length} appliquée(s), ${pending.length} à appliquer.`);
    // Inspection en lecture seule (aucun secret n'est affiché) : version, extensions, rôles non système, tables par schéma applicatif.
    const version = (await db.query<{ v: string }>("select split_part(version(), ' on ', 1) v")).rows[0]!.v;
    const extensions = (await db.query<{ e: string }>("select extname || ' ' || extversion e from pg_extension order by 1")).rows.map((r) => r.e);
    const roles = (await db.query<{ r: string }>("select rolname r from pg_roles where rolname !~ '^(pg_|supabase_|pgbouncer|dashboard_user|authenticator|anon$|authenticated$|service_role$|postgres$|cli_login|pgsodium|supabase)' order by 1")).rows.map((r) => r.r);
    const perSchema = (await db.query<{ s: string; n: number }>("select schemaname s, count(*)::int n from pg_tables where schemaname not in ('pg_catalog','information_schema') group by 1 order by 1")).rows;
    out(`Serveur : ${version}`);
    out(`Extensions : ${extensions.join(", ") || "aucune"}`);
    out(`Rôles non Supabase présents : ${roles.length ? roles.join(", ") : "aucun"} (attendus après installation : app_prospecting, app_production, app_admin, app_web)`);
    out(`Tables par schéma : ${perSchema.map((r) => `${r.s}=${r.n}`).join(", ") || "aucune"}`);
    if (t.host !== "localhost" && t.host !== "127.0.0.1") out(`Région (déduite de l'hôte, à comparer à eu-central-1) : ${/aws-\d+-([a-z0-9-]+)\.pooler\.supabase\.com$/.exec(t.host)?.[1] ?? "non déductible d'une connexion directe : vérifiez dans le tableau de bord"}`);
    const fresh = strangers.length === 0 && strangerTables.length === 0;
    if (cmd === "check") { out(fresh ? "La base paraît NEUVE." : "ATTENTION : la base n'est pas neuve (schémas ou tables étrangers)."); return; }
    if (!fresh) { out("REFUS : la base contient des objets étrangers au projet ; ce n'est pas un projet neuf dédié à l'agence. Aucune modification."); process.exit(3); }

    if (cmd === "migrate") {
      const done = await applyMigrations(db);
      out(done.length ? `Migrations appliquées : ${done.join(", ")}` : "Rien à appliquer.");
    }
    if (cmd === "provision-web") {
      const pwd = randomBytes(24).toString("base64url");
      const exists = (await db.query<{ n: number }>("select count(*)::int n from pg_roles where rolname = 'app_web'")).rows[0]!.n > 0;
      if (exists) throw new Error("Le rôle app_web existe déjà : changez son mot de passe depuis le tableau de bord Supabase si besoin (aucune modification).");
      // Rôle de connexion SANS privilège propre ; il ne peut qu'endosser (SET LOCAL ROLE) les deux rôles applicatifs. Jamais app_production.
      await db.exec(`create role app_web login noinherit nosuperuser nocreatedb nocreaterole password '${pwd}'`);
      await db.exec("grant app_prospecting, app_admin to app_web");
      const dir = join(process.cwd(), ".deploy-secrets"); mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = join(dir, "app_web.password"); writeFileSync(file, `${pwd}\n`, { mode: 0o600 }); chmodSync(file, 0o600);
      out(`Rôle app_web créé. Mot de passe enregistré dans ${file} (ignoré par git). Ne le copiez que dans la variable DATABASE_URL de Vercel.`);
    }
    if (cmd === "bootstrap-admin") {
      const id = arg("user-id") ?? crypto.randomUUID();
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("--user-id doit être un UUID.");
      const n = (await db.query<{ n: number }>("select count(*)::int n from agency.admins")).rows[0]!.n;
      if (n > 0) throw new Error("agency.admins n'est pas vide : aucun humain n'est ajouté par ce script.");
      await db.query("insert into agency.admins (user_id) values ($1)", [id]);
      out(`Humain déclaré : ${id} — à placer dans la variable APP_ADMIN_USER_ID de Vercel (identifiant, pas un secret).`);
    }
  } finally {
    await db.close();
  }
}
main().catch((e) => { process.stderr.write(`${(e as Error).message}\n`); process.exit(1); });
