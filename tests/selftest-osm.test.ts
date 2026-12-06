import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { generateKeyPairSync } from "node:crypto";
import { SELFTEST_PATH, resetSelftestReplayCache, selftestSign } from "@/core/selftest-auth";
import { queryKey } from "@/agents/prospector/guarded-provider";
import { SELFTEST_QUERIES, runSelftestStep } from "@/integrations/osm-selftest";
import { newTestDb, type TestDb } from "./helpers/db";
import { fakeFetch, reply } from "./helpers/fake-http";
import { prospecting } from "./helpers/builder-db";

/** TESTS SIMULÉS : faux Overpass, base locale. Aucune requête réelle. */
const h = vi.hoisted(() => ({ db: null as unknown, adminId: "" }));
vi.mock("@/db/app-db", () => ({ getAppDb: async () => ({ db: h.db, adminUserId: h.adminId }) }));
import { GET } from "@/app/api/selftest/osm/route";

const OSM = { elements: [
  { type: "node", id: 1, lat: 9.5, lon: -13.7, tags: { name: "Maquis Secret de Jean Dupont", amenity: "restaurant", phone: "+224 622 11 22 33", website: "https://secret-dupont.example.test", "addr:street": "Rue du Prénom Nom" } },
  { type: "node", id: 2, lat: 9.5, lon: -13.7, tags: { name: "Sans contact", amenity: "cafe" } },
] };
let db: TestDb;
beforeEach(async () => { db = await newTestDb(); });
afterEach(async () => { vi.unstubAllEnvs(); await db.close(); });
const env = { OVERPASS_DAILY_REQUEST_CAP: "5", OVERPASS_CACHE_DAYS: "7" };
const step = (api: ReturnType<typeof fakeFetch>, s: Parameters<typeof runSelftestStep>[1], n = 0, e: Record<string, string> = env) => runSelftestStep({ db: prospecting(db), env: e, fetchImpl: api.fetch }, s, n);

describe("scénario de l'auto-test (faux Overpass)", () => {
  it("search : une requête réelle simulée, rapport sans nom ni téléphone ni adresse ni site, AUCUN prospect créé, aucune tâche", async () => {
    const api = fakeFetch(() => reply(200, OSM));
    const r = await step(api, "search", 1);
    expect(r).toMatchObject({ outcome: "ok", httpCalls: 1, httpStatus: 200, found: 2, withPhone: 1, withWebsite: 1, cached: false, quota: { used: 1, limit: 5 } });
    expect(r.query).toEqual({ sector: "restaurant", city: "Conakry", country: "GN" });
    const json = JSON.stringify(r);
    expect(json).not.toMatch(/Secret|Dupont|Prénom|622|example\.test|Rue/);
    expect(Number((await db.query<{ n: string }>("select count(*) n from agency.businesses")).rows[0]!.n)).toBe(0);
    expect(Number((await db.query<{ n: string }>("select count(*) n from agency.jobs")).rows[0]!.n)).toBe(0);
  });

  it("cache : refaire la recherche n° 1 n'envoie aucune requête ; les clés de l'auto-test ne touchent pas celles des recherches réelles", async () => {
    const api = fakeFetch(() => reply(200, OSM));
    await step(api, "search", 1);
    const c = await step(api, "cache");
    expect(c).toMatchObject({ outcome: "cached", cached: true, previousCount: 2, quota: { used: 1 } });
    expect(api.calls).toHaveLength(1);
    const q = SELFTEST_QUERIES[0]!;
    expect(queryKey("openstreetmap", q, "selftest")).not.toBe(queryKey("openstreetmap", q)); // espace de noms distinct
    // une vraie recherche (clé sans préfixe) n'est donc pas considérée comme « déjà faite »
    expect(await (await import("@/integrations/quota")).EventsQueryCache.prototype.recent.call(new (await import("@/integrations/quota")).EventsQueryCache(prospecting(db)), queryKey("openstreetmap", q), 86_400_000)).toBeNull();
  });

  it("plafond : 5 recherches distinctes puis la 6e est BLOQUÉE avant tout appel ; jamais plus de 5 requêtes", async () => {
    const api = fakeFetch(() => reply(200, OSM));
    for (let n = 1; n <= 5; n++) expect((await step(api, "search", n)).outcome).toBe("ok");
    expect(api.calls).toHaveLength(5);
    const blocked = await step(api, "cap");
    expect(blocked).toMatchObject({ outcome: "blocked", httpCalls: 0, quota: { used: 5, limit: 5 } });
    expect(blocked.error?.message).toMatch(/Quota gratuit atteint.*requêtes OpenStreetMap.*5\/5/);
    // une 6e tentative « search » directe est aussi bloquée
    const extra = await step(api, "search", 3);
    expect(["cached", "blocked"]).toContain(extra.outcome);
    expect(api.calls).toHaveLength(5);
  });

  it("le plafond effectif ne dépasse jamais 5, même si l'environnement demande 100 ; « cap » ne lance rien tant que le plafond n'est pas atteint", async () => {
    const api = fakeFetch(() => reply(200, OSM));
    const e = { OVERPASS_DAILY_REQUEST_CAP: "100" };
    expect((await step(api, "status", 0, e)).quota.limit).toBe(5);
    await step(api, "search", 1, e);
    const notYet = await step(api, "cap", 0, e);
    expect(notYet).toMatchObject({ outcome: "cap_not_reached", httpCalls: 0 });
    expect(api.calls).toHaveLength(1);
  });

  it("erreurs réelles : 429 / dépassement de temps → erreur consignée avec sa classe, sans insister ; numéro invalide refusé", async () => {
    const limited = fakeFetch(() => reply(429, {}, { "retry-after": "30" }));
    expect(await step(limited, "search", 2)).toMatchObject({ outcome: "error", httpCalls: 1, error: { class: "transient" } });
    const timeout = fakeFetch(() => reply(200, { elements: [], remark: "runtime error: Query timed out" }));
    expect(await step(timeout, "search", 3)).toMatchObject({ outcome: "error", error: { class: "transient" } });
    expect(await step(fakeFetch(() => reply(200, OSM)), "search", 9)).toMatchObject({ outcome: "error", error: { class: "bad_request" } });
  });

  it("0 résultat : signalé, pas présenté comme un succès complet", async () => {
    expect(await step(fakeFetch(() => reply(200, { elements: [] })), "search", 1)).toMatchObject({ outcome: "ok", found: 0, note: expect.stringMatching(/0 entreprise/) });
  });
});

describe("diagnostic de connexion et codes d'erreur réseau", () => {
  it("étape « net » : DNS/TLS vers l'hôte visé et un hôte de contrôle, AUCUNE requête HTTP, aucun quota consommé", async () => {
    const api = fakeFetch(() => reply(200, OSM));
    const prober = async (host: string) => ({ host, dns: { ok: true, addresses: 2 }, tls: host.startsWith("overpass") ? { ok: false, code: "ECONNRESET" } : { ok: true, protocol: "TLSv1.3", authorized: true }, ms: 12 });
    const r = await runSelftestStep({ db: prospecting(db), env, fetchImpl: api.fetch, prober }, "net", 0);
    expect(r.net).toEqual([
      { host: "overpass-api.de", dns: { ok: true, addresses: 2 }, tls: { ok: false, code: "ECONNRESET" }, ms: 12 },
      { host: "registry.npmjs.org", dns: { ok: true, addresses: 2 }, tls: { ok: true, protocol: "TLSv1.3", authorized: true }, ms: 12 },
    ]);
    expect(api.calls).toHaveLength(0);
    expect(r.quota.used).toBe(0);
  });

  it("une erreur réseau garde son code (ECONNRESET, ENOTFOUND…) dans le message, sans autre détail", async () => {
    const boom = (code: string) => async () => { const e = new Error("fetch failed") as Error & { cause?: unknown }; e.cause = { code, message: "détail interne" }; throw e; };
    const r = await step({ calls: [], fetch: boom("ECONNRESET") } as unknown as ReturnType<typeof fakeFetch>, "search", 1);
    expect(r).toMatchObject({ outcome: "error", error: { class: "transient", message: "Réseau indisponible (ECONNRESET)." } });
  });
});

describe("route GET /api/selftest/osm : de bout en bout (faux Overpass)", () => {
  const kp = generateKeyPairSync("ed25519");
  const PUB = kp.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const PRIV = kp.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  const sign = (step: string, n: string, ts = Math.floor(Date.now() / 1000)) => ({ step, n, ts: String(ts), sig: selftestSign(PRIV, String(ts), step, n) });
  const call = (p: { step: string; n: string; ts: string; sig: string }) => GET(new NextRequest(`http://localhost${SELFTEST_PATH}?step=${p.step}&n=${p.n}&ts=${p.ts}&sig=${p.sig}`));
  const open = () => {
    vi.stubEnv("VERCEL_ENV", "preview"); vi.stubEnv("SELFTEST_ENABLED", "true"); vi.stubEnv("SELFTEST_PUBLIC_KEY", PUB);
    vi.stubEnv("SELFTEST_EXPIRES_AT", new Date(Date.now() + 2 * 3600_000).toISOString());
    vi.stubEnv("OVERPASS_DAILY_REQUEST_CAP", "5");
  };
  const realFetch = globalThis.fetch;
  beforeEach(() => { resetSelftestReplayCache(); h.db = db; h.adminId = db.adminId; globalThis.fetch = (async () => reply(200, OSM)) as unknown as typeof fetch; });
  afterEach(() => { globalThis.fetch = realFetch; });

  it("fermée par défaut : 404 (Production, interrupteur coupé) ; signature fausse : 401", async () => {
    expect((await call(sign("status", "0"))).status).toBe(404);
    open();
    vi.stubEnv("VERCEL_ENV", "production");
    expect((await call(sign("status", "0"))).status).toBe(404);
    vi.stubEnv("VERCEL_ENV", "preview");
    expect((await call({ ...sign("status", "0"), sig: "0".repeat(128) })).status).toBe(401);
  });

  it("répond avec le rapport ; usage UNIQUE (même signature refusée) ; aucune donnée d'entreprise dans la réponse", async () => {
    open();
    const p = sign("search", "1");
    const res = await call(p);
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; env: string; report: { outcome: string; found: number; quota: { used: number; limit: number } } };
    expect(body).toMatchObject({ ok: true, env: "preview", report: { outcome: "ok", found: 2, quota: { used: 1, limit: 5 } } });
    expect(JSON.stringify(body)).not.toMatch(/Secret|Dupont|622|example\.test/);
    expect((await call(p)).status).toBe(401); // rejeu
    expect(Number((await db.query<{ n: string }>("select count(*) n from agency.events where type = 'selftest.used'")).rows[0]!.n)).toBe(1);
  });

  it("le mot de passe d'accès n'est pas utilisé ; la route ne lit ni n'écrit rien d'autre (aucun prospect, aucune tâche)", async () => {
    open();
    await call(sign("search", "1"));
    expect(Number((await db.query<{ n: string }>("select count(*) n from agency.businesses")).rows[0]!.n)).toBe(0);
    expect(Number((await db.query<{ n: string }>("select count(*) n from agency.jobs")).rows[0]!.n)).toBe(0);
  });
});
