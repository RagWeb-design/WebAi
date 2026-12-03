import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listMigrations, applyMigrations } from "@/db/migrations";
import { JOB_STEPS } from "@/core/jobs";
import { LEAD_STATUSES } from "@/core/status";
import { errorOf, insertBusiness, newTestDb, type TestDb } from "./helpers/db";

let db: TestDb;
beforeAll(async () => {
  db = await newTestDb();
});
afterAll(async () => {
  await db.close();
});

describe("migrations", () => {
  it("sont ordonnées et nommées avec un horodatage", () => {
    const names = listMigrations().map((m) => m.name);
    expect(names.length).toBe(17);
    expect([...names].sort()).toEqual(names);
  });

  it("s'appliquent sur une base vierge et sont rejouables sans effet", async () => {
    expect(await applyMigrations(db)).toEqual([]);
  });

  it("créent les dix-huit tables demandées dans un schéma dédié", async () => {
    const { rows } = await db.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'agency' order by 1",
    );
    const names = rows.map((r) => r.tablename);
    for (const t of [
      "businesses", "contacts", "campaigns", "audits", "facts", "scores", "templates", "site_configs",
      "deployments", "messages", "deals", "payments", "clients", "production_packages", "production_projects",
      "tasks", "jobs", "events",
    ]) {
      expect(names, t).toContain(t);
    }
  });

  it("activent la RLS sur toutes les tables du schéma", async () => {
    const { rows } = await db.query<{ tablename: string; rowsecurity: boolean }>(
      "select tablename, rowsecurity from pg_tables where schemaname = 'agency'",
    );
    expect(rows.filter((r) => !r.rowsecurity).map((r) => r.tablename)).toEqual([]);
  });

  it("indexent chaque clé étrangère côté enfant", async () => {
    const { rows } = await db.query<{ tbl: string; col: string }>(`
      select cl.relname as tbl, a.attname as col
      from pg_constraint c
      join pg_class cl on cl.oid = c.conrelid
      join pg_namespace n on n.oid = cl.relnamespace and n.nspname = 'agency'
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f'
        and not exists (
          select 1 from pg_index i
          where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1]
        )`);
    expect(rows).toEqual([]);
  });

  it("reflètent exactement les statuts du code TypeScript", async () => {
    for (const s of LEAD_STATUSES) {
      if (s === "errored" || s === "suspended" || s === "dormant") continue; // exigent previous_status
      const id = `s-${s}`;
      const err = await errorOf(() =>
        db.query(
          "insert into agency.businesses (source, source_id, name, normalized_name, status) values ('fixture', $1, 'x', 'x', $2)",
          [id, s],
        ),
      );
      // à l'insertion seul `detected` est accepté, mais jamais pour cause de CHECK inconnu
      if (s === "detected") expect(err, s).toBeNull();
      else expect(err, s).toMatch(/statut detected/);
    }
    const bad = await errorOf(() =>
      db.query("insert into agency.businesses (source, source_id, name, normalized_name, status) values ('fixture','bad','x','x','nope')"),
    );
    expect(bad).toMatch(/check|statut/i);
  });

  it("reflètent exactement les étapes de tâche du code TypeScript", async () => {
    const id = await insertBusiness(db);
    for (const step of JOB_STEPS) {
      if (step === "provision") continue; // exige un acompte (testé dans db-guards)
      const key = `k-${step}`;
      const res = await db.query<{ id: string | null }>(
        "select agency.enqueue_job($1, $2, null, '{}'::jsonb, $3, $4) as id",
        [step, id, key, "a".repeat(64)],
      );
      expect(res.rows[0]!.id, step).toBeTruthy();
    }
    const bad = await errorOf(() =>
      db.query("select agency.enqueue_job('nope', null, null, '{}'::jsonb, 'kk', $1)", ["b".repeat(64)]),
    );
    expect(bad).toMatch(/check/i);
  });
});

describe("registre des migrations sur une base de type Supabase", () => {
  it("est fermé à anon, authenticated et service_role (public est exposé par l'API)", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const raw = new PGlite();
    const client = { query: async (sql: string, p?: unknown[]) => ({ rows: (await raw.query(sql, p as never)).rows as never[] }), exec: async (sql: string) => void (await raw.exec(sql)), transaction: async () => { throw new Error("inutilisé"); }, close: async () => raw.close() };
    await raw.exec("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;");
    await raw.exec("alter default privileges in schema public grant all on tables to anon, authenticated, service_role;");
    await applyMigrations(client as never);
    const acl = await raw.query<{ r: string; sel: boolean; ins: boolean }>(
      "select r, has_table_privilege(r, 'public._agency_migrations', 'select') sel, has_table_privilege(r, 'public._agency_migrations', 'insert') ins from unnest(array['anon','authenticated','service_role']) r",
    );
    expect(acl.rows.every((x) => !x.sel && !x.ins)).toBe(true);
    const rls = await raw.query<{ relrowsecurity: boolean }>("select relrowsecurity from pg_class where oid = 'public._agency_migrations'::regclass");
    expect(rls.rows[0]!.relrowsecurity).toBe(true);
    await raw.close();
  }, 120_000);
});
