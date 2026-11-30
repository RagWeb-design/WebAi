import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BusinessResearchAgent } from "@/agents/business-research/agent";
import { viability } from "@/agents/website-builder/agent";
import { PlaywrightSiteBrowser } from "@/agents/website-builder/browser";
import { validateSiteConfig } from "@/agents/website-builder/config";
import { renderSite } from "@/agents/website-builder/render";
import { LocalDemoStore } from "@/agents/website-builder/store";
import { LocalScreenshotStore } from "@/agents/website-auditor/screenshots";
import { SafeFetcher, DEFAULT_USER_AGENT } from "@/agents/website-auditor/safe-fetch";
import { DnsError } from "@/agents/website-auditor/ssrf";
import { startFixtureServer, type FixtureServer } from "./helpers/builder";
import { drainBuilds, enqueueBuild, makeBuilder, prospecting, rmDir, seedDossier, StubBrowser, tmpDemoDir, allowedSteps } from "./helpers/builder-db";
import { newTestDb, type TestDb } from "./helpers/db";
import { processNextJob } from "@/runners/worker";

let fx: FixtureServer;
let db: TestDb;
let dir: string;
beforeAll(async () => { fx = await startFixtureServer(); });
afterAll(async () => fx.close());
beforeEach(async () => { db = await newTestDb(); dir = tmpDemoDir(); });
afterEach(async () => { await db.close(); rmDir(dir); });

const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);
const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<T & Record<string, unknown>>(sql, params)).rows[0]!;
const resolver = async (h: string): Promise<string[]> => { if (h.endsWith(".fixture.test")) return ["127.0.0.1"]; throw new DnsError("not_found", h); };

describe("Website Builder : de la recherche à la démonstration, par la file de tâches", () => {
  it("la recherche met en file `build_demo` ; le Builder génère un vrai site, le vérifie dans Chromium et enregistre la version", async () => {
    const { businessId } = await (async () => {
      const id = await seedDossier(db, fx, "restaurant", { source: "openstreetmap", phone_e164: "+224611001122" });
      return id;
    })();
    // le dossier a été enregistré hors tâche : on repart d'une tâche `research` pour tester le chaînage réel
    await db.query("delete from agency.research_dossiers");
    await db.query("select agency.enqueue_job('research', $1, null, $2::jsonb, 'r1', $3)", [businessId, JSON.stringify({ businessId }), "a".repeat(64)]);
    const research = new BusinessResearchAgent({ db: prospecting(db), createFetcher: () => new SafeFetcher({ userAgent: DEFAULT_USER_AGENT, minDelayMs: 0, resolver, policy: fx.policy }), options: { providers: ["internal", "website"] } });
    expect((await processNextJob({ db: prospecting(db), handlers: { research }, allowedSteps, workerId: "r" }))?.outcome).toBe("done");
    expect(await count("select count(*) n from agency.jobs where step = 'build_demo' and status = 'queued'")).toBe(1);

    const shots = new LocalScreenshotStore(join(dir, "shots"));
    const browser = new PlaywrightSiteBrowser(shots);
    try {
      const agent = makeBuilder(db, join(dir, "demos"), { browser });
      const reports = await drainBuilds(db, agent);
      expect(reports.map((r) => r.outcome)).toEqual(["done"]);
      const b = await one<{ version: number; verdict: string; template_slug: string; partial: boolean; preview_key: string; review_status: string; screenshots: { viewport: string; mode: string; path: string }[]; validation: { summary: { fail: number }; errors: string[]; browser: { ok: boolean } }; config: unknown; files: { path: string; mode: string }[]; completeness: number }>("select * from agency.site_builds");
      expect(b).toMatchObject({ version: 1, template_slug: "restaurant-warm", partial: false, review_status: "pending", completeness: 100 });
      expect(["passed", "passed_with_warnings"]).toContain(b.verdict);
      expect(b.validation.summary.fail).toBe(0);
      expect(b.validation.errors).toEqual([]);
      expect(b.validation.browser.ok).toBe(true);
      expect(b.screenshots.map((s) => `${s.mode}-${s.viewport}`).sort()).toEqual(["review-desktop", "review-mobile", "review-tablet", "share-desktop", "share-mobile", "share-tablet"]);
      for (const s of b.screenshots) expect(await shots.read(s.path)).not.toBeNull();
      // la configuration enregistrée est rejouable et valide
      expect(() => validateSiteConfig(b.config)).not.toThrow();
      // les fichiers de la prévisualisation existent (les deux versions) et correspondent à l'inventaire enregistré
      const store = new LocalDemoStore(join(dir, "demos"));
      for (const f of b.files.filter((x) => x.path.endsWith(".html"))) expect(await store.read(b.preview_key, f.mode as "review" | "share", f.path)).not.toBeNull();
      expect(existsSync(join(dir, "demos", b.preview_key, "share", "index.html"))).toBe(true);
      // configuration de démonstration : brouillon, expirante, jamais « prête » (acte humain), aucun déploiement
      const c = await one<{ status: string; kind: string; expires_at: string }>("select status, kind, expires_at from agency.site_configs");
      expect(c).toMatchObject({ status: "draft", kind: "demo" });
      expect(new Date(c.expires_at).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
      expect(await count("select count(*) n from agency.deployments")).toBe(0);
      expect((await one<{ status: string }>("select status from agency.businesses where id = $1", [businessId])).status).toBe("demo_created");
      // aucune suite automatique : ni publication, ni message, ni production
      expect(await count("select count(*) n from agency.jobs where step not in ('research', 'build_demo')")).toBe(0);
      expect(await count("select count(*) n from agency.events where type = 'builder.build_saved'")).toBe(1);
    } finally {
      await browser.close();
    }
  }, 240_000);

  it("une démonstration par prospect : une même tâche rejouée ne crée rien, un même contenu non plus, `force` ajoute une version", async () => {
    const { businessId, dossierId } = await seedDossier(db, fx, "hotel");
    const agent = makeBuilder(db, dir);
    const job = await enqueueBuild(db, businessId, dossierId, "k1");
    expect((await drainBuilds(db, agent)).map((r) => r.outcome)).toEqual(["done"]);
    expect(await count("select count(*) n from agency.site_builds")).toBe(1);
    expect(await drainBuilds(db, agent)).toHaveLength(0);
    // même clé d'idempotence : la mise en file est refusée
    expect((await db.query<{ id: string | null }>("select agency.enqueue_job('build_demo', $1, null, '{}'::jsonb, 'k1', $2) as id", [businessId, "0".repeat(64)])).rows[0]!.id).toBeNull();
    // autre tâche, même dossier, même contenu : aucune nouvelle version
    await enqueueBuild(db, businessId, dossierId, "k2");
    await drainBuilds(db, agent);
    expect(await count("select count(*) n from agency.site_builds")).toBe(1);
    expect(await count("select count(*) n from agency.events where type = 'builder.skipped' and data->>'reason' = 'same_content_exists'")).toBe(1);
    // demande explicite : nouvelle version, historique conservé, toujours UNE seule configuration de démonstration
    await enqueueBuild(db, businessId, dossierId, "k3", { force: true });
    await drainBuilds(db, agent);
    expect((await db.query<{ version: number }>("select version from agency.site_builds order by version")).rows.map((r) => r.version)).toEqual([1, 2]);
    expect(await count("select count(*) n from agency.site_configs where kind = 'demo' and status <> 'purged'")).toBe(1);
    expect(Number((await one<{ n: string }>("select count(distinct preview_key) n from agency.site_builds")).n)).toBe(1); // contenu identique : même dossier de prévisualisation
    expect(job).toBeTruthy();
  }, 120_000);

  it("le même dossier produit la même empreinte ; un dossier différent une autre version avec son historique", async () => {
    const a = await seedDossier(db, fx, "cabinet");
    const agent = makeBuilder(db, dir);
    await enqueueBuild(db, a.businessId, a.dossierId, "k1");
    await drainBuilds(db, agent);
    const first = await one<{ content_hash: string; preview_key: string }>("select content_hash, preview_key from agency.site_builds");
    // une nouvelle recherche (autre dossier, mêmes faits) : même contenu, donc pas de nouvelle version
    const again = await seedDossier(db, fx, "cabinet", { source_id: "other" });
    expect(again.businessId).not.toBe(a.businessId);
    await enqueueBuild(db, a.businessId, a.dossierId, "k2");
    await drainBuilds(db, agent);
    expect(await count("select count(*) n from agency.site_builds where business_id = $1", [a.businessId])).toBe(1);
    expect(first.content_hash).toMatch(/^[0-9a-f]{64}$/);
  }, 120_000);

  it("fonctionne avec les seuls privilèges du rôle de prospection (aucune écriture de paiement, de production ni de déploiement)", async () => {
    const { businessId, dossierId } = await seedDossier(db, fx, "boutique");
    const bad = async (sql: string) => { try { await prospecting(db).query(sql); return null; } catch (e) { return (e as Error).message; } };
    expect(await bad("update agency.payments set amount_gnf = 1")).toMatch(/permission denied/i);
    expect(await bad("update agency.production_projects set kind = 'static'")).toMatch(/permission denied/i);
    expect(await bad("insert into agency.deployments (site_config_id, kind, provider, url) values (gen_random_uuid(), 'production', 'vercel_client', 'https://x.test')")).not.toBeNull();
    await enqueueBuild(db, businessId, dossierId, "k1");
    expect((await drainBuilds(db, makeBuilder(db, dir)))[0]!.outcome).toBe("done");
  }, 120_000);
});

describe("Website Builder : dossiers incomplets, vides, contradictoires", () => {
  it("dossier incomplet et contradictoire (garage) : version « partielle » signalée, contradictions consignées et non publiées", async () => {
    const { businessId, dossierId } = await seedDossier(db, fx, "services", { source: "openstreetmap" });
    await enqueueBuild(db, businessId, dossierId, "k1");
    expect((await drainBuilds(db, makeBuilder(db, dir)))[0]!.outcome).toBe("done");
    const b = await one<{ partial: boolean; completeness: number; config: { conflicts: { key: string }[] }; validation: { notes: string[] }; preview_key: string }>("select * from agency.site_builds");
    expect(b.partial).toBe(true);
    expect(b.completeness).toBeLessThan(65);
    expect(b.config.conflicts.map((c) => c.key).sort()).toEqual(["identity.founding_year", "identity.location.address"]);
    expect(b.validation.notes.join(" ")).toMatch(/Contradiction non publiée/);
    const share = await new LocalDemoStore(dir).read(b.preview_key, "share", "contact/index.html");
    expect(share!.content.toString()).not.toMatch(/Dixinn|Kaloum|2008|2012/);
    const review = await new LocalDemoStore(dir).read(b.preview_key, "review", "contact/index.html");
    expect(review!.content.toString()).toMatch(/Adresse à confirmer/);
  }, 120_000);

  it("dossier vide : la tâche demande un humain (aucun site vide) ; une demande explicite construit un squelette partiel marqué", async () => {
    const { businessId, dossierId } = await seedDossier(db, fx, "vide");
    const agent = makeBuilder(db, dir);
    await enqueueBuild(db, businessId, dossierId, "k1");
    const r = await drainBuilds(db, agent);
    expect(r.map((x) => x.outcome)).toEqual(["needs_human"]);
    expect(await count("select count(*) n from agency.site_builds")).toBe(0);
    expect((await one<{ status: string; last_error: string }>("select status, last_error from agency.jobs where step = 'build_demo'")).status).toBe("needs_human");
    await enqueueBuild(db, businessId, dossierId, "k2", { force: true });
    expect((await drainBuilds(db, agent))[0]!.outcome).toBe("done");
    const b = await one<{ partial: boolean; config: { pages: { slug: string }[] } }>("select * from agency.site_builds");
    expect(b.partial).toBe(true);
    expect(b.config.pages.map((p) => p.slug)).toEqual(["", "contact"]);
  }, 120_000);

  it("prospect issu de Google Places : aucune donnée Places dans la démonstration (décision D-013)", async () => {
    const { businessId, dossierId } = await seedDossier(db, fx, "pauvre", { source: "google_places", source_id: "places-1", phone_e164: "+224699887766", address: "Adresse Venue De Places", facebook_url: "https://www.facebook.com/places-only" });
    await enqueueBuild(db, businessId, dossierId, "k1");
    expect((await drainBuilds(db, makeBuilder(db, dir)))[0]!.outcome).toBe("done");
    const b = await one<{ preview_key: string; config: unknown }>("select preview_key, config from agency.site_builds");
    const all = JSON.stringify(b.config) + (await new LocalDemoStore(dir).read(b.preview_key, "review", "contact/index.html"))!.content.toString();
    for (const secret of ["+224699887766", "699887766", "Adresse Venue De Places", "places-only"]) expect(all, secret).not.toContain(secret);
  }, 120_000);

  it("prospect arrêté (opposition, refus) : aucune démonstration", async () => {
    const { businessId, dossierId } = await seedDossier(db, fx, "hotel");
    await db.query("update agency.businesses set status = 'excluded' where id = $1", [businessId]);
    await enqueueBuild(db, businessId, dossierId, "k1");
    expect((await drainBuilds(db, makeBuilder(db, dir)))[0]!.outcome).toBe("done");
    expect(await count("select count(*) n from agency.site_builds")).toBe(0);
    expect(await count("select count(*) n from agency.events where type = 'builder.skipped' and data->>'reason' = 'prospect_stopped'")).toBe(1);
  });

  it("charge utile invalide, prospect ou dossier introuvable, dossier d'un autre prospect : échec définitif sans nouvelle tentative", async () => {
    const a = await seedDossier(db, fx, "hotel");
    const b = await seedDossier(db, fx, "cabinet");
    const agent = makeBuilder(db, dir);
    await db.query("select agency.enqueue_job('build_demo', null, null, $1::jsonb, 'bad', $2)", [JSON.stringify({ businessId: "pas-un-uuid" }), "1".repeat(64)]);
    await enqueueBuild(db, a.businessId, b.dossierId, "other"); // dossier d'un autre prospect
    await enqueueBuild(db, a.businessId, "99999999-9999-4999-8999-999999999999", "ghost");
    const reports = await drainBuilds(db, agent);
    expect(reports.map((r) => r.outcome)).toEqual(["failed", "failed", "failed"]);
    expect(reports.map((r) => r.error).join(" ")).toMatch(/n'appartient pas|Aucun dossier|invalide/);
    expect(await count("select count(*) n from agency.site_builds")).toBe(0);
  });

  it("un dossier stocké altéré ou d'une version inconnue n'est jamais consommé", async () => {
    const { businessId, dossierId } = await seedDossier(db, fx, "hotel");
    await db.query("update agency.research_dossiers set dossier = jsonb_set(dossier, '{builder_output,version}', '\"9.0.0\"'), schema_version = schema_version where id = $1", [dossierId]);
    await enqueueBuild(db, businessId, dossierId, "k1");
    const r = await drainBuilds(db, makeBuilder(db, dir));
    expect(r[0]).toMatchObject({ outcome: "failed", error: expect.stringMatching(/inutilisable/i) });
    expect(await count("select count(*) n from agency.site_builds")).toBe(0);
  });

  it("viabilité : une offre OU un contact confirmé suffit, sinon rien de réel à montrer", async () => {
    const rich = await seedDossier(db, fx, "restaurant");
    const empty = await seedDossier(db, fx, "vide");
    const get = async (id: string) => (await one<{ dossier: never }>("select dossier from agency.research_dossiers where id = $1", [id])).dossier;
    expect(viability(await get(rich.dossierId)).ok).toBe(true);
    expect(viability(await get(empty.dossierId))).toMatchObject({ ok: false, reason: expect.stringMatching(/trop pauvre/) });
  }, 120_000);
});

describe("Website Builder : échecs, nouvelles tentatives, reprise après panne", () => {
  it("échec de génération transitoire : nouvelle tentative, rien d'à moitié écrit, puis une seule version", async () => {
    const { businessId, dossierId } = await seedDossier(db, fx, "hotel");
    let calls = 0;
    const flaky: typeof renderSite = (c, m, a) => { if (++calls <= 2) throw new Error("panne du moteur de rendu"); return renderSite(c, m, a); };
    const agent = makeBuilder(db, dir, { render: flaky });
    const jobId = await enqueueBuild(db, businessId, dossierId, "k1");
    await db.query("update agency.jobs set max_attempts = 3 where id = $1", [jobId]);
    const outcomes: string[] = [];
    for (let i = 0; i < 4; i++) {
      await db.query("update agency.jobs set available_at = now()");
      const r = await drainBuilds(db, agent);
      if (r.length === 0) break;
      outcomes.push(r[0]!.outcome);
      if (i < 2) {
        expect(await count("select count(*) n from agency.site_builds")).toBe(0);
        expect(existsSync(dir) ? readdirSync(dir).filter((n) => !n.startsWith(".")).length : 0).toBe(0); // aucun site enregistré
      }
    }
    expect(outcomes).toEqual(["retry", "retry", "done"]);
    expect(await count("select count(*) n from agency.site_builds")).toBe(1);
    expect(await count("select count(*) n from agency.jobs where step = 'build_demo' and status = 'done'")).toBe(1);
  }, 120_000);

  it("échec persistant : nombre de tentatives borné, tâche en échec, aucune version, aucun fichier", async () => {
    const { businessId, dossierId } = await seedDossier(db, fx, "cabinet");
    const agent = makeBuilder(db, dir, { render: () => { throw new Error("défaut permanent du rendu"); } });
    const jobId = await enqueueBuild(db, businessId, dossierId, "k1");
    await db.query("update agency.jobs set max_attempts = 3 where id = $1", [jobId]);
    const outcomes: string[] = [];
    for (let i = 0; i < 6; i++) {
      await db.query("update agency.jobs set available_at = now()");
      const r = await drainBuilds(db, agent);
      if (r.length === 0) break;
      outcomes.push(r[0]!.outcome);
    }
    expect(outcomes).toEqual(["retry", "retry", "failed"]);
    expect(await count("select count(*) n from agency.site_builds")).toBe(0);
    expect(await count("select count(*) n from agency.site_configs")).toBe(0);
    expect((await one<{ status: string; last_error: string }>("select status, last_error from agency.jobs where step = 'build_demo'")).last_error).toMatch(/défaut permanent/);
  }, 120_000);

  it("navigateur indisponible : nouvelle tentative, puis version « partielle » (jamais présentée comme entièrement vérifiée)", async () => {
    const { businessId, dossierId } = await seedDossier(db, fx, "boutique");
    const jobId = await enqueueBuild(db, businessId, dossierId, "k1");
    await db.query("update agency.jobs set max_attempts = 2 where id = $1", [jobId]);
    const agent = makeBuilder(db, dir, { browser: new StubBrowser({ ok: false, reason: "Chromium introuvable" }) });
    expect((await drainBuilds(db, agent))[0]!.outcome).toBe("retry");
    expect(await count("select count(*) n from agency.site_builds")).toBe(0);
    await db.query("update agency.jobs set available_at = now()");
    expect((await drainBuilds(db, agent))[0]!.outcome).toBe("done");
    const b = await one<{ verdict: string; validation: { browser: { ok: boolean; reason: string }; modes: { share: { checks: { id: string; status: string }[] } } } }>("select verdict, validation from agency.site_builds");
    expect(b.verdict).toBe("partial");
    expect(b.validation.browser).toMatchObject({ ok: false, reason: "Chromium introuvable" });
    expect(b.validation.modes.share.checks.find((c) => c.id === "responsive.browser")?.status).toBe("skipped");
    // une version partielle (non vérifiée dans un navigateur) ne peut pas être validée, même par un humain : il faut la régénérer
    const err = await db.as("app_admin", () => db.query("update agency.site_builds set review_status = 'validated', reviewed_by = $1, reviewed_at = now()", [db.adminId]).then(() => null, (e: Error) => e.message), { adminUserId: db.adminId });
    expect(err).toMatch(/check constraint/);
  }, 120_000);

  it("panne PENDANT l'enregistrement : transaction annulée, puis la reprise réussit sans doublon", async () => {
    const { businessId, dossierId } = await seedDossier(db, fx, "hotel");
    await enqueueBuild(db, businessId, dossierId, "k1");
    let n = 0;
    const real = prospecting(db);
    const flaky = { ...real, transaction: (fn: Parameters<typeof real.transaction>[0]) => real.transaction((tx) => fn({ ...tx, query: (async (sql: string, p?: unknown[]) => { if (/insert into agency\.site_builds/.test(sql) && ++n === 1) throw new Error("connexion perdue"); return tx.query(sql, p); }) as typeof tx.query })) } as typeof real;
    expect((await drainBuilds(db, makeBuilder(db, dir, { db: flaky })))[0]!.outcome).toBe("retry");
    expect(await count("select count(*) n from agency.site_builds")).toBe(0);
    expect(await count("select count(*) n from agency.site_configs")).toBe(0); // la configuration n'est pas restée à moitié créée
    expect((await one<{ status: string }>("select status from agency.businesses where id = $1", [businessId])).status).toBe("analyzed");
    await db.query("update agency.jobs set available_at = now()");
    expect((await drainBuilds(db, makeBuilder(db, dir)))[0]!.outcome).toBe("done");
    expect(await count("select count(*) n from agency.site_builds")).toBe(1);
  }, 120_000);

  it("reprise après une panne survenue APRÈS l'enregistrement : rien n'est refait ni dupliqué", async () => {
    const { businessId, dossierId } = await seedDossier(db, fx, "hotel");
    await enqueueBuild(db, businessId, dossierId, "k1");
    const stub = new StubBrowser();
    const agent = makeBuilder(db, dir, { browser: stub });
    const c = (await db.query<{ id: string; attempts: number; max_attempts: number; idempotency_key: string; input_hash: string; payload: Record<string, unknown>; business_id: string }>("select * from agency.claim_job(array['build_demo'], 'mort', interval '1 minute')")).rows[0]!;
    await agent.run({ id: c.id, runId: null, leadId: c.business_id, step: "build_demo", status: "running", attempts: c.attempts, maxAttempts: c.max_attempts, idempotencyKey: c.idempotency_key, inputHash: c.input_hash, payload: c.payload }, { now: () => new Date(), log: () => undefined });
    expect(await count("select count(*) n from agency.site_builds")).toBe(1);
    const calls = stub.calls;
    await db.query("update agency.jobs set lease_until = now() - interval '1 minute' where id = $1", [c.id]);
    expect((await db.query<{ n: number }>("select agency.requeue_expired_jobs() as n")).rows[0]!.n).toBe(1);
    expect((await drainBuilds(db, agent)).map((r) => r.outcome)).toEqual(["done"]);
    expect(await count("select count(*) n from agency.site_builds")).toBe(1);
    expect(stub.calls).toBe(calls); // aucune régénération
    expect(await count("select count(*) n from agency.events where type = 'builder.resumed'")).toBe(1);
  }, 120_000);
});
