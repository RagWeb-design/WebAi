import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { errorOf, newTestDb, type TestDb } from "./helpers/db";

/**
 * Données FICTIVES. Le rôle de connexion `app_web` (D-072), tel que créé sur le Supabase dédié : même SQL, SANS mot de passe.
 * Il n'a aucun droit propre ; il peut seulement endosser (SET ROLE) `app_prospecting` et `app_admin`, jamais `app_production`.
 */
const CREATE_APP_WEB = `
  create role app_web login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls connection limit 20;
  grant app_prospecting to app_web with inherit false, set true;
  grant app_admin       to app_web with inherit false, set true;
  alter role app_web set statement_timeout = '30s';
  alter role app_web set idle_in_transaction_session_timeout = '30s';
  alter role app_web set lock_timeout = '10s';
`;

let db: TestDb;
beforeAll(async () => { db = await newTestDb(); await db.exec(CREATE_APP_WEB); });
afterAll(async () => { await db.close(); });

/** Exécute `fn` avec l'identité de connexion `app_web` (équivalent d'une session ouverte avec ce rôle), puis rétablit le propriétaire. */
async function asWeb<T>(fn: () => Promise<T>): Promise<T> {
  await db.exec("set session authorization app_web");
  try { return await fn(); } finally { await db.exec("reset session authorization"); await db.exec("reset role"); }
}

describe("app_web : attributs et appartenances", () => {
  it("rôle de connexion sans aucun privilège d'administration, sans mot de passe défini par la migration", async () => {
    const r = (await db.query<Record<string, unknown>>("select rolcanlogin, rolinherit, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolconnlimit from pg_roles where rolname = 'app_web'")).rows[0]!;
    expect(r).toMatchObject({ rolcanlogin: true, rolinherit: false, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false, rolconnlimit: 20 });
  });
  it("membre de app_prospecting et app_admin seulement, sans héritage mais avec SET ; jamais app_production", async () => {
    const r = await db.query<{ role: string; inherit_option: boolean; set_option: boolean; admin_option: boolean }>(
      "select g.rolname role, a.inherit_option, a.set_option, a.admin_option from pg_auth_members a join pg_roles m on m.oid = a.member join pg_roles g on g.oid = a.roleid where m.rolname = 'app_web' order by 1");
    expect(r.rows).toEqual([
      { role: "app_admin", inherit_option: false, set_option: true, admin_option: false },
      { role: "app_prospecting", inherit_option: false, set_option: true, admin_option: false },
    ]);
    const prod = await db.query<{ m: boolean; u: boolean }>("select pg_has_role('app_web', 'app_production', 'member') m, pg_has_role('app_web', 'app_production', 'usage') u");
    expect(prod.rows[0]).toEqual({ m: false, u: false });
  });
  it("aucun droit propre : ni schéma agency, ni table, ni fonction, ni séquence ; aucune ACL ne le nomme", async () => {
    const q = async (sql: string) => (await db.query<{ n: number }>(sql)).rows[0]!.n;
    expect((await db.query<{ u: boolean }>("select has_schema_privilege('app_web', 'agency', 'USAGE') u")).rows[0]!.u).toBe(false);
    expect(await q("select count(*)::int n from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'agency' and c.relkind in ('r','p','v','m') and has_table_privilege('app_web', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')")).toBe(0);
    expect(await q("select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'agency' and has_function_privilege('app_web', p.oid, 'EXECUTE')")).toBe(0);
    expect(await q("select count(*)::int n from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname in ('agency', 'public') and c.relacl::text like '%app_web%'")).toBe(0);
  });
  it("n'est membre d'aucun rôle propriétaire ou d'infrastructure", async () => {
    for (const role of ["postgres", "supabase_admin", "service_role", "authenticator", "anon", "authenticated"]) {
      if ((await db.query("select 1 from pg_roles where rolname = $1", [role])).rows.length === 0) continue;
      expect((await db.query<{ m: boolean }>("select pg_has_role('app_web', $1, 'member') m", [role])).rows[0]!.m, role).toBe(false);
    }
  });
});

describe("app_web : comportement réel de la session de connexion", () => {
  it("avant tout SET ROLE, la session ne lit ni n'écrit rien dans agency", async () => {
    await asWeb(async () => {
      expect(await errorOf(() => db.query("select count(*) from agency.businesses"))).toMatch(/permission denied/i);
      expect(await errorOf(() => db.query("select agency.is_admin()"))).toMatch(/permission denied/i);
      expect(await errorOf(() => db.query("select agency.claim_job(array['audit'], 'x')"))).toMatch(/permission denied/i);
      expect(await errorOf(() => db.exec("create table public.zz_web (id int)"))).toMatch(/permission denied/i);
      expect(await errorOf(() => db.exec("create schema zz_web"))).toMatch(/permission denied/i);
      expect(await errorOf(() => db.exec("create role zz_web_child"))).toMatch(/permission denied/i);
    });
  });
  it("peut endosser app_prospecting et app_admin, pas app_production, ni un rôle propriétaire", async () => {
    await asWeb(async () => {
      await db.exec("begin");
      await db.exec("set local role app_prospecting");
      expect((await db.query<{ u: string }>("select current_user u")).rows[0]!.u).toBe("app_prospecting");
      await db.exec("rollback");
      await db.exec("begin");
      await db.exec("set local role app_admin");
      expect((await db.query<{ u: string }>("select current_user u")).rows[0]!.u).toBe("app_admin");
      await db.exec("rollback");
      for (const role of ["app_production", "postgres"]) {
        expect(await errorOf(() => db.exec(`set local role ${role}`)), role).toMatch(/permission denied to set role/i);
        await db.exec("rollback").catch(() => undefined);
      }
    });
  });
  it("sous app_prospecting, une tâche `provision` est refusée ; sous app_admin, sans identité déclarée, is_admin() est faux", async () => {
    await asWeb(async () => {
      await db.exec("begin");
      await db.exec("set local role app_prospecting");
      expect(await errorOf(() => db.query("select agency.enqueue_job('provision', null, null, '{}'::jsonb, 'k-web-1', $1)", ["c".repeat(64)]))).toMatch(/permission denied|row-level security|Acompte non confirmé/i);
      await db.exec("rollback").catch(() => undefined);
      await db.exec("begin");
      await db.exec("set local role app_admin");
      expect((await db.query<{ a: boolean }>("select agency.is_admin() a")).rows[0]!.a).toBe(false);
      await db.exec("rollback");
    });
  });
});
