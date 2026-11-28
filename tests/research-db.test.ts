import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { researchBusiness } from "@/agents/business-research/engine";
import { ResearchRepository } from "@/agents/business-research/repository";
import type { Dossier } from "@/agents/business-research/dossier";
import { errorOf, insertBusiness, newTestDb, roleClient, type TestDb } from "./helpers/db";
import { fetcherFor, startFixtureServer, subjectOf, type FixtureServer } from "./helpers/research";

let db: TestDb;
let fx: FixtureServer;
beforeAll(async () => { fx = await startFixtureServer(); });
afterAll(async () => fx.close());
beforeEach(async () => { db = await newTestDb(); });
afterEach(async () => db.close());

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);

async function dossierFor(host: string, over = {}): Promise<{ dossier: Dossier; businessId: string }> {
  const businessId = await insertBusiness(db, { name: "Chez Soleil", normalized_name: "chez soleil", website_url: `https://${host}.fixture.test/` });
  const { dossier } = await researchBusiness(subjectOf({ businessId, websiteUrl: `https://${host}.fixture.test/`, ...over }), { fetcher: fetcherFor(fx), options: { providers: ["internal", "website"] } });
  return { dossier, businessId };
}

describe("Base de données : dossiers de recherche", () => {
  it("enregistre dossier, sources, faits et preuves ; chaque fait confirmé a une preuve en base", async () => {
    const { dossier, businessId } = await dossierFor("vitrine");
    const repo = new ResearchRepository(roleClient(db, "app_prospecting"));
    const saved = await repo.saveDossier(dossier, businessId, null, hash("a"));
    expect(saved.created).toBe(true);
    expect(await count("select count(*) n from agency.research_dossiers")).toBe(1);
    expect(await count("select count(*) n from agency.research_sources where dossier_id = $1", [saved.id])).toBe(dossier.sources.length);
    expect(await count("select count(*) n from agency.research_facts where dossier_id = $1", [saved.id])).toBe(dossier.facts.length);
    expect(await count("select count(*) n from agency.research_facts f where status = 'CONFIRMED' and not exists (select 1 from agency.research_evidence e where e.fact_id = f.id)")).toBe(0);
    const stored = (await db.query<{ dossier: Dossier; fact_counts: Record<string, number> }>("select dossier, fact_counts from agency.research_dossiers")).rows[0]!;
    expect(stored.dossier.schema_version).toBe(dossier.schema_version);
    expect(stored.fact_counts["confirmed"]).toBeGreaterThan(20);
    expect(await count("select count(*) n from agency.events where type = 'research.dossier_saved'")).toBe(1);
  });

  it("une tâche = un dossier : rejouer l'enregistrement ne duplique rien", async () => {
    const { dossier, businessId } = await dossierFor("vitrine");
    const repo = new ResearchRepository(roleClient(db, "app_prospecting"));
    const job = (await db.query<{ id: string }>("select agency.enqueue_job('research', $1, null, '{}'::jsonb, 'k', $2) as id", [businessId, hash("k")])).rows[0]!.id;
    const a = await repo.saveDossier(dossier, businessId, job, hash("a"));
    const b = await repo.saveDossier(dossier, businessId, job, hash("a"));
    expect(b).toEqual({ id: a.id, created: false });
    expect(await count("select count(*) n from agency.research_dossiers")).toBe(1);
    expect(await count("select count(*) n from agency.research_facts")).toBe(dossier.facts.length);
  });

  it("transaction : un fait CONFIRMED sans preuve fait échouer l'enregistrement ENTIER (rien ne subsiste)", async () => {
    const { dossier, businessId } = await dossierFor("vitrine");
    const forged: Dossier = JSON.parse(JSON.stringify(dossier));
    const target = forged.facts.find((f) => f.status === "CONFIRMED")!;
    target.evidence = []; // fait « confirmé » sans aucune preuve : forgé après la validation du moteur
    const repo = new ResearchRepository(roleClient(db, "app_prospecting"));
    const err = await errorOf(() => repo.saveDossier(forged, businessId, null, hash("x")));
    expect(err).toMatch(/sans preuve/i);
    for (const t of ["research_dossiers", "research_sources", "research_facts", "research_evidence"]) expect(await count(`select count(*) n from agency.${t}`), t).toBe(0);
    expect(await count("select count(*) n from agency.events where type = 'research.dossier_saved'")).toBe(0);
  });

  it("contraintes : inconnu avec valeur, hypothèse sans fondement ou trop sûre, source Google Places, extrait vide", async () => {
    const { dossier, businessId } = await dossierFor("vitrine");
    const repo = new ResearchRepository(db);
    const { id } = await repo.saveDossier(dossier, businessId, null, hash("c"));
    const fact = (status: string, value: string | null, extra = "") =>
      db.query(`insert into agency.research_facts (dossier_id, business_id, key, value, status, confidence ${extra ? ", " + extra.split("=")[0] : ""}) values ($1, $2, 'contact.hours', $3, $4, ${status === "UNKNOWN" ? 0 : 0.5} ${extra ? ", " + extra.split("=")[1] : ""})`, [id, businessId, value, status]);
    expect(await errorOf(() => fact("UNKNOWN", "inventé", "unknown_reason='x'"))).toMatch(/check/i); // inconnu avec valeur
    expect(await errorOf(() => fact("UNKNOWN", null))).toMatch(/check/i); // inconnu sans raison
    expect(await errorOf(() => fact("INFERRED", "x"))).toMatch(/check/i); // hypothèse sans fondement
    expect(await errorOf(() => db.query("insert into agency.research_facts (dossier_id, business_id, key, value, status, confidence, basis) values ($1, $2, 'brand.tone', 'x', 'INFERRED', 0.9, '[\"fact:a\"]')", [id, businessId]))).toMatch(/check/i); // trop sûre
    expect(await errorOf(() => db.query("insert into agency.research_sources (dossier_id, business_id, provider, kind, url, status, reliability) values ($1, $2, 'google_places', 'directory', 'https://x.test/', 'ok', 0.9)", [id, businessId]))).toMatch(/check/i); // D-013
    expect(await errorOf(() => db.query("insert into agency.research_sources (dossier_id, business_id, provider, kind, status, reliability) values ($1, $2, 'website', 'official_website', 'ok', 0.9)", [id, businessId]))).toMatch(/check/i); // source web sans URL
    const f = (await db.query<{ id: string }>("select id from agency.research_facts where dossier_id = $1 and status = 'CONFIRMED' limit 1", [id])).rows[0]!.id;
    const s = (await db.query<{ id: string }>("select id from agency.research_sources where dossier_id = $1 limit 1", [id])).rows[0]!.id;
    expect(await errorOf(() => db.query("insert into agency.research_evidence (fact_id, source_id, evidence_type, snippet, confidence) values ($1, $2, 'official_text', '   ', 0.5)", [f, s]))).toMatch(/check/i);
    expect(await errorOf(() => db.query("update agency.research_dossiers set dossier = '{\"schema_version\":\"9.9.9\"}'::jsonb where id = $1", [id]))).toMatch(/check/i); // version incohérente
  });
});

describe("Base de données : droits (moindre privilège)", () => {
  it("la production n'a AUCUN accès aux dossiers de recherche", async () => {
    const { dossier, businessId } = await dossierFor("vitrine");
    await new ResearchRepository(db).saveDossier(dossier, businessId, null, hash("p"));
    const prod = roleClient(db, "app_production");
    for (const t of ["research_dossiers", "research_sources", "research_facts", "research_evidence"]) {
      expect(await errorOf(() => prod.query(`select 1 from agency.${t}`)), t).toMatch(/permission denied/i);
      expect(await errorOf(() => prod.query(`delete from agency.${t}`)), t).toMatch(/permission denied/i);
    }
  });

  it("la prospection lit et écrit les dossiers, mais ne les modifie ni ne les supprime", async () => {
    const { dossier, businessId } = await dossierFor("vitrine");
    const prospecting = roleClient(db, "app_prospecting");
    const saved = await new ResearchRepository(prospecting).saveDossier(dossier, businessId, null, hash("q"));
    expect((await prospecting.query("select id from agency.research_dossiers")).rows).toHaveLength(1);
    expect(await errorOf(() => prospecting.query("update agency.research_dossiers set status = 'complete' where id = $1", [saved.id]))).toMatch(/permission denied/i);
    expect(await errorOf(() => prospecting.query("delete from agency.research_facts"))).toMatch(/permission denied/i);
    expect(await errorOf(() => prospecting.query("update agency.research_facts set value = 'x'"))).toMatch(/permission denied/i);
  });

  it("la prospection ne peut écrire ni sur les paiements ni sur la production, ni mettre en file une tâche de production", async () => {
    const prospecting = roleClient(db, "app_prospecting");
    // lecture seule des paiements (conception des phases précédentes) ; aucune écriture
    expect(await errorOf(() => prospecting.query("insert into agency.payments (deal_id, kind, provider, provider_ref, amount_gnf) values (gen_random_uuid(), 'deposit', 'cash', 'x', 1)"))).toMatch(/permission denied/i);
    expect(await errorOf(() => prospecting.query("update agency.payments set amount_gnf = 1"))).toMatch(/permission denied/i);
    expect(await errorOf(() => prospecting.query("delete from agency.payments"))).toMatch(/permission denied/i);
    expect(await errorOf(() => prospecting.query("update agency.production_projects set kind = 'static'"))).toMatch(/permission denied/i);
    expect(await errorOf(() => prospecting.query("select agency.enqueue_job('provision', null, null, '{}'::jsonb, 'z', 'z')"))).not.toBeNull();
  });

  it("le tableau de bord (administrateur) ne voit les dossiers qu'avec une identité d'humain déclarée", async () => {
    const { dossier, businessId } = await dossierFor("vitrine");
    await new ResearchRepository(db).saveDossier(dossier, businessId, null, hash("r"));
    const without = await db.as("app_admin", () => db.query("select id from agency.research_dossiers"));
    expect(without.rows).toHaveLength(0);
    const withId = await db.as("app_admin", () => db.query("select id from agency.research_dossiers"), { adminUserId: db.adminId });
    expect(withId.rows).toHaveLength(1);
  });

  it("supprimer un prospect supprime son dossier (aucune donnée orpheline)", async () => {
    const { dossier, businessId } = await dossierFor("vitrine");
    await new ResearchRepository(db).saveDossier(dossier, businessId, null, hash("s"));
    await db.query("delete from agency.businesses where id = $1", [businessId]);
    for (const t of ["research_dossiers", "research_sources", "research_facts", "research_evidence"]) expect(await count(`select count(*) n from agency.${t}`), t).toBe(0);
  });
});
