import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GuardedProvider, OVERPASS_REQUESTS } from "@/agents/prospector/guarded-provider";
import { OverpassProvider } from "@/agents/prospector/overpass-provider";
import { ProspectorAgent } from "@/agents/prospector/prospector";
import { DisabledBrowserAnalyzer } from "@/agents/website-auditor/browser";
import { DisabledSiteBrowser } from "@/agents/website-builder/browser";
import { loadProspectingEnv } from "@/core/env";
import { EventsQueryCache, EventsQuotaLedger, QuotaGuard } from "@/integrations/quota";
import { buildProspectingHandlers } from "@/runners/handlers";
import { startProspectingRunner } from "@/runners/prospecting";
import { runAssistant, type OrchestratorDeps } from "@/workspace/orchestrator";
import type { ZoneSelection } from "@/workspace/zones";
import { prospecting } from "./helpers/builder-db";
import { newTestDb, type TestDb } from "./helpers/db";

/**
 * TEST RÉEL (réseau) d'OpenStreetMap / Overpass : désactivé par défaut. Pour l'exécuter : `REAL_OSM=1 npx vitest run tests/real-osm.test.ts`.
 * Il envoie AU PLUS 5 requêtes à l'instance publique (le plafond convenu), espacées d'au moins 12 s, avec le User-Agent de WebAI.
 * La base est LOCALE (PGlite) : il ne touche ni Supabase ni le Preview ni leurs compteurs.
 * Il vérifie sur le vrai service : la requête est acceptée et lisible, des entreprises réelles sont enregistrées, le cache de 7 jours évite une 2e requête,
 * le plafond de 5 bloque la 6e AVANT tout appel, l'attribution est affichée. Le rapport (sans contenu des réponses) est écrit dans REAL_OSM_REPORT.
 */
const REAL = process.env["REAL_OSM"] === "1";
const REPORT = process.env["REAL_OSM_REPORT"] ?? "real-osm-report.json";
const SPACING_MS = 12_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!REAL)("TEST RÉEL OpenStreetMap (réseau)", () => {
  let db: TestDb;
  const report: Record<string, unknown> = { startedAt: new Date().toISOString(), requests: [] as unknown[] };
  const net = { calls: 0, lastStatus: 0 };
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    db = await newTestDb();
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      net.calls++;
      const t0 = Date.now();
      const res = await realFetch(url, init);
      net.lastStatus = res.status;
      (report["requests"] as unknown[]).push({ host: new URL(url).host, status: res.status, ms: Date.now() - t0 });
      return res;
    }) as typeof fetch;
  });
  afterAll(async () => { globalThis.fetch = realFetch; writeFileSync(REPORT, JSON.stringify(report, null, 2)); await db?.close(); });

  const deps = (): OrchestratorDeps => {
    const env = loadProspectingEnv({ PROSPECTOR_PROVIDER: "openstreetmap", OVERPASS_DAILY_REQUEST_CAP: "5", OVERPASS_CACHE_DAYS: "7" });
    const reader = prospecting(db);
    const { handlers } = buildProspectingHandlers({ db: reader, env: loadProspectingEnv({}), browser: new DisabledBrowserAnalyzer(), siteBrowser: new DisabledSiteBrowser(), fetcherFactory: () => { throw new Error("aucun réseau d'audit"); } });
    const provider = new GuardedProvider(new OverpassProvider({}), { guard: new QuotaGuard(new EventsQuotaLedger(reader), [{ service: OVERPASS_REQUESTS, period: "day", limit: env.OVERPASS_DAILY_REQUEST_CAP, label: "requêtes OpenStreetMap (Overpass)" }]), cache: new EventsQueryCache(reader), service: OVERPASS_REQUESTS, ttlMs: env.OVERPASS_CACHE_DAYS * 86_400_000 });
    handlers.discover = new ProspectorAgent({ db: reader, provider, maxResultsCap: env.PROSPECTOR_MAX_RESULTS_PER_RUN });
    return { db: reader, env, handlers, allowedSteps: startProspectingRunner({}).allowedSteps };
  };
  const ask = (text: string) => runAssistant(deps(), { requestId: randomUUID(), text, zone: "africa" as ZoneSelection });

  it("recherche réelle, cache de 7 jours, plafond de 5 requêtes et attribution", async () => {
    // 1. première recherche réelle
    const first = await ask("Trouve 5 restaurants à Conakry");
    const s1 = first.steps[0]!;
    const found = Number((await db.query<{ n: string }>("select count(*) n from agency.businesses where source = 'openstreetmap'")).rows[0]!.n);
    const withPhone = Number((await db.query<{ n: string }>("select count(*) n from agency.businesses where source = 'openstreetmap' and phone_e164 is not null")).rows[0]!.n);
    const withSite = Number((await db.query<{ n: string }>("select count(*) n from agency.businesses where source = 'openstreetmap' and website_url is not null")).rows[0]!.n);
    report["search1"] = { status: s1.status, summary: s1.summary, httpCalls: net.calls, businesses: found, withPhone, withWebsite: withSite };
    expect(s1.status, s1.summary).toBe("done");
    expect(net.calls).toBe(1);
    expect(net.lastStatus).toBe(200);
    expect(found, "aucune entreprise : la requête Overpass est à revoir").toBeGreaterThan(0);
    const text1 = JSON.stringify(first);
    expect(text1).toMatch(/OpenStreetMap/);
    expect(text1).toMatch(/ODbL/);
    expect(text1).not.toMatch(/DONNÉES DE TEST/);
    expect((await db.query<{ source: string }>("select distinct source from agency.businesses")).rows).toEqual([{ source: "openstreetmap" }]);

    // 2. même recherche : cache, aucune requête
    const again = await ask("Trouve 5 restaurants à Conakry");
    report["search2_cache"] = { httpCallsTotal: net.calls, notice: /cache/.test(JSON.stringify(again)) };
    expect(net.calls).toBe(1);
    expect(JSON.stringify(again)).toMatch(/déjà été faite récemment.*cache/);

    // 3. quatre recherches différentes : on atteint 5 requêtes réelles au total
    for (const q of ["Trouve 5 pharmacies à Dakar, Sénégal", "Trouve 5 hôtels à Abidjan, Côte d'Ivoire", "Trouve 5 garages à Bamako, Mali", "Trouve 5 salons de coiffure à Accra, Ghana"]) {
      await sleep(SPACING_MS);
      const r = await ask(q);
      expect(["done", "failed"]).toContain(r.steps[0]!.status); // 0 résultat possible ; une erreur réseau est consignée au rapport
    }
    report["requestsAfterFive"] = net.calls;
    expect(net.calls).toBe(5);

    // 4. la 6e recherche distincte est bloquée AVANT tout appel
    const sixth = await ask("Trouve 5 écoles à Lomé, Togo");
    report["search6_blocked"] = { status: sixth.steps[0]!.status, summary: sixth.steps[0]!.summary, httpCallsTotal: net.calls };
    expect(sixth.steps[0]!.status).toBe("blocked");
    expect(sixth.steps[0]!.summary).toMatch(/Quota gratuit atteint.*requêtes OpenStreetMap.*5\/5/);
    expect(net.calls).toBe(5);
  }, 900_000);
});
