import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadIntegrationsConfig } from "@/integrations/config";
import { HunterClient, HunterService } from "@/integrations/hunter";
import { EventsQuotaLedger, QuotaExhaustedError, QuotaGuard } from "@/integrations/quota";
import { HUNTER_CREDITS, quotaRules } from "@/integrations/rules";
import { prospecting } from "./helpers/builder-db";
import { insertBusiness, newTestDb, type TestDb } from "./helpers/db";
import { fakeFetch, reply, type Call } from "./helpers/fake-http";

const KEY = "hunter_SECRET_KEY_0123456789";
const realFetch = globalThis.fetch;
let db: TestDb;
beforeEach(async () => { db = await newTestDb(); globalThis.fetch = vi.fn(() => { throw new Error("réseau interdit"); }) as unknown as typeof fetch; });
afterEach(async () => { globalThis.fetch = realFetch; await db.close(); });

const account = (used: number, available = 50 - used) => reply(200, { data: { reset_date: "2027-01-01", requests: { credits: { used, available } } } });
const emails = [
  { value: "info@acme.example.test", type: "generic", confidence: 95 },
  { value: "jean.dupont@acme.example.test", type: "personal", confidence: 99 },
  { value: "faible@acme.example.test", type: "generic", confidence: 30 },
  { value: "ailleurs@autre.example.test", type: "generic", confidence: 99 },
];

/** Compteur de crédits simulé : l'API `account` reflète les appels de recherche (1 crédit ici). */
function hunterApi(start: number, over: { accountFails?: boolean; cost?: number } = {}) {
  let used = start;
  const f = fakeFetch((c: Call) => {
    if (c.url.endsWith("/account")) return over.accountFails ? reply(500) : account(used);
    used += over.cost ?? 1;
    return reply(200, { data: { domain: "acme.example.test", emails } });
  });
  return { ...f, used: () => used };
}
const setup = async (cfgEnv: Record<string, string> = {}) => {
  const cfg = loadIntegrationsConfig({ HUNTER_API_KEY: KEY, HUNTER_ENABLED: "true", ...cfgEnv });
  const reader = prospecting(db);
  const guard = new QuotaGuard(new EventsQuotaLedger(reader), quotaRules(cfg, 20));
  const id = await insertBusiness(db, { name: "Acme", normalized_name: "acme", website_url: "https://acme.example.test", website_domain: "acme.example.test", source: "manual" });
  const make = (api: { fetch: ReturnType<typeof fakeFetch>["fetch"] }) => new HunterService({ db: reader, client: new HunterClient(KEY, api.fetch), guard, cfg: cfg.hunter });
  return { cfg, id, make, guard };
};

describe("Hunter gratuit : jamais plus de 50 crédits", () => {
  it("la clé part en en-tête (jamais dans l'adresse) ; adresses filtrées : générique, confiance, domaine ; rien de personnel dans le journal", async () => {
    const { id, make } = await setup();
    const api = hunterApi(10);
    const r = await make(api).findEmailsForBusiness(id);
    expect(r).toMatchObject({ stored: 1, skipped: 3, creditsUsed: 1 });
    expect((await db.query<{ value: string }>("select value from agency.contacts where business_id = $1 and channel = 'email'", [id])).rows).toEqual([{ value: "info@acme.example.test" }]);
    expect(api.calls.every((c) => !c.url.includes(KEY) && c.headers["x-api-key"] === KEY)).toBe(true);
    expect(api.calls.find((c) => c.url.includes("domain-search"))!.url).toContain("limit=3");
    const ev = JSON.stringify((await db.query("select data from agency.events where type = 'hunter.emails_found'")).rows);
    expect(ev).not.toMatch(/@|acme/);
  });

  it("la consommation RÉELLE (compteur Hunter relu après l'appel) est enregistrée, pas une estimation", async () => {
    const { id, make, guard } = await setup();
    await make(hunterApi(0, { cost: 1 })).findEmailsForBusiness(id);
    expect((await guard.usage()).find((u) => u.service === HUNTER_CREDITS)!.used).toBe(1);
  });

  it("REFUS si le plafond serait dépassé (crédits déjà utilisés ailleurs inclus) : aucune recherche n'est envoyée", async () => {
    const { id, make } = await setup({ HUNTER_MONTHLY_CREDITS_CAP: "40" });
    const api = hunterApi(38); // 38 + 3 adresses demandées > 40
    const e = await make(api).findEmailsForBusiness(id).catch((x) => x);
    expect(e).toBeInstanceOf(QuotaExhaustedError);
    expect(e.message).toMatch(/Quota gratuit atteint.*crédits Hunter/);
    expect(api.calls.some((c) => c.url.includes("domain-search"))).toBe(false);
  });

  it("un plafond configuré à 5000 est ramené à 50 : à 49 crédits utilisés, plus rien ne part", async () => {
    const { id, make } = await setup({ HUNTER_MONTHLY_CREDITS_CAP: "5000" });
    const api = hunterApi(49);
    await expect(make(api).findEmailsForBusiness(id)).rejects.toBeInstanceOf(QuotaExhaustedError);
    expect(api.calls.some((c) => c.url.includes("domain-search"))).toBe(false);
  });

  it("FAIL-CLOSED : compteur illisible ou en erreur = recherche refusée", async () => {
    const { id, make } = await setup();
    const down = hunterApi(0, { accountFails: true });
    await expect(make(down).findEmailsForBusiness(id)).rejects.toThrow();
    expect(down.calls.some((c) => c.url.includes("domain-search"))).toBe(false);
    const odd = fakeFetch(() => reply(200, { data: {} }));
    const other = await insertBusiness(db, { name: "Autre", normalized_name: "autre", website_domain: "autre.example.test", source: "manual" });
    await expect(make(odd).findEmailsForBusiness(other)).rejects.toThrow(/illisible/);
    expect(odd.calls).toHaveLength(1);
  });

  it("désactivé par défaut ; prospect sans site ou exclu : refusé sans appel", async () => {
    const off = loadIntegrationsConfig({ HUNTER_API_KEY: KEY }).hunter;
    const reader = prospecting(db);
    const svc = new HunterService({ db: reader, client: new HunterClient(KEY, fakeFetch(() => reply(200)).fetch), guard: new QuotaGuard(new EventsQuotaLedger(reader), []), cfg: off });
    await expect(svc.findEmailsForBusiness("00000000-0000-0000-0000-000000000000")).rejects.toThrow(/désactivé/);
    const { make } = await setup();
    const noSite = await insertBusiness(db, { name: "Sans site", normalized_name: "sans site", source: "manual" });
    const api = hunterApi(0);
    await expect(make(api).findEmailsForBusiness(noSite)).rejects.toThrow(/pas de site/);
    expect(api.calls).toHaveLength(0);
  });

  it("une adresse déjà sur la liste d'exclusion n'est jamais enregistrée", async () => {
    const { id, make } = await setup();
    await db.query("insert into agency.suppression_list (kind, value_hash, reason) values ('email', agency.hash_value($1), 'opt_out')", ["info@acme.example.test"]);
    const r = await make(hunterApi(0)).findEmailsForBusiness(id).catch((e) => e as Error);
    // le prospect lui-même devient exclu (is_suppressed via email) ou l'adresse est ignorée : dans les deux cas rien n'est stocké
    expect((await db.query("select 1 from agency.contacts where business_id = $1 and channel = 'email'", [id])).rows).toHaveLength(0);
    expect(r).toBeTruthy();
  });
});

describe("Hunter : action humaine explicite, protections de la fiche prospect", () => {
  it("éligibilité : désactivé, sans site, exclu, double clic (60 s) et une recherche par prospect et par 24 h ; rien n'est appelé", async () => {
    const reader = prospecting(db);
    const on = loadIntegrationsConfig({ HUNTER_API_KEY: KEY, HUNTER_ENABLED: "true" }).hunter;
    const off = loadIntegrationsConfig({}).hunter;
    const { hunterEligibility } = await import("@/integrations/hunter");
    const id = await insertBusiness(db, { name: "Acme", normalized_name: "acme", website_domain: "acme.example.test", source: "manual" });
    expect((await hunterEligibility(reader, off, id)).reason).toMatch(/désactivé/);
    expect(await hunterEligibility(reader, on, id)).toMatchObject({ allowed: true, domain: "acme.example.test", lastLookup: null });
    const noSite = await insertBusiness(db, { name: "Sans", normalized_name: "sans", source: "manual" });
    expect((await hunterEligibility(reader, on, noSite)).reason).toMatch(/pas de site/);
    await db.query("select agency.log_event('hunter.lookup_started', $1::uuid, '{}'::jsonb)", [id]);
    expect((await hunterEligibility(reader, on, id)).reason).toMatch(/patientez une minute/);
    // 2 minutes plus tard, la recherche précédente a abouti : une par 24 h
    await db.query("select agency.log_event('hunter.emails_found', $1::uuid, '{\"stored\":1,\"credits\":1}'::jsonb)", [id]);
    const later = new Date(Date.now() + 120_000);
    const e = await hunterEligibility(reader, on, id, later);
    expect(e.allowed).toBe(false);
    expect(e.reason).toMatch(/moins de 24 h/);
    expect(e.lastLookup).toMatchObject({ stored: 1, credits: 1 });
    expect((await hunterEligibility(reader, on, id, new Date(Date.now() + 25 * 3600_000))).allowed).toBe(true);
  });

  it("le service applique la même règle : une 2e recherche immédiate est refusée AVANT tout appel (aucun crédit)", async () => {
    const { id, make } = await setup();
    await make(hunterApi(0)).findEmailsForBusiness(id);
    const api = hunterApi(5);
    await expect(make(api).findEmailsForBusiness(id)).rejects.toThrow(/moins de 24 h|patientez/);
    expect(api.calls).toHaveLength(0);
  });

  it("fonctionne avec le rôle humain (app_admin + identité) : le journal enregistre la recherche", async () => {
    const { asRole } = await import("@/db/role-client");
    const cfg = loadIntegrationsConfig({ HUNTER_API_KEY: KEY, HUNTER_ENABLED: "true" });
    const human = asRole(db, "app_admin", { adminUserId: db.adminId });
    const id = await insertBusiness(db, { name: "Acme", normalized_name: "acme", website_domain: "acme.example.test", source: "manual" });
    const api = hunterApi(0);
    const svc = new HunterService({ db: human, client: new HunterClient(KEY, api.fetch), guard: new QuotaGuard(new EventsQuotaLedger(human), quotaRules(cfg, 20)), cfg: cfg.hunter });
    expect(await svc.findEmailsForBusiness(id)).toMatchObject({ stored: 1 });
    expect(Number((await db.query<{ n: string }>("select count(*) n from agency.events where type = 'hunter.emails_found'")).rows[0]!.n)).toBe(1);
  });
});
