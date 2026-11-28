import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProspectorAgent, createProvider, runDiscovery } from "@/agents/prospector/prospector";
import { FixtureProvider } from "@/agents/prospector/fixture-provider";
import type { PlaceCandidate, PlacesProvider } from "@/agents/prospector/types";
import { TransientError } from "@/core/errors";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";
import { newTestDb, roleClient, type TestDb } from "./helpers/db";

let db: TestDb;
beforeEach(async () => {
  db = await newTestDb();
});
afterEach(async () => {
  await db.close();
});

/** Le Prospector ne reçoit que les privilèges du rôle app_prospecting. */
const deps = (provider: PlacesProvider = new FixtureProvider(), cap = 40) => ({
  db: roleClient(db, "app_prospecting"),
  provider,
  maxResultsCap: cap,
});
const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);

describe("Prospector : recherche sur données de test", () => {
  it("enregistre les nouvelles entreprises, ignore doublon, exclu et invalide", async () => {
    // fx-015 s'est opposé : son téléphone est sur la liste d'exclusion
    await db.query("insert into agency.suppression_list (kind, value_hash, reason) values ('phone', agency.hash_value('+224600000999'), 'opt_out')");

    const r = await runDiscovery(deps(), { sector: "any", city: "Conakry", limit: 40, trigger: "manual" });

    expect(r.counters).toEqual({ found: 14, created: 11, duplicates: 1, suppressed: 1, invalid: 1, errors: 0 });
    expect(r.businessIds).toHaveLength(11);
    expect(await count("select count(*) n from agency.businesses")).toBe(11);
    // le doublon (fx-002) n'a pas été créé, l'exclu (fx-015) non plus
    expect(await count("select count(*) n from agency.businesses where source_id in ('fx-002', 'fx-015', 'fx-014')")).toBe(0);
  });

  it("normalise téléphone, site web et page Facebook, et classe le secteur", async () => {
    await runDiscovery(deps(), { sector: "any", city: "Conakry", limit: 40, trigger: "manual" });
    const row = async (sourceId: string) =>
      (await db.query<Record<string, unknown>>("select * from agency.businesses where source_id = $1", [sourceId])).rows[0]!;

    expect(await row("fx-001")).toMatchObject({ phone_e164: "+224600000101", website_url: null, sector: "restaurant", status: "detected" });
    // une page Facebook n'est pas un site : prospect « sans site »
    expect(await row("fx-004")).toMatchObject({ website_url: null, website_domain: null, sector: "health" });
    expect(String((await row("fx-004")).facebook_url)).toContain("facebook.com/pharmacie.exemple");
    expect(await row("fx-003")).toMatchObject({ website_domain: "garage-exemple.example", sector: "auto" });
    expect(String((await row("fx-005")).website_url)).toMatch(/^http:\/\//); // site en clair
    expect(await row("fx-013")).toMatchObject({ phone_e164: null }); // numéro inexploitable : rien plutôt qu'une erreur
    expect(Number((await row("fx-001")).sector_confidence)).toBeGreaterThanOrEqual(0.9);
  });

  it("enregistre des faits sourcés et met en file l'audit de chaque prospect, dans la même transaction", async () => {
    const r = await runDiscovery(deps(), { sector: "any", city: "Conakry", limit: 40, trigger: "manual" });
    expect(await count("select count(*) n from agency.jobs where step = 'audit' and status = 'queued'")).toBe(r.counters.created);
    expect(await count("select count(*) n from agency.facts where source_kind <> 'fixture'")).toBe(0);
    expect(await count("select count(*) n from agency.facts where key = 'address'")).toBeGreaterThan(0);
    // chaque prospect a sa tâche d'audit, avec son identifiant en charge utile
    const missing = await db.query(
      `select b.id from agency.businesses b
        where not exists (select 1 from agency.jobs j where j.business_id = b.id and j.step = 'audit' and j.payload->>'businessId' = b.id::text)`,
    );
    expect(missing.rows).toEqual([]);
    // les coordonnées publiques sont enregistrées comme telles
    expect(await count("select count(*) n from agency.contacts where channel = 'phone' and is_public_professional")).toBeGreaterThan(5);
  });

  it("est idempotent : rejouer la recherche ne crée rien de plus", async () => {
    await runDiscovery(deps(), { sector: "any", city: "Conakry", limit: 40, trigger: "manual" });
    const before = {
      businesses: await count("select count(*) n from agency.businesses"),
      jobs: await count("select count(*) n from agency.jobs"),
      facts: await count("select count(*) n from agency.facts"),
    };
    const again = await runDiscovery(deps(), { sector: "any", city: "Conakry", limit: 40, trigger: "manual" });
    expect(again.counters.created).toBe(0);
    expect(again.counters.duplicates).toBe(13); // 12 déjà enregistrés (même identifiant) + le doublon fx-002
    expect(await count("select count(*) n from agency.businesses")).toBe(before.businesses);
    expect(await count("select count(*) n from agency.jobs")).toBe(before.jobs);
    expect(await count("select count(*) n from agency.facts")).toBe(before.facts);
    expect(await count("select count(*) n from agency.campaigns")).toBe(1); // une campagne par secteur et ville
    expect(await count("select count(*) n from agency.runs")).toBe(2);
  });

  it("ne confond pas deux succursales d'une chaîne dans des villes différentes", async () => {
    await runDiscovery(deps(), { sector: "any", city: "Conakry", limit: 40, trigger: "manual" });
    const kindia = await runDiscovery(deps(), { sector: "any", city: "Kindia", limit: 40, trigger: "manual" });
    expect(kindia.counters).toMatchObject({ found: 1, created: 1, duplicates: 0 });
    expect(await count("select count(*) n from agency.businesses where normalized_name = 'cafe exemple express'")).toBe(2);
  });

  it("filtre par secteur", async () => {
    const r = await runDiscovery(deps(), { sector: "restaurant", city: "Conakry", limit: 40, trigger: "manual" });
    expect(r.counters).toMatchObject({ found: 3, created: 2, duplicates: 1 }); // fx-001, fx-002 (doublon), fx-011
  });

  it("respecte le plafond de l'exécution", async () => {
    const r = await runDiscovery(deps(new FixtureProvider(), 5), { sector: "any", city: "Conakry", limit: 200, trigger: "manual" });
    expect(r.counters.found).toBeLessThanOrEqual(5);
  });

  it("garde les autres résultats quand un candidat échoue", async () => {
    const good: PlaceCandidate = { source: "fixture", sourceId: "ok-1", name: "Garage Exemple Bon", types: ["car_repair"], city: "Conakry", countryCode: "GN" };
    const bad: PlaceCandidate = { ...good, sourceId: "bad-1", name: "Garage Exemple Défaillant", countryCode: "GNX" }; // char(2) dépassé
    const provider: PlacesProvider = { name: "fixture", search: async () => [bad, good] };
    const r = await runDiscovery(deps(provider), { sector: "any", city: "Conakry", limit: 10, trigger: "manual" });
    expect(r.counters).toMatchObject({ found: 2, created: 1, errors: 1 });
    expect(await count("select count(*) n from agency.businesses where source_id = 'bad-1'")).toBe(0); // transaction annulée
    expect(await count("select count(*) n from agency.jobs where business_id is not null")).toBe(1);
    expect(await count("select count(*) n from agency.events where type = 'prospector.candidate_error'")).toBe(1);
  });

  it("marque l'exécution en échec et relance l'erreur quand la source est indisponible", async () => {
    const provider: PlacesProvider = { name: "fixture", search: async () => { throw new TransientError("réseau"); } };
    await expect(runDiscovery(deps(provider), { sector: "any", city: "Conakry", limit: 10, trigger: "manual" })).rejects.toBeInstanceOf(TransientError);
    expect((await db.query<{ status: string }>("select status from agency.runs")).rows[0]!.status).toBe("failed");
  });

  it("refuse les paramètres invalides", async () => {
    await expect(runDiscovery(deps(), { sector: "", city: "Conakry", limit: 5, trigger: "manual" })).rejects.toThrow(/obligatoires/);
    await expect(runDiscovery(deps(), { sector: "any", city: "Conakry", countryCode: "GUI", limit: 5, trigger: "manual" })).rejects.toThrow(/pays/);
  });

  it("ne journalise aucune donnée personnelle dans les événements", async () => {
    await runDiscovery(deps(), { sector: "any", city: "Conakry", limit: 40, trigger: "manual" });
    const { rows } = await db.query<{ data: unknown }>("select data from agency.events");
    const blob = JSON.stringify(rows);
    expect(blob).not.toMatch(/\+224/);
    expect(blob).not.toMatch(/Exemple/);
  });
});

describe("Prospector : tâche `discover` traitée par le worker", () => {
  const prospectingClient = () => roleClient(db, "app_prospecting");

  it("réclame la tâche, lance la recherche, la termine, et laisse les audits en file", async () => {
    const c = prospectingClient();
    const { allowedSteps } = startProspectingRunner({});
    await c.query("select agency.enqueue_job('discover', null, null, $1::jsonb, 'disc-1', $2)", [
      JSON.stringify({ sector: "any", city: "Conakry", limit: 40 }),
      "a".repeat(64),
    ]);
    const handlers = { discover: new ProspectorAgent({ db: c, provider: new FixtureProvider(), maxResultsCap: 40 }) };
    const report = await processNextJob({ db: c, handlers, allowedSteps, workerId: "w-test" });
    expect(report).toMatchObject({ step: "discover", outcome: "done" });
    expect((await db.query<{ status: string }>("select status from agency.jobs where step = 'discover'")).rows[0]!.status).toBe("done");
    expect(await count("select count(*) n from agency.jobs where step = 'audit' and status = 'queued'")).toBe(12);
    // plus rien à faire : l'audit n'a pas encore d'agent mais n'est pas non plus dans les étapes de ce test
    expect(await processNextJob({ db: c, handlers, allowedSteps: ["discover"], workerId: "w-test" })).toBeNull();
  });

  it("remet en file une panne de la source, puis abandonne une charge utile invalide", async () => {
    const c = prospectingClient();
    const flaky: PlacesProvider = { name: "fixture", search: async () => { throw new TransientError("quota"); } };
    const handlers = { discover: new ProspectorAgent({ db: c, provider: flaky, maxResultsCap: 40 }) };
    await c.query("select agency.enqueue_job('discover', null, null, $1::jsonb, 'disc-2', $2)", [
      JSON.stringify({ sector: "any", city: "Conakry", limit: 10 }), "b".repeat(64),
    ]);
    const r1 = await processNextJob({ db: c, handlers, allowedSteps: ["discover"], workerId: "w" });
    expect(r1?.outcome).toBe("retry");
    expect((await db.query<{ status: string; error_class: string }>("select status, error_class from agency.jobs where step='discover'")).rows[0])
      .toEqual({ status: "queued", error_class: "transient" });

    await db.query("delete from agency.jobs");
    await c.query("select agency.enqueue_job('discover', null, null, $1::jsonb, 'disc-3', $2)", [JSON.stringify({ city: "Conakry" }), "c".repeat(64)]);
    const r2 = await processNextJob({ db: c, handlers, allowedSteps: ["discover"], workerId: "w" });
    expect(r2).toMatchObject({ outcome: "failed" });
    expect((await db.query<{ status: string }>("select status from agency.jobs where step='discover'")).rows[0]!.status).toBe("failed");
  });

  it("ne réclame que les étapes dont il a un agent : les audits en attente ne sont jamais détruits", async () => {
    const c = prospectingClient();
    const { allowedSteps } = startProspectingRunner({});
    await c.query("select agency.enqueue_job('audit', null, null, '{}'::jsonb, 'wait-audit', $1)", ["d".repeat(64)]);
    await c.query("select agency.enqueue_job('discover', null, null, $1::jsonb, 'wait-disc', $2)", [
      JSON.stringify({ sector: "any", city: "Conakry", limit: 5 }), "e".repeat(64),
    ]);
    const handlers = { discover: new ProspectorAgent({ db: c, provider: new FixtureProvider(), maxResultsCap: 40 }) };
    // toutes les étapes de la zone sont autorisées, mais seul `discover` a un agent
    const r = await processNextJob({ db: c, handlers, allowedSteps, workerId: "w" });
    expect(r?.step).toBe("discover");
    expect(await processNextJob({ db: c, handlers, allowedSteps, workerId: "w" })).toBeNull();
    const audit = await db.query<{ status: string; last_error: string | null }>("select status, last_error from agency.jobs where idempotency_key = 'wait-audit'");
    expect(audit.rows[0]).toEqual({ status: "queued", last_error: null }); // toujours en attente de son agent
  });

  it("n'accorde jamais `provision` au runner de prospection", () => {
    expect(startProspectingRunner({}).allowedSteps).not.toContain("provision");
  });
});

describe("choix de la source de données", () => {
  it("utilise les données fictives par défaut", () => {
    expect(createProvider({ PROSPECTOR_PROVIDER: "fixture", GOOGLE_PLACES_API_KEY: undefined }).name).toBe("fixture");
  });
  it("n'active Google Places que sur choix explicite ET avec une clé", () => {
    expect(() => createProvider({ PROSPECTOR_PROVIDER: "google_places", GOOGLE_PLACES_API_KEY: undefined })).toThrow(/exige/);
    expect(createProvider({ PROSPECTOR_PROVIDER: "google_places", GOOGLE_PLACES_API_KEY: "AIza-clé-de-test-1234" }).name).toBe("google_places");
    // une clé seule, sans choix explicite, ne déclenche aucun appel payant
    expect(createProvider({ PROSPECTOR_PROVIDER: "fixture", GOOGLE_PLACES_API_KEY: "AIza-clé-de-test-1234" }).name).toBe("fixture");
  });
});
