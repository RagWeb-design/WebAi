import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProvider, runDiscovery } from "@/agents/prospector/prospector";
import { GuardedProvider, OVERPASS_REQUESTS, queryKey } from "@/agents/prospector/guarded-provider";
import { OverpassProvider, buildOverpassQuery, parseOverpass } from "@/agents/prospector/overpass-provider";
import { EventsQueryCache, EventsQuotaLedger, MemoryQueryCache, MemoryQuotaLedger, QuotaExhaustedError, QuotaGuard } from "@/integrations/quota";
import { prospecting } from "./helpers/builder-db";
import { newTestDb, type TestDb } from "./helpers/db";
import { fakeFetch, reply } from "./helpers/fake-http";

const Q = { sector: "restaurant", city: "Conakry", countryCode: "GN", limit: 5 };
const OSM = { elements: [
  { type: "node", id: 1, lat: 9.5, lon: -13.7, tags: { name: "Chez Awa", amenity: "restaurant", phone: "+224 622 11 22 33;+224 600 00 00 00", website: "https://chez-awa.example.test", "addr:street": "Rue 12", "addr:city": "Kaloum" } },
  { type: "way", id: 2, center: { lat: 9.51, lon: -13.71 }, tags: { name: "Sans contact", amenity: "cafe" } },
  { type: "node", id: 3, lat: 9.5, lon: -13.7, tags: { amenity: "restaurant" } }, // sans nom : ignoré
] };

const realFetch = globalThis.fetch;
beforeEach(() => { globalThis.fetch = vi.fn(() => { throw new Error("le vrai réseau ne doit jamais être appelé"); }) as unknown as typeof fetch; });
afterEach(() => { globalThis.fetch = realFetch; });

describe("requête et lecture Overpass (hors réseau)", () => {
  it("la requête borne la ville au pays, échappe la saisie et plafonne les résultats", () => {
    const q = buildOverpassQuery({ ...Q, city: 'N"Djamena (centre) .*' });
    expect(q).toContain('["ISO3166-1"="GN"]');
    expect(q).toContain("(area.a)(area.c)");
    expect(q).not.toContain('N"Djamena'); // guillemet échappé
    expect(q).toContain("\\\\(centre\\\\)");
    expect(q).toMatch(/\[timeout:25\]/);
    expect(q).toMatch(/out tags center 10;/);
    expect(buildOverpassQuery({ ...Q, sector: "any", limit: 500 })).toMatch(/out tags center 200;/);
  });
  it("lit les éléments : nom obligatoire, premier numéro, contact en premier, types reconnus par Prospector", () => {
    const c = parseOverpass(OSM, Q);
    expect(c.map((x) => x.sourceId)).toEqual(["node/1", "way/2"]);
    expect(c[0]).toMatchObject({ source: "openstreetmap", name: "Chez Awa", phone: "+224 622 11 22 33", websiteUrl: "https://chez-awa.example.test", city: "Kaloum", lat: 9.5, lng: -13.7 });
    expect(c[0]!.types).toEqual(expect.arrayContaining(["restaurant"]));
    expect(c[1]).toMatchObject({ lat: 9.51, lng: -13.71, city: "Conakry" });
    expect(() => parseOverpass({}, Q)).toThrow(/inattendue/);
  });
});

describe("OverpassProvider : usage équitable des instances publiques", () => {
  it("une requête, User-Agent identifié, POST en https, aucune nouvelle tentative", async () => {
    const { fetch: f, calls } = fakeFetch(() => reply(200, OSM));
    const p = new OverpassProvider({ fetchImpl: f, contactUrl: "https://exemple.test/contact" });
    expect(await p.search(Q)).toHaveLength(2);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://overpass-api.de/api/interpreter");
    expect(calls[0]!.headers["user-agent"]).toBe("WebAI-Prospector/1.0 (+https://exemple.test/contact)");
    expect(calls[0]!.body).toMatch(/^data=/);
    expect(() => new OverpassProvider({ endpoints: ["http://pas-https.test"] })).toThrow(/https/);
  });
  it("429/504 : arrêt propre sans insister ; l'instance suivante n'est essayée que si elle est configurée", async () => {
    const one = fakeFetch(() => reply(429, {}, { "retry-after": "30" }));
    const e = await new OverpassProvider({ fetchImpl: one.fetch }).search(Q).catch((x) => x);
    expect(e).toMatchObject({ errorClass: "transient", retryAfterMs: 30000 });
    expect(one.calls).toHaveLength(1);
    const two = fakeFetch((c) => (c.url.includes("a.example") ? reply(504) : reply(200, OSM)));
    const out = await new OverpassProvider({ endpoints: ["https://a.example.test/i", "https://b.example.test/i"], fetchImpl: two.fetch }).search(Q);
    expect(out).toHaveLength(2);
    expect(two.calls.map((c) => new URL(c.url).host)).toEqual(["a.example.test", "b.example.test"]); // séquentiel
  });
  it("une clé/erreur permanente (403) n'est pas retentée sur une autre instance", async () => {
    const f = fakeFetch(() => reply(403));
    await expect(new OverpassProvider({ endpoints: ["https://a.example.test/i", "https://b.example.test/i"], fetchImpl: f.fetch }).search(Q)).rejects.toMatchObject({ errorClass: "permanent" });
    expect(f.calls).toHaveLength(1);
  });
});

describe("réponses d'erreur d'Overpass", () => {
  it("une « remark » de dépassement (HTTP 200) est une erreur passagère, jamais un résultat vide mis en cache", async () => {
    const f = fakeFetch(() => reply(200, { elements: [], remark: "runtime error: Query timed out in \"query\" at line 4 after 26 seconds." }));
    const cache = new MemoryQueryCache();
    const g = new GuardedProvider(new OverpassProvider({ fetchImpl: f.fetch }), { guard: new QuotaGuard(new MemoryQuotaLedger(), [{ service: OVERPASS_REQUESTS, period: "day", limit: 5, label: "o" }]), cache, service: OVERPASS_REQUESTS, ttlMs: 86_400_000 });
    await expect(g.search(Q)).rejects.toMatchObject({ errorClass: "transient", message: expect.stringMatching(/interrompue.*timed out/) });
    expect(await cache.recent(queryKey("openstreetmap", Q), 86_400_000)).toBeNull(); // rien en cache : la prochaine tentative est possible
  });
  it("HTTP 400 : le message d'Overpass est repris (sans HTML) pour corriger la requête ; erreur permanente", async () => {
    const f = fakeFetch(() => ({ ...reply(400), text: async () => "<html><body><strong>Error</strong>: line 3: parse error: Unknown type \"foo\"</body></html>" }));
    const e = await new OverpassProvider({ fetchImpl: f.fetch }).search(Q).catch((x) => x);
    expect(e).toMatchObject({ errorClass: "permanent" });
    expect(e.message).toMatch(/HTTP 400.*line 3: parse error/);
    expect(e.message).not.toMatch(/<|>/);
  });
});

describe("GuardedProvider : cache et plafond", () => {
  const mkGuarded = (calls: { n: number }, cap = 2, cache = new MemoryQueryCache(), ledger = new MemoryQuotaLedger()) => {
    const inner = { name: "openstreetmap" as const, search: async () => { calls.n++; return parseOverpass(OSM, Q); } };
    return new GuardedProvider(inner, { guard: new QuotaGuard(ledger, [{ service: OVERPASS_REQUESTS, period: "day", limit: cap, label: "requêtes OpenStreetMap" }]), cache, service: OVERPASS_REQUESTS, ttlMs: 7 * 86_400_000 });
  };
  it("la même recherche n'appelle le service qu'une fois dans le délai du cache", async () => {
    const calls = { n: 0 };
    const g = mkGuarded(calls);
    expect(await g.search(Q)).toHaveLength(2);
    expect(g.lastMeta).toEqual({ cached: false });
    expect(await g.search(Q)).toEqual([]);
    expect(g.lastMeta).toEqual({ cached: true, previousCount: 2 });
    expect(calls.n).toBe(1);
    expect(queryKey("openstreetmap", { ...Q, city: "  CONAKRY " })).toBe(queryKey("openstreetmap", Q)); // clé normalisée
  });
  it("plafond quotidien : arrêt propre avant tout appel, le cache ne consomme rien", async () => {
    const calls = { n: 0 };
    const ledger = new MemoryQuotaLedger();
    const g = mkGuarded(calls, 2, new MemoryQueryCache(), ledger);
    await g.search({ ...Q, city: "A" }); await g.search({ ...Q, city: "B" });
    await g.search({ ...Q, city: "A" }); // cache : pas de consommation
    expect(ledger.entries).toHaveLength(2);
    await expect(g.search({ ...Q, city: "C" })).rejects.toBeInstanceOf(QuotaExhaustedError);
    expect(calls.n).toBe(2);
  });
});

describe("découverte réelle (base locale) avec une source OpenStreetMap simulée", () => {
  let db: TestDb;
  beforeEach(async () => { db = await newTestDb(); });
  afterEach(async () => db.close());

  it("enregistre des prospects source « openstreetmap », journalise le cache au 2e passage, et ne réappelle pas le service", async () => {
    const { fetch: f, calls } = fakeFetch(() => reply(200, OSM));
    const reader = prospecting(db);
    const provider = new GuardedProvider(new OverpassProvider({ fetchImpl: f }), { guard: new QuotaGuard(new EventsQuotaLedger(reader), [{ service: OVERPASS_REQUESTS, period: "day", limit: 5, label: "Overpass" }]), cache: new EventsQueryCache(reader), service: OVERPASS_REQUESTS, ttlMs: 86_400_000 });
    const params = { sector: "restaurant", city: "Conakry", countryCode: "GN", limit: 5, trigger: "manual" as const };
    const r1 = await runDiscovery({ db: reader, provider, maxResultsCap: 40 }, params);
    expect(r1.counters).toMatchObject({ found: 2, created: 2 });
    const rows = (await db.query<{ source: string; source_id: string }>("select source, source_id from agency.businesses order by source_id")).rows;
    expect(rows).toEqual([{ source: "openstreetmap", source_id: "node/1" }, { source: "openstreetmap", source_id: "way/2" }]);
    const r2 = await runDiscovery({ db: reader, provider, maxResultsCap: 40 }, params);
    expect(r2.counters.found).toBe(0);
    expect(calls).toHaveLength(1); // une seule requête réseau pour deux recherches identiques
    expect(Number((await db.query<{ n: string }>("select count(*) n from agency.events where type = 'prospector.query_cached'")).rows[0]!.n)).toBe(1);
    expect(Number((await db.query<{ n: string }>("select count(*) n from agency.businesses")).rows[0]!.n)).toBe(2); // rien de plus
  });

  it("createProvider : openstreetmap exige la base ; fixture reste le défaut (aucun changement)", async () => {
    expect(() => createProvider({ PROSPECTOR_PROVIDER: "openstreetmap", GOOGLE_PLACES_API_KEY: undefined })).toThrow(/accès base/);
    expect(createProvider({ PROSPECTOR_PROVIDER: "openstreetmap", GOOGLE_PLACES_API_KEY: undefined }, { db: prospecting(db) }).name).toBe("openstreetmap");
    expect(createProvider({ PROSPECTOR_PROVIDER: "fixture", GOOGLE_PLACES_API_KEY: undefined }).name).toBe("fixture");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
