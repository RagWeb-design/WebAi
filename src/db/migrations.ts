import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SqlClient } from "./sql";

export interface MigrationFile {
  name: string;
  sql: string;
  checksum: string;
}

export const MIGRATIONS_DIR = process.env.AGENCY_MIGRATIONS_DIR ?? join(process.cwd(), "supabase", "migrations");

/** Migrations triées par nom (préfixe horodaté). */
export function listMigrations(dir: string = MIGRATIONS_DIR): MigrationFile[] {
  // Chargement local uniquement (développement et tests) : ne pas faire tracer tout le projet par le bundler.
  return readdirSync(/* turbopackIgnore: true */ dir)
    .filter((f) => /^\d{14}_.+\.sql$/.test(f))
    .sort()
    .map((name) => {
      const sql = readFileSync(join(/* turbopackIgnore: true */ dir, name), "utf8");
      return { name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
    });
}

/**
 * Applique les migrations manquantes dans l'ordre, chacune dans une transaction, et refuse
 * qu'un fichier déjà appliqué ait été modifié depuis.
 *
 * Réservé aux bases locales (PGlite). Aucune base distante n'est migrée par ce code sans
 * approbation explicite (voir docs/SETUP.md).
 */
export async function applyMigrations(db: SqlClient, dir: string = MIGRATIONS_DIR): Promise<string[]> {
  await db.exec(`
    create table if not exists public._agency_migrations (
      name text primary key,
      checksum text not null,
      applied_at timestamptz not null default now()
    )`);
  // Sur Supabase, `public` est exposé par l'API et les privilèges par défaut y donnent tout à anon / authenticated / service_role :
  // le registre est donc fermé (RLS sans politique) et retiré à ces rôles. Sans effet sur une base locale qui n'a pas ces rôles.
  await db.exec(`
    alter table public._agency_migrations enable row level security;
    revoke all on table public._agency_migrations from public;
    do $$
    declare r text;
    begin
      foreach r in array array['anon', 'authenticated', 'service_role'] loop
        if exists (select 1 from pg_roles where rolname = r) then
          execute format('revoke all on table public._agency_migrations from %I', r);
        end if;
      end loop;
    end $$`);
  const done = new Map(
    (await db.query<{ name: string; checksum: string }>("select name, checksum from public._agency_migrations")).rows.map(
      (r) => [r.name, r.checksum] as const,
    ),
  );
  const applied: string[] = [];
  for (const m of listMigrations(dir)) {
    const known = done.get(m.name);
    if (known !== undefined) {
      if (known !== m.checksum) throw new Error(`La migration ${m.name} a été modifiée après application.`);
      continue;
    }
    await db.exec("begin");
    try {
      await db.exec(m.sql);
      await db.query("insert into public._agency_migrations (name, checksum) values ($1, $2)", [m.name, m.checksum]);
      await db.exec("commit");
    } catch (e) {
      await db.exec("rollback");
      throw new Error(`Échec de la migration ${m.name} : ${(e as Error).message}`, { cause: e });
    }
    applied.push(m.name);
  }
  return applied;
}
