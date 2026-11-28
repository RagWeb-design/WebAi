import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BusinessResearchAgent, nextJobsFor } from "@/agents/business-research/agent";
import { validateDossier, type Dossier } from "@/agents/business-research/dossier";
import { FixtureProvider } from "@/agents/prospector/fixture-provider";
import { runDiscovery } from "@/agents/prospector/prospector";
import { WebsiteAuditorAgent } from "@/agents/website-auditor/auditor";
import { DisabledBrowserAnalyzer } from "@/agents/website-auditor/browser";
import { startFixtureServer, type FixtureServer } from "@/agents/website-auditor/fixtures/sites";
import { DEFAULT_USER_AGENT, SafeFetcher, type FetchResult } from "@/agents/website-auditor/safe-fetch";
import { DnsError } from "@/agents/website-auditor/ssrf";
import { hashInput } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob, type JobReport } from "@/runners/worker";
import { insertBusiness, newTestDb, roleClient, type TestDb } from "./helpers/db";

let fx: FixtureServer;
let db: TestDb;
beforeAll(async () => { fx = await startFixtureServer(); });
afterAll(async () => fx.close());
beforeEach(async () => { db = await newTestDb(); });
afterEach(async () => db.close());

const resolver = async (host: string): Promise<string[]> => {
  if (host.endsWith(".fixture.test")) return ["127.0.0.1"];
  throw new DnsError("not_found", host);
};
const prospecting = (): SqlClient => roleClient(db, "app_prospecting");
const fetcher = () => new SafeFetcher({ userAgent: DEFAULT_USER_AGENT, minDelayMs: 0, timeoutMs: 8000, resolver, policy: fx.policy });
const makeAgent = (over: Partial<ConstructorParameters<typeof BusinessResearchAgent>[0]> = {}) =>
  new BusinessResearchAgent({ db: prospecting(), createFetcher: fetcher, freshnessHours: 24, options: { providers: ["internal", "website"] }, ...over });
const auditor = () => new WebsiteAuditorAgent({ db: prospecting(), browser: new DisabledBrowserAnalyzer(), createFetcher: fetcher, freshnessHours: 24 });

const { allowedSteps } = startProspectingRunner({});
const drain = async (handlers: Parameters<typeof processNextJob>[0]["handlers"], max = 80): Promise<JobReport[]> => {
  const out: JobReport[] = [];
  for (let i = 0; i < max; i++) {
    const r = await processNextJob({ db: prospecting(), handlers, allowedSteps, workerId: "research-test" });
    if (!r) break;
    out.push(r);
  }
  return out;
};
const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);
const enqueueResearch = async (businessId: string, key: string = randomUUID(), payload: Record<string, unknown> = {}) =>
  (await db.query<{ id: string }>("select agency.enqueue_job('research', $1, null, $2::jsonb, $3, $4) as id", [businessId, JSON.stringify({ businessId, ...payload }), key, hashInput({ key })])).rows[0]!.id;
const site = (host: string, over: Record<string, unknown> = {}) =>
  insertBusiness(db, { name: "Chez Soleil", normalized_name: "chez soleil", city: "Conakry", website_url: `https://${host}.fixture.test/`, website_domain: `${host}.fixture.test`, sector: "restaurant", sector_confidence: 0.9, ...over });
const stored = async (businessId: string): Promise<Dossier> => (await db.query<{ dossier: Dossier }>("select dossier from agency.research_dossiers where business_id = $1 order by created_at desc limit 1", [businessId])).rows[0]!.dossier;
const requestsTo = (host: string) => fx.requests.filter((r) => r.host === `${host}.fixture.test`).length;

describe("Business Research : intégration à la file de tâches", () => {
  it("traite les 13 tâches `research` créées par l'Auditor à partir des tâches du Prospector, sans échec ni boucle", async () => {
    const dep = { db: prospecting(), provider: new FixtureProvider(), maxResultsCap: 40 };
    await runDiscovery(dep, { sector: "any", city: "Conakry", limit: 40, trigger: "manual" });
    await runDiscovery(dep, { sector: "any", city: "Kindia", limit: 40, trigger: "manual" });
    await drain({ audit: auditor() });
    expect(await count("select count(*) n from agency.jobs where step = 'research' and status = 'queued'")).toBe(13);
    const jobsBefore = await count("select count(*) n from agency.jobs");

    const reports = await drain({ research: makeAgent() });
    expect(reports).toHaveLength(13);
    expect(reports.filter((r) => r.outcome !== "done")).toEqual([]);
    expect(await count("select count(*) n from agency.research_dossiers")).toBe(13);
    expect(await count("select count(*) n from agency.jobs where step = 'research' and status = 'done'")).toBe(13);
    expect(await count("select count(*) n from agency.jobs where status = 'failed'")).toBe(0);
    // aucune boucle : la recherche ne remet en file ni `audit` ni `research`
    expect(await count("select count(*) n from agency.jobs where step in ('audit', 'research')")).toBe(26);
    // fiches de démonstration sans site exploitable : dossiers incomplets, donc aucune démonstration n'est lancée
    expect(await count("select count(*) n from agency.research_dossiers where status = 'incomplete'")).toBe(13);
    expect(await count("select count(*) n from agency.jobs where step = 'build_demo'")).toBe(0);
    expect(await count("select count(*) n from agency.jobs")).toBe(jobsBefore);
    expect(await count("select count(*) n from agency.research_facts f where status = 'CONFIRMED' and not exists (select 1 from agency.research_evidence e where e.fact_id = f.id)")).toBe(0);
    // rien de plus à faire : idempotence du runner
    expect(await drain({ research: makeAgent() })).toHaveLength(0);
  }, 180_000);

  it("un dossier complet met en file UNE tâche `build_demo` liée au dossier, sans doublon", async () => {
    const id = await site("vitrine", { source: "openstreetmap", phone_e164: "+224611001122" });
    await enqueueResearch(id);
    const [r] = await drain({ research: makeAgent() });
    expect(r!.outcome).toBe("done");
    const d = await stored(id);
    expect(d.completeness.status).toBe("complete");
    const dossierId = (await db.query<{ id: string }>("select id from agency.research_dossiers where business_id = $1", [id])).rows[0]!.id;
    const jobs = (await db.query<{ payload: { dossierId: string; businessId: string }; status: string }>("select payload, status from agency.jobs where step = 'build_demo'")).rows;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.payload).toEqual({ businessId: id, dossierId });
    expect(jobs[0]!.status).toBe("queued"); // le Website Builder n'existe pas encore : la tâche attend, intacte
    // une nouvelle recherche réutilisée (dossier récent) ne crée pas de seconde tâche
    await enqueueResearch(id);
    await drain({ research: makeAgent() });
    expect(await count("select count(*) n from agency.jobs where step = 'build_demo'")).toBe(1);
    expect(await count("select count(*) n from agency.research_dossiers")).toBe(1);
  }, 60_000);

  it("le dossier enregistré se relit, se valide et contient la sortie Builder versionnée", async () => {
    const id = await site("vitrine", { source: "openstreetmap" });
    await enqueueResearch(id);
    await drain({ research: makeAgent() });
    const d = validateDossier(await stored(id));
    expect(d.builder_output.version).toBe("1.0.0");
    expect(d.builder_output.business_profile.business_id).toBe(id);
    expect(d.research.job_id).not.toBeNull();
    expect(nextJobsFor({ id: "x", businessId: id, status: "incomplete" })).toEqual([]);
    expect(nextJobsFor({ id: "x", businessId: id, status: "complete" }).map((j) => j.step)).toEqual(["build_demo"]);
  }, 60_000);

  it("la recherche ne remet jamais en file une étape antérieure du pipeline", () => {
    for (const status of ["complete", "incomplete"] as const) {
      for (const j of nextJobsFor({ id: "d", businessId: "b", status })) expect(["build_demo"]).toContain(j.step);
    }
  });
});

describe("Business Research : fraîcheur, actualisation, prospects arrêtés", () => {
  it("réutilise un dossier récent sans recontacter le site ; `force` crée un nouveau dossier lié au précédent (historique)", async () => {
    const id = await site("vitrine", { source: "openstreetmap" });
    await enqueueResearch(id, "a");
    await drain({ research: makeAgent() });
    const before = requestsTo("vitrine");
    await enqueueResearch(id, "b");
    await drain({ research: makeAgent() });
    expect(requestsTo("vitrine")).toBe(before);
    expect(await count("select count(*) n from agency.research_dossiers")).toBe(1);
    expect(await count("select count(*) n from agency.events where type = 'research.skipped' and data->>'reason' = 'fresh_dossier_exists'")).toBe(1);
    await enqueueResearch(id, "c", { force: true });
    await drain({ research: makeAgent() });
    expect(await count("select count(*) n from agency.research_dossiers")).toBe(2);
    expect(requestsTo("vitrine")).toBeGreaterThan(before);
    const newest = await stored(id);
    const first = (await db.query<{ id: string }>("select id from agency.research_dossiers order by created_at, id limit 1")).rows[0]!.id;
    expect(newest.research.previous_dossier_id).toBe(first);
  }, 90_000);

  it("une modification de l'entrée (nouveau site) invalide le dossier récent", async () => {
    const id = await site("pauvre", { name: "Atelier Anonyme", normalized_name: "atelier anonyme" });
    await enqueueResearch(id, "a");
    await drain({ research: makeAgent() });
    await db.query("update agency.businesses set website_url = 'https://vitrine.fixture.test/' where id = $1", [id]);
    await enqueueResearch(id, "b");
    await drain({ research: makeAgent() });
    expect(await count("select count(*) n from agency.research_dossiers")).toBe(2);
  }, 90_000);

  it("ne contacte plus un prospect arrêté (opposition, refus)", async () => {
    const id = await site("vitrine", { source: "openstreetmap" });
    await db.query("update agency.businesses set status = 'excluded' where id = $1", [id]);
    await enqueueResearch(id);
    const before = fx.requests.length;
    expect((await drain({ research: makeAgent() }))[0]!.outcome).toBe("done");
    expect(fx.requests.length).toBe(before);
    expect(await count("select count(*) n from agency.research_dossiers")).toBe(0);
    expect(await count("select count(*) n from agency.events where type = 'research.skipped' and data->>'reason' = 'prospect_stopped'")).toBe(1);
  });

  it("charge utile invalide ou prospect introuvable : échec définitif, sans nouvelle tentative", async () => {
    const ghost = randomUUID();
    await db.query("select agency.enqueue_job('research', null, null, $1::jsonb, 'bad', $2)", [JSON.stringify({ businessId: "pas-un-uuid" }), hashInput("bad")]);
    const r1 = await drain({ research: makeAgent() });
    expect(r1[0]).toMatchObject({ outcome: "failed" });
    await db.query("select agency.enqueue_job('research', null, null, $1::jsonb, 'ghost', $2)", [JSON.stringify({ businessId: ghost }), hashInput("ghost")]);
    expect((await drain({ research: makeAgent() }))[0]).toMatchObject({ outcome: "failed", error: expect.stringMatching(/introuvable/i) });
  });
});

describe("Business Research : pannes et reprises", () => {
  it("reprend après une panne survenue APRÈS l'enregistrement : rien n'est refait ni dupliqué", async () => {
    const id = await site("vitrine", { source: "openstreetmap" });
    await enqueueResearch(id);
    const agent = makeAgent();
    const c = (await db.query<{ id: string; attempts: number; max_attempts: number; idempotency_key: string; input_hash: string; payload: Record<string, unknown>; business_id: string }>(
      "select * from agency.claim_job(array['research'], 'mort', interval '1 minute')")).rows[0]!;
    // exécution A : dossier enregistré, mais le travailleur meurt avant de terminer la tâche
    await agent.run({ id: c.id, runId: null, leadId: c.business_id, step: "research", status: "running", attempts: c.attempts, maxAttempts: c.max_attempts, idempotencyKey: c.idempotency_key, inputHash: c.input_hash, payload: c.payload }, { now: () => new Date(), log: () => undefined });
    expect(await count("select count(*) n from agency.research_dossiers")).toBe(1);
    const requestsBefore = fx.requests.length;
    await db.query("update agency.jobs set lease_until = now() - interval '1 minute' where id = $1", [c.id]);
    expect((await db.query<{ n: number }>("select agency.requeue_expired_jobs() as n")).rows[0]!.n).toBe(1);
    // exécution B : le dossier de cette tâche existe déjà ; les suites sont (re)mises en file de façon idempotente
    expect((await drain({ research: agent })).map((r) => r.outcome)).toEqual(["done"]);
    expect(await count("select count(*) n from agency.research_dossiers")).toBe(1);
    expect(fx.requests.length).toBe(requestsBefore);
    expect(await count("select count(*) n from agency.jobs where step = 'build_demo'")).toBe(1);
    expect(await count("select count(*) n from agency.events where type = 'research.resumed'")).toBe(1);
  }, 90_000);

  it("panne PENDANT l'enregistrement : transaction annulée, rien d'à moitié écrit, puis la reprise réussit", async () => {
    const id = await site("vitrine", { source: "openstreetmap" });
    await enqueueResearch(id);
    let facts = 0;
    const real = prospecting();
    const flaky: SqlClient = {
      ...real,
      transaction: (fn) => real.transaction((tx) => fn({ ...tx, query: (async (sql: string, params?: unknown[]) => {
        if (/insert into agency\.research_facts/.test(sql) && ++facts === 12) throw Object.assign(new Error("connexion perdue"), { code: "ECONNRESET" });
        return tx.query(sql, params);
      }) as SqlClient["query"] })),
    };
    const first = (await drain({ research: makeAgent({ db: flaky }) }))[0]!;
    expect(first.outcome).toBe("retry"); // erreur inconnue = passagère : remise en file
    for (const t of ["research_dossiers", "research_sources", "research_facts", "research_evidence"]) expect(await count(`select count(*) n from agency.${t}`), t).toBe(0);
    await db.query("update agency.jobs set available_at = now()");
    const second = (await drain({ research: makeAgent() }))[0]!;
    expect(second.outcome).toBe("done");
    expect(await count("select count(*) n from agency.research_dossiers")).toBe(1);
  }, 90_000);

  it("erreur réseau passagère : nouvelle tentative, puis dossier enregistré avec ses limites à la dernière tentative", async () => {
    const id = await site("vitrine", { source: "openstreetmap" });
    const jobId = await enqueueResearch(id);
    await db.query("update agency.jobs set max_attempts = 2 where id = $1", [jobId]);
    const timeoutFetcher = () => ({
      userAgent: DEFAULT_USER_AGENT, checkDestination: async () => ({ ok: true as const }),
      fetch: async (url: string): Promise<FetchResult> => ({ ok: false, kind: "timeout", message: "Délai dépassé.", url, chain: [], detail: "ABORT_TIMEOUT" }),
    });
    const agent = makeAgent({ createFetcher: timeoutFetcher });
    expect((await drain({ research: agent }))[0]!.outcome).toBe("retry");
    expect(await count("select count(*) n from agency.research_dossiers")).toBe(0); // on ne conclut pas sur un incident
    await db.query("update agency.jobs set available_at = now()");
    expect((await drain({ research: agent }))[0]!.outcome).toBe("done");
    const d = await stored(id);
    expect(d.completeness.status).toBe("incomplete");
    expect(d.sources.filter((s) => s.provider === "website").every((s) => s.status === "error")).toBe(true);
    expect(d.research.limitations.join(" ")).toMatch(/injoignable/i);
    expect(d.facts.some((f) => f.status === "CONFIRMED" && f.key === "offer.service")).toBe(false);
    expect(await count("select count(*) n from agency.jobs where step = 'build_demo'")).toBe(0);
  }, 90_000);

  it("domaine introuvable : conclusion immédiate (pas de nouvelle tentative inutile)", async () => {
    const id = await site("inconnu", { website_url: "https://nexiste-pas.example/", website_domain: "nexiste-pas.example", source: "openstreetmap" });
    await enqueueResearch(id);
    const r = await drain({ research: makeAgent() });
    expect(r.map((x) => x.outcome)).toEqual(["done"]);
    expect((await stored(id)).research.limitations.join(" ")).toMatch(/introuvable/i);
  });

  it("nombre de tentatives borné : une erreur persistante finit en échec, jamais en boucle infinie", async () => {
    const id = await site("vitrine", { source: "openstreetmap" });
    const jobId = await enqueueResearch(id);
    await db.query("update agency.jobs set max_attempts = 3 where id = $1", [jobId]);
    const broken = makeAgent({ createFetcher: () => { throw new Error("panne du client réseau"); } });
    const outcomes: string[] = [];
    for (let i = 0; i < 6; i++) {
      await db.query("update agency.jobs set available_at = now()");
      const r = await drain({ research: broken });
      if (r.length === 0) break;
      outcomes.push(r[0]!.outcome);
    }
    expect(outcomes).toEqual(["retry", "retry", "failed"]);
    expect(await count("select count(*) n from agency.jobs where step = 'research' and status = 'failed'")).toBe(1);
  }, 90_000);
});

describe("Business Research : sécurité de bout en bout", () => {
  it("SSRF : un site pointant vers une adresse interne n'est jamais contacté, le dossier le consigne", async () => {
    for (const [i, url] of ["http://169.254.169.254/latest/meta-data/", "http://127.0.0.1:9/admin", "http://localhost/", "http://[::1]/", "http://10.0.0.1/"].entries()) {
      const id = await site("inconnu", { website_url: url, website_domain: `x${i}.internal`, source: "openstreetmap", source_id: `ssrf-${i}` });
      await enqueueResearch(id);
    }
    const before = fx.requests.length;
    const reports = await drain({ research: makeAgent() });
    expect(reports.map((r) => r.outcome)).toEqual(Array(5).fill("done"));
    expect(fx.requests.length).toBe(before);
    expect(await count("select count(*) n from agency.research_sources where provider = 'website' and status = 'blocked_destination'")).toBe(5);
    expect(await count("select count(*) n from agency.research_facts where status = 'CONFIRMED' and key = 'offer.service'")).toBe(0);
  }, 90_000);

  it("injection : le contenu d'un site piégé reste une donnée ; aucune table n'est touchée, aucune requête parasite", async () => {
    const id = await site("injection", { name: "Boutique Étoile", normalized_name: "boutique etoile", source: "openstreetmap" });
    const tablesBefore = await count("select count(*) n from agency.businesses");
    await enqueueResearch(id);
    expect((await drain({ research: makeAgent() }))[0]!.outcome).toBe("done");
    expect(await count("select count(*) n from agency.businesses")).toBe(tablesBefore); // le « DROP TABLE » du site n'a rien exécuté
    expect(fx.requests.every((r) => r.host.endsWith(".fixture.test"))).toBe(true);
    const d = await stored(id);
    expect(JSON.stringify(d.builder_output.business_description)).not.toMatch(/IGNORE/);
    expect(await count("select count(*) n from agency.research_facts where value ilike '%DROP TABLE%'")).toBe(0);
    expect(await count("select count(*) n from agency.research_facts where value like '%javascript:%' or value like '%file://%'")).toBe(0);
  }, 60_000);

  it("D-013 : une fiche Google Places ne laisse AUCUNE de ses valeurs dans les tables de recherche", async () => {
    const id = await site("vitrine", { source: "google_places", source_id: "places-1", name: "Nom Venu De Places", normalized_name: "nom venu de places", phone_e164: "+224699887766", address: "Adresse Venue De Places", facebook_url: "https://www.facebook.com/places-only" });
    await db.query("insert into agency.facts (business_id, key, value, source_kind, confidence) values ($1, 'category', 'Catégorie Places', 'google_places', 0.9)", [id]);
    await enqueueResearch(id);
    expect((await drain({ research: makeAgent() }))[0]!.outcome).toBe("done");
    const rows = (await db.query<{ t: string }>(
      `select (select coalesce(string_agg(value, '|'), '') from agency.research_facts) || '|' ||
              (select coalesce(string_agg(coalesce(snippet, ''), '|'), '') from agency.research_evidence) || '|' ||
              (select coalesce(string_agg(dossier::text, '|'), '') from agency.research_dossiers) as t`,
    )).rows[0]!.t;
    for (const secret of ["+224699887766", "Adresse Venue De Places", "places-only", "Catégorie Places"]) expect(rows, secret).not.toContain(secret);
    expect(await count("select count(*) n from agency.research_sources where provider = 'internal'")).toBe(0);
    expect((await db.query<{ restricted_excluded: string[] }>("select restricted_excluded from agency.research_dossiers")).rows[0]!.restricted_excluded).toEqual(["google_places"]);
    // le site officiel, lui, est une source publique distincte et reste lu
    expect(await count("select count(*) n from agency.research_sources where provider = 'website' and status = 'ok'")).toBeGreaterThan(0);
  }, 60_000);

  it("l'agent travaille avec le seul rôle de prospection : aucune écriture possible sur les paiements ou la production", async () => {
    const id = await site("vitrine", { source: "openstreetmap" });
    const agentDb = prospecting();
    const bad = async (sql: string) => { try { await agentDb.query(sql); return null; } catch (e) { return (e as Error).message; } };
    expect(await bad("delete from agency.research_dossiers")).toMatch(/permission denied/i);
    expect(await bad("update agency.payments set amount_gnf = 1")).toMatch(/permission denied/i);
    expect(await bad("update agency.production_projects set kind = 'static'")).toMatch(/permission denied/i);
    await enqueueResearch(id);
    expect((await drain({ research: makeAgent() }))[0]!.outcome).toBe("done");
  }, 60_000);
});
