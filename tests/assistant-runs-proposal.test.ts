import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { errorOf, newTestDb, type TestDb } from "./helpers/db";

/**
 * Prouve, sur une base LOCALE (PGlite), le SQL PROPOSÉ de `agency.assistant_runs`. Le fichier est dans `supabase/proposed/` : il n'est
 * ni dans `supabase/migrations`, ni appliqué sur Supabase. Ces tests n'exécutent rien à distance.
 */
const SQL = readFileSync("supabase/proposed/20261201000018_assistant_runs.sql", "utf8");
let db: TestDb;
beforeEach(async () => { db = await newTestDb(); await db.exec(SQL); });
afterEach(async () => db.close());

const open = (id = randomUUID(), text = "Trouve 5 restaurants") => db.query("insert into agency.assistant_runs (request_id, text, plan) values ($1, $2, '[\"discover\"]'::jsonb) returning request_id", [id, text]);

describe("agency.assistant_runs (proposition locale)", () => {
  it("le fichier n'est pas dans supabase/migrations et est additif (aucune autre table touchée, aucune suppression)", () => {
    expect(existsSync("supabase/migrations/20261201000018_assistant_runs.sql")).toBe(false);
    const code = SQL.replace(/--.*$/gm, "");
    expect(code).not.toMatch(/\balter table agency\.(?!assistant_runs)/i);
    expect(code).not.toMatch(/\bdrop\b|\btruncate\b|\bdelete\s+from\b/i);
  });

  it("idempotence ATOMIQUE : le deuxième insert du même request_id n'a aucun effet et ne renvoie rien", async () => {
    const id = randomUUID();
    const q = "insert into agency.assistant_runs (request_id, text) values ($1, 'x') on conflict (request_id) do nothing returning request_id";
    expect((await db.as("app_prospecting", () => db.query(q, [id]))).rows).toHaveLength(1);
    expect((await db.as("app_prospecting", () => db.query(q, [id]))).rows).toHaveLength(0);
    expect(Number((await db.query<{ n: string }>("select count(*) n from agency.assistant_runs")).rows[0]!.n)).toBe(1);
  });

  it("app_prospecting : ouvre une exécution, la termine, puis ne peut plus la modifier", async () => {
    const id = randomUUID();
    await db.as("app_prospecting", () => open(id));
    await db.as("app_prospecting", () => db.query("update agency.assistant_runs set status = 'done', reply = '{\"ok\":true}'::jsonb, job_ids = array[gen_random_uuid()], finished_at = now() where request_id = $1", [id]));
    const rows = (await db.as("app_prospecting", () => db.query<{ status: string }>("select status from agency.assistant_runs where request_id = $1", [id]))).rows;
    expect(rows[0]!.status).toBe("done");
    // une exécution terminée n'est plus visible pour la mise à jour : 0 ligne modifiée
    const upd = await db.as("app_prospecting", () => db.query("update agency.assistant_runs set status = 'failed', finished_at = now() where request_id = $1 returning request_id", [id]));
    expect(upd.rows).toHaveLength(0);
    expect((await db.query<{ status: string }>("select status from agency.assistant_runs where request_id = $1", [id])).rows[0]!.status).toBe("done");
  });

  it("app_prospecting ne peut ni réécrire la demande/le plan, ni ouvrir une exécution déjà terminée, ni usurper une identité, ni supprimer", async () => {
    const id = randomUUID();
    await db.as("app_prospecting", () => open(id));
    expect(await db.as("app_prospecting", () => errorOf(() => db.query("update agency.assistant_runs set text = 'autre' where request_id = $1", [id])))).toMatch(/permission denied/i);
    expect(await db.as("app_prospecting", () => errorOf(() => db.query("update agency.assistant_runs set plan = '[]'::jsonb where request_id = $1", [id])))).toMatch(/permission denied/i);
    expect(await db.as("app_prospecting", () => errorOf(() => db.query("insert into agency.assistant_runs (request_id, text, status, finished_at) values ($1, 'x', 'done', now())", [randomUUID()])))).toMatch(/row-level security/i);
    expect(await db.as("app_prospecting", () => errorOf(() => db.query("insert into agency.assistant_runs (request_id, text, user_id) values ($1, 'x', $2)", [randomUUID(), db.adminId])))).toMatch(/row-level security/i);
    expect(await db.as("app_prospecting", () => errorOf(() => db.query("delete from agency.assistant_runs where request_id = $1", [id])))).toMatch(/permission denied/i);
  });

  it("contraintes : texte ≤ 300, terminée ⇔ date de fin, réponse ≤ 256 Kio, statut valide", async () => {
    expect(await errorOf(() => open(randomUUID(), "x".repeat(301)))).toMatch(/check/i);
    expect(await errorOf(() => db.query("insert into agency.assistant_runs (request_id, text, status) values ($1, 'x', 'done')", [randomUUID()]))).toMatch(/check/i);
    expect(await errorOf(() => db.query("insert into agency.assistant_runs (request_id, text, status, finished_at) values ($1, 'x', 'running', now())", [randomUUID()]))).toMatch(/check/i);
    expect(await errorOf(() => db.query("insert into agency.assistant_runs (request_id, text, reply) values ($1, 'x', to_jsonb(repeat('a', 300000)))", [randomUUID()]))).toMatch(/check/i);
    expect(await errorOf(() => db.query("insert into agency.assistant_runs (request_id, text, status) values ($1, 'x', 'bizarre')", [randomUUID()]))).toMatch(/check/i);
  });

  it("app_admin (humain déclaré) : lecture et écriture ; sans identité humaine : rien ; jamais de suppression", async () => {
    const id = randomUUID();
    await db.as("app_prospecting", () => open(id));
    expect((await db.as("app_admin", () => db.query("select 1 from agency.assistant_runs"), { adminUserId: db.adminId })).rows).toHaveLength(1);
    expect((await db.as("app_admin", () => db.query("select 1 from agency.assistant_runs"))).rows).toHaveLength(0); // is_admin() faux : RLS filtre tout
    expect(await db.as("app_admin", () => errorOf(() => db.query("delete from agency.assistant_runs")), { adminUserId: db.adminId })).toMatch(/permission denied/i);
  });

  it("anon / authenticated / service_role n'ont aucun accès (refus par défaut)", async () => {
    for (const r of ["anon", "authenticated", "service_role"]) {
      const exists = (await db.query<{ n: string }>("select count(*) n from pg_roles where rolname = $1", [r])).rows[0]!.n;
      if (Number(exists) === 0) continue;
      await db.exec(`set role ${r}`);
      const err = await errorOf(() => db.query("select 1 from agency.assistant_runs"));
      await db.exec("reset role");
      expect(err).toMatch(/permission denied/i);
    }
  });
});
