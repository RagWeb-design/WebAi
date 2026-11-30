import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BuilderReviewRepository } from "@/agents/website-builder/repository";
import { startFixtureServer, type FixtureServer } from "./helpers/builder";
import { drainBuilds, enqueueBuild, makeBuilder, rmDir, seedDossier, tmpDemoDir } from "./helpers/builder-db";
import { errorOf, newTestDb, roleClient, type TestDb } from "./helpers/db";

let fx: FixtureServer;
let db: TestDb;
let dir: string;
beforeAll(async () => { fx = await startFixtureServer(); });
afterAll(async () => fx.close());
beforeEach(async () => { db = await newTestDb(); dir = tmpDemoDir(); });
afterEach(async () => { await db.close(); rmDir(dir); });

const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);
async function built(name: "hotel" | "cabinet" = "hotel") {
  const s = await seedDossier(db, fx, name);
  await enqueueBuild(db, s.businessId, s.dossierId, `k-${name}`);
  await drainBuilds(db, makeBuilder(db, dir));
  const buildId = (await db.query<{ id: string }>("select id from agency.site_builds where business_id = $1", [s.businessId])).rows[0]!.id;
  return { ...s, buildId };
}

describe("Migration 10 : catalogue, contraintes et droits", () => {
  it("les neuf modèles sont publiés, immuables, et chaque version de démonstration pointe vers un modèle publié", async () => {
    expect(await count("select count(*) n from agency.template_versions where status = 'published'")).toBe(9);
    expect(await errorOf(() => db.query("update agency.template_versions set schema = '{}'::jsonb where status = 'published'"))).toMatch(/immuable/i);
    const { buildId } = await built();
    expect(await count("select count(*) n from agency.site_builds b join agency.site_configs c on c.id = b.site_config_id join agency.template_versions tv on tv.id = c.template_version_id join agency.templates t on t.id = tv.template_id where b.id = $1 and t.slug = b.template_slug and tv.status = 'published'", [buildId])).toBe(1);
  });

  it("contraintes : avis cohérent, validation impossible si la vérification a échoué, une version par numéro, une version par tâche", async () => {
    const { buildId, businessId } = await built();
    const base = "update agency.site_builds set";
    expect(await errorOf(() => db.query(`${base} review_status = 'validated' where id = $1`, [buildId]))).toMatch(/check|humain/i); // avis sans humain
    expect(await errorOf(() => db.query(`${base} verdict = 'failed', review_status = 'validated', reviewed_by = $2, reviewed_at = now() where id = $1`, [buildId, db.adminId]))).toMatch(/immuable|check/i);
    const row = (await db.query<Record<string, unknown>>("select * from agency.site_builds where id = $1", [buildId])).rows[0]!;
    const insert = (over: Record<string, unknown>) => {
      const r: Record<string, unknown> = { ...row, id: undefined, ...over };
      const cols = Object.keys(r).filter((k) => r[k] !== undefined);
      return db.query(`insert into agency.site_builds (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}${["files", "validation", "screenshots", "config"].includes(cols[i]!) ? "::jsonb" : ""}`).join(", ")})`, cols.map((k) => (typeof r[k] === "object" && r[k] !== null && !(r[k] instanceof Date) ? JSON.stringify(r[k]) : r[k])));
    };
    expect(await errorOf(() => insert({ job_id: null }))).toMatch(/unique|duplicate/i); // même (prospect, version)
    expect(await errorOf(() => insert({ version: 2 }))).toMatch(/unique|duplicate/i); // même tâche
    expect(await errorOf(() => db.as("app_admin", () => insert({ version: 2, job_id: null, verdict: "failed", review_status: "validated", reviewed_by: db.adminId, reviewed_at: new Date().toISOString() }), { adminUserId: db.adminId }))).toMatch(/check/i);
    expect(await errorOf(() => insert({ version: 2, job_id: null, preview_key: "../x" }))).toMatch(/check/i);
    expect(await errorOf(() => insert({ version: 2, job_id: null, content_hash: "xyz" }))).toMatch(/check/i);
    expect(businessId).toBeTruthy();
  });

  it("le contenu d'une version est immuable, même pour un humain ; seul l'avis évolue", async () => {
    const { buildId } = await built();
    const admin = (sql: string, p: unknown[] = []) => db.as("app_admin", () => db.query(sql, p), { adminUserId: db.adminId });
    expect(await errorOf(() => admin("update agency.site_builds set verdict = 'passed', template_slug = 'hotel-elegant', config = '{}'::jsonb where id = $1", [buildId]))).toMatch(/immuable/i);
    expect(await errorOf(() => admin("update agency.site_builds set validation = '{}'::jsonb where id = $1", [buildId]))).toMatch(/immuable/i);
    expect(await errorOf(() => admin("update agency.site_builds set review_status = 'needs_fix', reviewed_by = $2, reviewed_at = now(), review_note = 'logo à corriger' where id = $1", [buildId, db.adminId]))).toBeNull();
  });

  it("la production n'a aucun accès aux versions ; la prospection ne peut ni les modifier ni les supprimer", async () => {
    await built();
    const prod = roleClient(db, "app_production");
    expect(await errorOf(() => prod.query("select 1 from agency.site_builds"))).toMatch(/permission denied/i);
    expect(await errorOf(() => prod.query("delete from agency.site_builds"))).toMatch(/permission denied/i);
    const p = roleClient(db, "app_prospecting");
    expect((await p.query("select id from agency.site_builds")).rows).toHaveLength(1);
    expect(await errorOf(() => p.query("update agency.site_builds set review_note = 'x'"))).toMatch(/permission denied/i);
    expect(await errorOf(() => p.query("delete from agency.site_builds"))).toMatch(/permission denied/i);
  });

  it("supprimer un prospect supprime ses configurations et versions (aucune donnée orpheline)", async () => {
    const { businessId } = await built();
    await db.query("delete from agency.businesses where id = $1", [businessId]);
    expect(await count("select count(*) n from agency.site_builds")).toBe(0);
    expect(await count("select count(*) n from agency.site_configs")).toBe(0);
  });
});

describe("Validation humaine : aucune démonstration n'est « prête » sans un humain", () => {
  it("un agent ne peut ni déclarer une démonstration prête, ni créer une version déjà validée", async () => {
    const { buildId, businessId } = await built();
    const p = roleClient(db, "app_prospecting");
    expect(await errorOf(() => p.query("update agency.site_configs set status = 'ready' where business_id = $1", [businessId]))).toMatch(/humain/i);
    const row = (await db.query<{ site_config_id: string; dossier_id: string }>("select site_config_id, dossier_id from agency.site_builds where id = $1", [buildId])).rows[0]!;
    expect(await errorOf(() => p.query(
      `insert into agency.site_builds (business_id, site_config_id, dossier_id, version, builder_version, config_version, template_slug, template_version, content_hash, verdict, completeness, preview_key, config, review_status, reviewed_by, reviewed_at)
       values ($1, $2, $3, 9, '1.0.0', '1.0.0', 'hotel-elegant', '1.0.0', $4, 'passed', 90, 'preview-key-9', '{}'::jsonb, 'validated', $5, now())`,
      [businessId, row.site_config_id, row.dossier_id, "a".repeat(64), db.adminId],
    ))).toMatch(/validée|permission|policy|violates|humain/i);
    expect(await errorOf(() => p.query("update agency.site_builds set review_status = 'validated', reviewed_by = $2, reviewed_at = now() where id = $1", [buildId, db.adminId]))).toMatch(/permission denied/i);
  });

  it("sans identité d'humain déclarée, l'avis est refusé ; avec elle, il est enregistré et la configuration devient prête", async () => {
    const { buildId, businessId } = await built();
    const noId = new BuilderReviewRepository(roleClient(db, "app_admin"), db.adminId);
    // sans humain déclaré, la sécurité par ligne masque la version : l'avis est refusé, rien n'est modifié
    expect(await noId.review(buildId, "validated", null)).toMatchObject({ ok: false });
    expect((await db.query<{ review_status: string }>("select review_status from agency.site_builds where id = $1", [buildId])).rows[0]!.review_status).toBe("pending");
    const repo = new BuilderReviewRepository(roleClient(db, "app_admin", { adminUserId: db.adminId }), db.adminId);
    expect(await repo.review(buildId, "validated", "Prête pour présentation")).toEqual({ ok: true });
    const b = (await db.query<{ review_status: string; reviewed_by: string; review_note: string }>("select review_status, reviewed_by, review_note from agency.site_builds where id = $1", [buildId])).rows[0]!;
    expect(b).toMatchObject({ review_status: "validated", reviewed_by: db.adminId, review_note: "Prête pour présentation" });
    expect((await db.query<{ status: string }>("select status from agency.site_configs where business_id = $1", [businessId])).rows[0]!.status).toBe("ready");
    // rien n'est publié ni partagé : aucun déploiement, aucune tâche de publication, aucun message
    expect(await count("select count(*) n from agency.deployments")).toBe(0);
    expect(await count("select count(*) n from agency.jobs where step in ('publish_demo', 'draft_outreach', 'provision')")).toBe(0);
    expect(await count("select count(*) n from agency.messages")).toBe(0);
    expect(await count("select count(*) n from agency.events where type = 'builder.review_validated'")).toBe(1);
    // « à corriger » rétablit le brouillon
    expect(await repo.review(buildId, "needs_fix", "Corriger les horaires")).toEqual({ ok: true });
    expect((await db.query<{ status: string }>("select status from agency.site_configs where business_id = $1", [businessId])).rows[0]!.status).toBe("draft");
  });

  it("l'humain doit être celui déclaré (reviewed_by) ; seule la dernière version reçoit un avis ; une nouvelle version annule la validation", async () => {
    const { buildId, businessId, dossierId } = await built();
    const asAdmin = (id: string) => new BuilderReviewRepository(roleClient(db, "app_admin", { adminUserId: db.adminId }), id);
    expect(await errorOf(() => asAdmin("00000000-0000-4000-8000-0000000000ff").review(buildId, "validated", null))).toMatch(/humain connecté/i);
    expect(await asAdmin(db.adminId).review(buildId, "validated", null)).toEqual({ ok: true });
    await enqueueBuild(db, businessId, dossierId, "k-force", { force: true });
    await drainBuilds(db, makeBuilder(db, dir));
    expect(await count("select count(*) n from agency.site_builds where business_id = $1", [businessId])).toBe(2);
    // la nouvelle version repart « en attente » et la configuration redevient un brouillon : la validation précédente ne couvre pas la nouvelle version
    expect((await db.query<{ status: string }>("select status from agency.site_configs where business_id = $1", [businessId])).rows[0]!.status).toBe("draft");
    expect(await asAdmin(db.adminId).review(buildId, "validated", null)).toMatchObject({ ok: false, reason: expect.stringMatching(/dernière version/) });
    const latest = (await db.query<{ id: string; review_status: string }>("select id, review_status from agency.site_builds where business_id = $1 order by version desc limit 1", [businessId])).rows[0]!;
    expect(latest.review_status).toBe("pending");
  });

  it("une version dont la vérification a échoué ne peut pas être validée", async () => {
    const { buildId } = await built();
    // simulation : la version est enregistrée avec le verdict « failed » (par le propriétaire de la base, pour le test)
    await db.query("alter table agency.site_builds disable trigger site_builds_guard");
    await db.query("update agency.site_builds set verdict = 'failed' where id = $1", [buildId]);
    await db.query("alter table agency.site_builds enable trigger site_builds_guard");
    const repo = new BuilderReviewRepository(roleClient(db, "app_admin", { adminUserId: db.adminId }), db.adminId);
    expect(await repo.review(buildId, "validated", null)).toMatchObject({ ok: false, reason: expect.stringMatching(/échoué|partielle/) });
    expect(await repo.review(buildId, "needs_fix", "à refaire")).toEqual({ ok: true });
    expect(await repo.review("pas-un-uuid", "validated", null)).toMatchObject({ ok: false });
  });
});
