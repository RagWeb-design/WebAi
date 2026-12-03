import { afterAll, describe, expect, it } from "vitest";
import { PgScreenshotStore } from "@/agents/website-auditor/pg-screenshots";
import { PgDemoStore } from "@/agents/website-builder/pg-store";
import { hashInput } from "@/core/jobs";
import { createPgClient, poolConfig, type ScopedSqlClient } from "@/db/pg";
import { asRole } from "@/db/role-client";
import { createStores, storageBackend } from "@/runners/stores";

/**
 * Recette de l'adaptateur sur un PostgreSQL RÉEL (rôles, privilèges et transactions vrais).
 * Exécutée seulement si RECETTE_PG_URL est définie (chaîne du rôle de connexion `app_web` d'une base LOCALE de recette, migrations appliquées).
 * Sans elle, ces tests sont ignorés : la suite normale n'a besoin d'aucun serveur PostgreSQL.
 */
const URL_ = process.env["RECETTE_PG_URL"];
const ADMIN = process.env["RECETTE_ADMIN_USER_ID"] ?? "11111111-1111-4111-8111-111111111111";
const d = describe.skipIf(!URL_);
let pg: ScopedSqlClient | null = null;
const client = (): ScopedSqlClient => (pg ??= createPgClient({ connectionString: URL_!, disableTls: true }));
afterAll(async () => { await pg?.close(); });

describe("configuration de connexion (sans serveur)", () => {
  it("TLS vérifié par défaut ; le désactiver n'est accepté que pour une base locale", () => {
    expect(poolConfig({ connectionString: "postgresql://u:p@db.example.com:6543/postgres" }).ssl).toMatchObject({ rejectUnauthorized: true });
    expect(poolConfig({ connectionString: "postgresql://u:p@127.0.0.1:5432/x", disableTls: true }).ssl).toBe(false);
    expect(() => poolConfig({ connectionString: "postgresql://u:p@db.example.com:6543/postgres", disableTls: true })).toThrow(/sans TLS/);
    expect(poolConfig({ connectionString: "postgresql://u:p@db.example.com/x", caPem: "PEM" }).ssl).toMatchObject({ rejectUnauthorized: true, ca: "PEM" });
  });
  it("le stockage de fichiers suit l'environnement : PostgreSQL en production, dossier local en développement, forçable", () => {
    expect(storageBackend({ NODE_ENV: "production" })).toBe("postgres");
    expect(storageBackend({ NODE_ENV: "development" })).toBe("local");
    expect(storageBackend({ NODE_ENV: "production", STORAGE_BACKEND: "local" })).toBe("local");
    expect(storageBackend({ NODE_ENV: "test", STORAGE_BACKEND: "postgres" })).toBe("postgres");
  });
});

d("PostgreSQL réel : rôles et privilèges", () => {
  it("le rôle de connexion n'a aucun privilège propre ; chaque requête endosse un rôle applicatif le temps de sa transaction seulement", async () => {
    await expect(client().query("select count(*) from agency.businesses")).rejects.toThrow(/permission denied/);
    expect((await asRole(client(), "app_prospecting").query<{ u: string }>("select current_user u")).rows[0]!.u).toBe("app_prospecting");
    expect((await client().query<{ u: string }>("select current_user u")).rows[0]!.u).not.toBe("app_prospecting"); // le rôle n'a pas « fui » vers la connexion
  });
  it("le rôle de production est inaccessible depuis l'application", async () => {
    await expect(asRole(client(), "app_production").query("select 1")).rejects.toThrow(/permission denied to set role/);
  });
  it("« humain » = rôle app_admin ET identité déclarée : sans identité ou avec une inconnue, is_admin() est faux", async () => {
    const isAdmin = async (id?: string) => (await asRole(client(), "app_admin", id ? { adminUserId: id } : {}).query<{ a: boolean }>("select agency.is_admin() a")).rows[0]!.a;
    expect(await isAdmin()).toBe(false);
    expect(await isAdmin("22222222-2222-4222-8222-222222222222")).toBe(false);
    expect(await isAdmin(ADMIN)).toBe(true);
    expect((await asRole(client(), "app_prospecting", { adminUserId: ADMIN }).query<{ a: boolean }>("select agency.is_admin() a")).rows[0]!.a).toBe(false); // un agent ne se fait pas passer pour un humain
  });
  it("transaction : tout ou rien", async () => {
    const p = asRole(client(), "app_prospecting");
    const key = `tx-${Date.now()}`;
    await expect(p.transaction(async (tx) => {
      await tx.query("insert into agency.file_objects (namespace, object_key, path, content, content_type) values ('demo', $1, 'review/index.html', $2, 'text/html')", [key, Buffer.from("x")]);
      throw new Error("annulation voulue");
    })).rejects.toThrow("annulation voulue");
    expect((await p.query("select 1 from agency.file_objects where object_key = $1", [key])).rows).toHaveLength(0);
  });
  it("types alignés sur PGlite : count() est un nombre, interval un texte, bytea un Buffer", async () => {
    const r = (await asRole(client(), "app_prospecting").query<{ c: unknown; iv: unknown }>("select count(*) c, interval '1 day' iv")).rows[0]!;
    expect(typeof r.c).toBe("number"); expect(r.iv).toBe("1 day");
  });
  it("la file reste agency.jobs : mise en file idempotente et réclamation par le rôle de prospection", async () => {
    const p = asRole(client(), "app_prospecting");
    const k = `recette-${Date.now()}`;
    const a = (await p.query<{ id: string | null }>("select agency.enqueue_job('discover', null, null, '{}'::jsonb, $1, $2) id", [k, hashInput({ k })])).rows[0]!.id;
    const b = (await p.query<{ id: string | null }>("select agency.enqueue_job('discover', null, null, '{}'::jsonb, $1, $2) id", [k, hashInput({ k })])).rows[0]!.id;
    expect(a).toBeTruthy(); expect(b === null || b === a).toBe(true); // doublon : rien de nouveau
    const claimed = (await p.query<{ id: string }>("select * from agency.claim_job(array['discover']::text[], 'recette')")).rows;
    expect(claimed.length).toBeGreaterThanOrEqual(1);
    await p.query("select agency.complete_job($1::uuid)", [claimed[0]!.id]);
    await expect(asRole(client(), "app_prospecting").query("select agency.enqueue_job('provision', null, null, '{}'::jsonb, $1, $2)", [`p-${k}`, hashInput({ p: k })])).rejects.toThrow();
  });
});

d("PostgreSQL réel : stockage des fichiers générés (aucune dépendance au disque)", () => {
  const stores = () => createStores(asRole(client(), "app_prospecting"), { NODE_ENV: "production" });
  const html = (s: string) => ({ path: "index.html", content: Buffer.from(s), contentType: "text/html; charset=utf-8" });
  it("PgDemoStore : écrit, lit, remplace de façon atomique, purge ; refuse chemins et clés hors liste", async () => {
    const s = stores().demo; const key = `demo-${Date.now()}`;
    expect(s).toBeInstanceOf(PgDemoStore);
    await s.write(key, "review", [html("<h1>v1</h1>"), { path: "assets/site.css", content: Buffer.from("a{}"), contentType: "text/css; charset=utf-8" }]);
    expect((await s.read(key, "review", ""))!.content.toString()).toBe("<h1>v1</h1>");
    expect((await s.read(key, "review", "assets/site.css"))!.contentType).toContain("text/css");
    await s.write(key, "review", [html("<h1>v2</h1>")]);
    expect((await s.read(key, "review", ""))!.content.toString()).toBe("<h1>v2</h1>");
    expect(await s.read(key, "review", "assets/site.css")).toBeNull(); // la reprise remplace l'ensemble
    expect(await s.read(key, "share", "")).toBeNull();
    expect(await s.read(key, "review", "../../etc/passwd")).toBeNull();
    await expect(s.write(key, "review", [{ path: "../evil.html", content: Buffer.from("x"), contentType: "text/html" }])).rejects.toThrow(/refusé/);
    await expect(s.write("../x", "review", [html("x")])).rejects.toThrow(/invalide/);
    await s.remove(key);
    expect(await s.read(key, "review", "")).toBeNull();
  });
  it("PgScreenshotStore : aller-retour binaire exact, espaces de noms séparés, noms validés", async () => {
    const { auditShots, builderShots } = stores(); const key = `shot${Date.now()}`;
    expect(auditShots).toBeInstanceOf(PgScreenshotStore);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2, 3, 0xff, 0xd9]);
    const rel = await auditShots.save(key, "mobile", jpg);
    expect(rel).toBe(`${key}/mobile.jpg`);
    expect((await auditShots.read(rel))!.equals(jpg)).toBe(true);
    expect(await builderShots.read(rel)).toBeNull(); // autre espace de noms
    expect(await auditShots.read("../mobile.jpg")).toBeNull();
    await expect(auditShots.save(key, "../x", jpg)).rejects.toThrow(/invalide/);
  });
  it("le tableau de bord (app_admin) lit les fichiers mais ne peut ni en écrire ni en supprimer", async () => {
    const adm = asRole(client(), "app_admin", { adminUserId: ADMIN });
    await expect(adm.query("insert into agency.file_objects (namespace, object_key, path, content, content_type) values ('demo', 'adminwrite', 'review/index.html', $1, 'text/html')", [Buffer.from("x")])).rejects.toThrow(/permission denied/);
    await expect(adm.query("delete from agency.file_objects")).rejects.toThrow(/permission denied/);
    expect((await adm.query("select count(*) from agency.file_objects")).rows).toHaveLength(1);
  });
  it("un fichier trop gros est refusé par la base", async () => {
    await expect(asRole(client(), "app_prospecting").query("insert into agency.file_objects (namespace, object_key, path, content, content_type) values ('demo', 'big00001', 'review/index.html', $1, 'text/html')", [Buffer.alloc(20_000_001)])).rejects.toThrow(/check|violates/);
  });
});
