import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { errorOf, insertBusiness, newTestDb, type TestDb } from "./helpers/db";

/** Données FICTIVES. Non-régression du durcissement des fonctions du schéma agency (migration 17). */
let db: TestDb;
beforeAll(async () => { db = await newTestDb(); });
afterAll(async () => { await db.close(); });

const APP_ROLES = ["app_prospecting", "app_production", "app_admin"] as const;
const DEFINER = ["onb_entry_problems", "outreach_messages_after", "outreach_prospects_after", "sales_deposit_paid", "sales_fully_paid", "sales_has_accepted"];

describe("Fonctions du schéma agency : durcissement", () => {
  it("toutes les fonctions ont un search_path fixe qui commence par pg_catalog, sans public ni $user", async () => {
    const r = await db.query<{ proname: string; cfg: string[] | null }>("select p.proname, p.proconfig cfg from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'agency'");
    expect(r.rows.length).toBeGreaterThanOrEqual(130);
    const bad = r.rows.filter((f) => { const sp = (f.cfg ?? []).find((c) => c.startsWith("search_path=")); return !sp || !/^search_path=pg_catalog, pg_temp$/.test(sp); });
    expect(bad.map((f) => f.proname)).toEqual([]);
  });
  it("aucune fonction n'est exécutable par PUBLIC, ni par anon / authenticated / service_role", async () => {
    const pub = await db.query<{ proname: string }>("select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'agency' and has_function_privilege('public', p.oid, 'EXECUTE')");
    expect(pub.rows.map((r) => r.proname)).toEqual([]);
    for (const role of ["anon", "authenticated", "service_role"]) {
      if ((await db.query("select 1 from pg_roles where rolname = $1", [role])).rows.length === 0) continue;
      const n = await db.query<{ n: number }>("select count(*)::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'agency' and has_function_privilege($1, p.oid, 'EXECUTE')", [role]);
      expect(n.rows[0]!.n, role).toBe(0);
    }
  });
  it("les rôles applicatifs gardent leurs droits : tout pour la prospection et l'administration, tout sauf onb_entry_problems pour la production", async () => {
    const total = (await db.query<{ n: number }>("select count(*)::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'agency'")).rows[0]!.n;
    const count = async (role: string) => (await db.query<{ n: number }>("select count(*)::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'agency' and has_function_privilege($1, p.oid, 'EXECUTE')", [role])).rows[0]!.n;
    expect(await count("app_prospecting")).toBe(total);
    expect(await count("app_admin")).toBe(total);
    expect(await count("app_production")).toBe(total - 1);
    const missing = await db.query<{ proname: string }>("select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'agency' and not has_function_privilege('app_production', p.oid, 'EXECUTE')");
    expect(missing.rows.map((r) => r.proname)).toEqual(["onb_entry_problems"]);
    for (const role of APP_ROLES) expect(await count(role), role).toBeGreaterThan(100);
  });
  it("seules les six fonctions SECURITY DEFINER prévues existent, et aucune n'est exécutable par PUBLIC", async () => {
    const r = await db.query<{ proname: string }>("select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'agency' and p.prosecdef order by 1");
    expect(r.rows.map((x) => x.proname)).toEqual(DEFINER);
  });
  it("une fonction créée plus tard dans agency n'est pas exécutable par PUBLIC (privilèges par défaut)", async () => {
    await db.exec("create function agency.zz_test_default_acl() returns int language sql as $$ select 1 $$");
    try {
      const r = await db.query<{ pub: boolean }>("select has_function_privilege('public', 'agency.zz_test_default_acl()'::regprocedure, 'EXECUTE') pub");
      expect(r.rows[0]!.pub).toBe(false);
    } finally { await db.exec("drop function agency.zz_test_default_acl()"); }
  });
  it("le défaut global vaut aussi hors agency : une fonction créée dans public n'est pas exécutable par PUBLIC", async () => {
    await db.exec("create function public.zz_test_default_acl() returns int language sql as $$ select 1 $$");
    try {
      const r = await db.query<{ pub: boolean }>("select has_function_privilege('public', 'public.zz_test_default_acl()'::regprocedure, 'EXECUTE') pub");
      expect(r.rows[0]!.pub).toBe(false);
    } finally { await db.exec("drop function public.zz_test_default_acl()"); }
  });
  it("un objet temporaire homonyme ne détourne ni une barrière SECURITY DEFINER ni is_admin()", async () => {
    const b = await insertBusiness(db);
    await db.exec("set role app_production");
    try {
      await db.exec("create temp table sales_opportunities (id uuid, business_id uuid, accepted_quote_version_id uuid, status text)");
      await db.query("insert into pg_temp.sales_opportunities values (gen_random_uuid(), $1, gen_random_uuid(), 'open')", [b]);
      expect((await db.query<{ ok: boolean }>("select agency.sales_has_accepted($1) ok", [b])).rows[0]!.ok).toBe(false);
      expect((await db.query<{ ok: boolean }>("select agency.deposit_paid($1) ok", [b])).rows[0]!.ok).toBe(false);
      expect((await db.query<{ ok: boolean }>("select agency.is_admin() ok")).rows[0]!.ok).toBe(false);
    } finally { await db.exec("drop table if exists pg_temp.sales_opportunities"); await db.exec("reset role"); }
  });
  it("la barrière provision reste en place : sans acompte, la tâche est refusée ; un humain ne l'atteint pas", async () => {
    expect(await errorOf(() => db.query("select agency.enqueue_job('provision', null, null, '{}'::jsonb, 'k-hard-1', $1)", ["e".repeat(64)]))).toMatch(/Acompte non confirmé/);
  });
});
