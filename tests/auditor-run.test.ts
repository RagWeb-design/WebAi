import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FixtureProvider } from "@/agents/prospector/fixture-provider";
import { runDiscovery } from "@/agents/prospector/prospector";
import { WebsiteAuditorAgent, nextJobsFor } from "@/agents/website-auditor/auditor";
import { DisabledBrowserAnalyzer } from "@/agents/website-auditor/browser";
import { startFixtureServer, type FixtureServer } from "@/agents/website-auditor/fixtures/sites";
import { DEFAULT_USER_AGENT, SafeFetcher, type FetchResult } from "@/agents/website-auditor/safe-fetch";
import { DnsError } from "@/agents/website-auditor/ssrf";
import { hashInput } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob, type JobReport } from "@/runners/worker";
import { errorOf, insertBusiness, newTestDb, roleClient, type TestDb } from "./helpers/db";

let fx: FixtureServer;
let db: TestDb;

beforeAll(async () => {
  fx = await startFixtureServer();
});
afterAll(async () => fx.close());
beforeEach(async () => {
  db = await newTestDb();
});
afterEach(async () => db.close());

/** Résolveur : les sites fictifs existent, tout autre domaine est introuvable (aucun vrai DNS n'est consulté). */
const resolver = async (host: string): Promise<string[]> => {
  if (host.endsWith(".fixture.test")) return ["127.0.0.1"];
  throw new DnsError("not_found", host);
};

const prospecting = (): SqlClient => roleClient(db, "app_prospecting");
const makeAgent = (over: Partial<ConstructorParameters<typeof WebsiteAuditorAgent>[0]> = {}) =>
  new WebsiteAuditorAgent({
    db: prospecting(), browser: new DisabledBrowserAnalyzer(), freshnessHours: 24,
    createFetcher: () => new SafeFetcher({ userAgent: DEFAULT_USER_AGENT, minDelayMs: 0, timeoutMs: 8000, resolver, policy: fx.policy }),
    ...over,
  });

const { allowedSteps } = startProspectingRunner({});
const drain = async (agent = makeAgent(), db2: SqlClient = prospecting(), max = 60): Promise<JobReport[]> => {
  const out: JobReport[] = [];
  for (let i = 0; i < max; i++) {
    const r = await processNextJob({ db: db2, handlers: { audit: agent }, allowedSteps, workerId: "auditor-test" });
    if (!r) break;
    out.push(r);
  }
  return out;
};

const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);
const enqueueAudit = async (businessId: string, key: string = randomUUID(), payload: Record<string, unknown> = {}) =>
  (await db.query<{ id: string }>("select agency.enqueue_job('audit', $1, null, $2::jsonb, $3, $4) as id", [businessId, JSON.stringify({ businessId, ...payload }), key, hashInput({ key })])).rows[0]!.id;
const site = (host: string, over: Record<string, unknown> = {}) =>
  insertBusiness(db, { website_url: `https://${host}.fixture.test/`, website_domain: `${host}.fixture.test`, phone_e164: "+224600000101", sector: "restaurant", sector_confidence: 0.95, ...over });

describe("Website Auditor : tâches d'audit du Prospector", () => {
  it("traite les 13 tâches d'audit créées par le Prospector, sans aucun échec", async () => {
    const dep = { db: prospecting(), provider: new FixtureProvider(), maxResultsCap: 40 };
    await runDiscovery(dep, { sector: "any", city: "Conakry", limit: 40, trigger: "manual" });
    await runDiscovery(dep, { sector: "any", city: "Kindia", limit: 40, trigger: "manual" });
    expect(await count("select count(*) n from agency.jobs where step = 'audit' and status = 'queued'")).toBe(13);

    const reports = await drain();
    expect(reports).toHaveLength(13);
    expect(reports.filter((r) => r.outcome !== "done")).toEqual([]);
    expect(await count("select count(*) n from agency.jobs where step = 'audit' and status = 'done'")).toBe(13);
    expect(await count("select count(*) n from agency.jobs where status = 'failed'")).toBe(0);
    expect(await count("select count(*) n from agency.audits")).toBe(13);
    // chaque prospect est « analysé »
    expect(await count("select count(*) n from agency.businesses where status = 'analyzed'")).toBe(13);
    expect(await count("select count(*) n from agency.scores where formula_version = 'priority-1.1.0'")).toBe(13);

    const byClass = Object.fromEntries((await db.query<{ classification: string; n: string }>("select classification, count(*) n from agency.audits group by 1")).rows.map((r) => [r.classification, Number(r.n)]));
    // 10 sans site (dont une page Facebook seule), 3 avec un domaine fictif qui n'existe pas (.example)
    expect(byClass).toEqual({ NO_WEBSITE: 10, UNREACHABLE: 3 });
    const broken = await db.query<{ commercial_priority: string; tech: { detection: { errorKind: string } } }>("select commercial_priority, tech from agency.audits where classification = 'UNREACHABLE'");
    for (const r of broken.rows) { expect(r.tech.detection.errorKind).toBe("dns_not_found"); expect(r.commercial_priority).toBe("high"); }
    // les opportunités sont transmises à l'agent suivant, sans doublon
    expect(await count("select count(*) n from agency.jobs where step = 'research'")).toBe(13);
    expect(await count("select count(*) n from agency.jobs where step = 'research' and status = 'queued'")).toBe(13);
  }, 120_000);

  it("ne retraite rien quand tout est fait (idempotence) et ne duplique aucun audit", async () => {
    const id = await site("ancien");
    await enqueueAudit(id, "k1");
    expect(await drain()).toHaveLength(1);
    expect(await drain()).toHaveLength(0); // rien de plus à faire
    // même clé d'idempotence : la mise en file est refusée
    expect((await db.query<{ id: string | null }>("select agency.enqueue_job('audit', $1, null, '{}'::jsonb, 'k1', $2) as id", [id, hashInput({ key: "k1" })])).rows[0]!.id).toBeNull();
    expect(await count("select count(*) n from agency.audits where business_id = $1", [id])).toBe(1);
  });

  it("réutilise un audit récent au lieu de refaire (et de recontacter) le site, sauf demande explicite", async () => {
    const id = await site("ancien");
    await enqueueAudit(id, "a");
    await drain();
    const requestsAfterFirst = fx.requests.length;
    await enqueueAudit(id, "b"); // autre clé : un second audit est demandé pour le même site
    const second = await drain();
    expect(second[0]!.outcome).toBe("done");
    expect(await count("select count(*) n from agency.audits where business_id = $1", [id])).toBe(1); // pas de doublon
    expect(fx.requests.length).toBe(requestsAfterFirst); // le site n'a pas été recontacté
    expect(await count("select count(*) n from agency.events where type = 'auditor.skipped' and data->>'reason' = 'fresh_audit_exists'")).toBe(1);
    await enqueueAudit(id, "c", { force: true });
    await drain();
    expect(await count("select count(*) n from agency.audits where business_id = $1", [id])).toBe(2); // historique conservé
  });

  it("refuse deux audits pour une même tâche (contrainte en base)", async () => {
    const id = await site("ancien");
    const jobId = await enqueueAudit(id, "uniq");
    await drain();
    const err = await errorOf(() => db.query("insert into agency.audits (business_id, job_id, obsolescence_score, rubric_version) values ($1, $2, 10, 'x')", [id, jobId]));
    expect(err).toMatch(/unique|duplicate/i);
  });
});

describe("Website Auditor : résultats enregistrés", () => {
  it("enregistre note, catégories, constats, priorité et historique pour un site ancien", async () => {
    const id = await site("ancien");
    await enqueueAudit(id);
    await drain(makeAgent({ options: { maxPages: 2 } }));
    const a = (await db.query<Record<string, unknown>>("select * from agency.audits where business_id = $1", [id])).rows[0]!;
    expect(["POOR", "NEEDS_IMPROVEMENT"]).toContain(a["classification"]);
    expect(a["rubric_version"]).toBe("audit-rubric-1.1.0");
    expect(a["https"]).toBe(true);
    expect(Number(a["overall_score"])).toBeGreaterThanOrEqual(0);
    expect(Number(a["obsolescence_score"])).toBe(100 - Number(a["overall_score"]));
    const problems = a["problems"] as { id: string; severity: string; evidence: string; recommendation: string; confidence: string }[];
    expect(problems.length).toBeGreaterThan(5);
    expect(problems.every((p) => p.evidence && p.recommendation && p.confidence && p.severity)).toBe(true);
    expect(problems.find((p) => p.id === "mobile.viewport")?.severity).toBe("critical");
    const cats = a["category_scores"] as Record<string, { score: number | null; evaluated: boolean }>;
    expect(Object.keys(cats).sort()).toEqual(["design", "mobile", "performance", "seo", "trust"]);
    // sans navigateur : le mobile n'est pas évalué, et donc pas noté
    expect(cats["mobile"]!.evaluated).toBe(false);
    expect(cats["mobile"]!.score).toBeNull();
    expect(a["mobile_friendly"]).toBeNull();
    const score = (await db.query<{ total: number; components: { auditId: string; priority: string } }>("select total, components from agency.scores where business_id = $1", [id])).rows[0]!;
    expect(score.components.auditId).toBe(a["id"]);
    expect(score.components.priority).toBe(a["commercial_priority"]);
    expect(await count("select count(*) n from agency.events where type = 'auditor.audit_completed' and business_id = $1", [id])).toBe(1);
    expect(await count("select count(*) n from agency.jobs where step = 'research' and business_id = $1", [id])).toBe(1);
  }, 60_000);

  it("ne propose pas de refonte à un site déjà bon : pas de tâche de recherche", async () => {
    const id = await site("moderne");
    await enqueueAudit(id);
    await drain(makeAgent({ options: { maxPages: 4 } }));
    const a = (await db.query<{ classification: string; commercial_priority: string }>("select classification, commercial_priority from agency.audits where business_id = $1", [id])).rows[0]!;
    expect(["EXCELLENT", "GOOD"]).toContain(a.classification);
    expect(a.commercial_priority).toBe("low");
    expect(await count("select count(*) n from agency.jobs where step = 'research' and business_id = $1", [id])).toBe(0);
  }, 60_000);

  it("enregistre une page rendue par JavaScript comme « analyse impossible », sans note et sans blocage", async () => {
    const id = await site("spa");
    await enqueueAudit(id);
    const reports = await drain();
    expect(reports.map((r) => r.outcome)).toEqual(["done"]); // pas de réessai : l'enregistrement a réussi
    const a = (await db.query<{ classification: string; overall_score: number | null; commercial_priority: string }>("select classification, overall_score, commercial_priority from agency.audits where business_id = $1", [id])).rows[0]!;
    expect(a).toEqual({ classification: "UNREACHABLE", overall_score: null, commercial_priority: "low" });
    expect(await count("select count(*) n from agency.jobs where step = 'audit' and status <> 'done'")).toBe(0);
  }, 60_000);

  it("garde la classification et la note cohérentes pour TOUS les sites fictifs (contrainte de la base)", async () => {
    for (const host of ["moderne", "ancien", "lent", "redirection", "robots", "noindex", "erreur404", "erreur500", "spa", "pdf"]) {
      const id = await site(host);
      await enqueueAudit(id, `coh-${host}`);
    }
    const reports = await drain(makeAgent({ options: { maxPages: 2, maxLinkChecks: 3 } }));
    expect(reports.filter((r) => r.outcome !== "done")).toEqual([]);
    expect(await count("select count(*) n from agency.audits")).toBe(10);
  }, 120_000);

  it("transmet une opportunité sans doublon même si deux audits successifs la concernent", () => {
    const [a] = nextJobsFor({ id: "audit-1", businessId: "b1", commercialPriority: "high" });
    const [b] = nextJobsFor({ id: "audit-1", businessId: "b1", commercialPriority: "very_high" });
    expect(hashInput(a!.idempotencyInput)).toBe(hashInput(b!.idempotencyInput));
    expect(nextJobsFor({ id: "x", businessId: "b1", commercialPriority: "low" })).toEqual([]);
  });

  it("contraintes de cohérence de la base", async () => {
    const id = await insertBusiness(db);
    const ins = (cols: string, vals: unknown[]) => errorOf(() => db.query(`insert into agency.audits (business_id, rubric_version, ${cols}) values ($1, 'x', ${vals.map((_, i) => `$${i + 2}`).join(", ")})`, [id, ...vals]));
    expect(await ins("classification, commercial_priority, overall_score, url", ["NO_WEBSITE", "high", null, "https://x.test"])).toMatch(/check/i); // « sans site » mais avec une URL
    expect(await ins("classification, commercial_priority, overall_score", ["NO_WEBSITE", "high", 50])).toMatch(/check/i); // « sans site » mais noté
    expect(await ins("classification, commercial_priority, overall_score", ["GOOD", "low", null])).toMatch(/check/i); // noté « bon » sans note
    expect(await ins("classification, commercial_priority, overall_score", ["GOOD", null, 80])).toMatch(/check/i); // priorité obligatoire
    expect(await ins("classification, commercial_priority", ["BRILLANT", "low"])).toMatch(/check/i);
    expect(await ins("classification, commercial_priority, overall_score", ["GOOD", "low", 101])).toMatch(/check/i);
    expect(await ins("classification, commercial_priority", ["UNREACHABLE", "low"])).toBeNull(); // « non évaluable » : note nulle acceptée
  });
});

describe("Website Auditor : erreurs, reprise et isolation", () => {
  it("une tâche en échec ne bloque pas les autres prospects", async () => {
    const good = await site("ancien");
    // tâche dont le prospect n'existe plus (supprimé entre-temps) : aucune clé étrangère, la charge utile seule le désigne
    const ghost = randomUUID();
    await db.query("select agency.enqueue_job('audit', null, null, $1::jsonb, 'bad', $2)", [JSON.stringify({ businessId: ghost }), hashInput({ ghost })]);
    await enqueueAudit(good, "good");
    const reports = await drain();
    expect(reports.map((r) => r.outcome).sort()).toEqual(["done", "failed"]);
    expect(await count("select count(*) n from agency.audits where business_id = $1", [good])).toBe(1);
    expect((await db.query<{ status: string; error_class: string }>("select status, error_class from agency.jobs where idempotency_key = 'bad'")).rows[0]).toEqual({ status: "failed", error_class: "permanent" });
  });

  it("reprend après une panne survenue AVANT l'enregistrement : un seul audit à la fin", async () => {
    const id = await site("ancien");
    await enqueueAudit(id);
    let boom = true;
    const flaky: SqlClient = {
      ...prospecting(),
      query: (async (sql: string, params?: unknown[]) => {
        if (boom && /insert into agency\.audits/.test(sql)) { boom = false; throw new Error("connexion perdue"); }
        return prospecting().query(sql, params);
      }) as SqlClient["query"],
      transaction: (fn) => prospecting().transaction((tx) => fn({ ...tx, query: (async (sql: string, params?: unknown[]) => {
        if (boom && /insert into agency\.audits/.test(sql)) { boom = false; throw new Error("connexion perdue"); }
        return tx.query(sql, params);
      }) as SqlClient["query"] })),
    };
    const agent = makeAgent({ db: flaky });
    const first = await processNextJob({ db: prospecting(), handlers: { audit: agent }, allowedSteps, workerId: "w" });
    expect(first?.outcome).toBe("retry"); // panne passagère : remise en file
    expect(await count("select count(*) n from agency.audits")).toBe(0);
    await db.query("update agency.jobs set available_at = now()");
    const second = await processNextJob({ db: prospecting(), handlers: { audit: agent }, allowedSteps, workerId: "w" });
    expect(second?.outcome).toBe("done");
    expect(await count("select count(*) n from agency.audits")).toBe(1);
  }, 60_000);

  it("reprend après une panne survenue APRÈS l'enregistrement : rien n'est refait ni dupliqué", async () => {
    const id = await site("ancien");
    await enqueueAudit(id);
    const agent = makeAgent();
    // exécution A : l'audit est enregistré mais le travailleur meurt avant de terminer la tâche (bail laissé « en cours »)
    const claimed = (await db.query<{ id: string; attempts: number; max_attempts: number; idempotency_key: string; input_hash: string; payload: Record<string, unknown>; business_id: string }>(
      "select * from agency.claim_job(array['audit'], 'mort', interval '1 minute')")).rows[0]!;
    await agent.run({ id: claimed.id, runId: null, leadId: claimed.business_id, step: "audit", status: "running", attempts: claimed.attempts, maxAttempts: claimed.max_attempts, idempotencyKey: claimed.idempotency_key, inputHash: claimed.input_hash, payload: claimed.payload }, { now: () => new Date(), log: () => undefined });
    expect(await count("select count(*) n from agency.audits")).toBe(1);
    const requestsBefore = fx.requests.length;
    await db.query("update agency.jobs set lease_until = now() - interval '1 minute' where id = $1", [claimed.id]);
    expect((await db.query<{ n: number }>("select agency.requeue_expired_jobs() as n")).rows[0]!.n).toBe(1);
    // exécution B : l'audit de cette tâche existe déjà
    const again = await drain(agent);
    expect(again.map((r) => r.outcome)).toEqual(["done"]);
    expect(await count("select count(*) n from agency.audits")).toBe(1);
    expect(fx.requests.length).toBe(requestsBefore); // le site n'a pas été recontacté
    expect(await count("select count(*) n from agency.jobs where step = 'research'")).toBe(1);
  }, 60_000);

  it("réessaie une erreur passagère, puis enregistre « inaccessible » à la dernière tentative (jamais comme mauvaise note)", async () => {
    const id = await site("ancien");
    const jobId = await enqueueAudit(id);
    await db.query("update agency.jobs set max_attempts = 2 where id = $1", [jobId]);
    const timeoutFetcher = () => ({
      userAgent: DEFAULT_USER_AGENT,
      checkDestination: async () => ({ ok: true as const }),
      fetch: async (url: string): Promise<FetchResult> => ({ ok: false, kind: "timeout", message: "Délai dépassé.", url, chain: [], detail: "ABORT_TIMEOUT" }),
    });
    const agent = makeAgent({ createFetcher: timeoutFetcher });
    const first = (await drain(agent))[0]!;
    expect(first.outcome).toBe("retry");
    expect(await count("select count(*) n from agency.audits")).toBe(0); // rien d'enregistré : on ne conclut pas sur un incident
    await db.query("update agency.jobs set available_at = now()");
    const last = (await drain(agent))[0]!;
    expect(last.outcome).toBe("done");
    const a = (await db.query<{ classification: string; commercial_priority: string; overall_score: number | null; obsolescence_score: number | null }>("select classification, commercial_priority, overall_score, obsolescence_score from agency.audits")).rows[0]!;
    expect(a).toEqual({ classification: "UNREACHABLE", commercial_priority: "low", overall_score: null, obsolescence_score: null });
    // et comme l'analyse était impossible, aucun contact commercial n'en découle
    expect(await count("select count(*) n from agency.jobs where step = 'research'")).toBe(0);
  }, 60_000);

  it("ne contacte plus le site d'un prospect refusé ou exclu", async () => {
    const id = await site("ancien");
    await db.query("update agency.businesses set status = 'refused' where id = $1", [id]);
    await enqueueAudit(id);
    const before = fx.requests.length;
    const [r] = await drain();
    expect(r!.outcome).toBe("done");
    expect(fx.requests.length).toBe(before);
    expect(await count("select count(*) n from agency.audits")).toBe(0);
    expect(await count("select count(*) n from agency.events where type = 'auditor.skipped' and data->>'reason' = 'prospect_stopped'")).toBe(1);
  });

  it("n'a besoin d'aucun privilège de paiement ou de production : tout passe par le rôle de prospection", async () => {
    const id = await site("ancien");
    await enqueueAudit(id);
    await drain(); // l'exécution complète réussit avec les seuls privilèges d'app_prospecting
    // ...et ce rôle reste incapable de toucher aux paiements ou à la production
    for (const sql of ["select * from agency.production_projects", "insert into agency.payments (deal_id, kind, provider, provider_ref, amount_gnf) values (gen_random_uuid(), 'deposit', 'bank', 'x', 1)"]) {
      expect(await errorOf(() => prospecting().query(sql))).toMatch(/permission denied/);
    }
    // le rôle de production n'écrit pas non plus d'audit
    expect(await errorOf(() => roleClient(db, "app_production").query("insert into agency.audits (business_id, rubric_version, obsolescence_score) values ($1, 'x', 1)", [id]))).toMatch(/permission denied/);
  });
});
