import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventsQueryCache, EventsQuotaLedger, MemoryQuotaLedger, QUOTA_MARKER, QuotaExhaustedError, QuotaGuard, periodEnd, periodStart, scopeOf } from "@/integrations/quota";
import { loadIntegrationsConfig, FREE_CEILINGS } from "@/integrations/config";
import { quotaRules } from "@/integrations/rules";
import { prospecting } from "./helpers/builder-db";
import { newTestDb, type TestDb } from "./helpers/db";

describe("périodes de quota (UTC)", () => {
  it("jour et mois : début et remise à zéro", () => {
    const at = new Date("2026-12-31T23:59:00Z");
    expect(periodStart("day", at).toISOString()).toBe("2026-12-31T00:00:00.000Z");
    expect(periodEnd("day", at).toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(periodStart("month", at).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(periodEnd("month", at).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("QuotaGuard : arrêt propre, jamais de dépassement", () => {
  it("réserve jusqu'au plafond puis refuse AVANT tout appel, avec un message lisible", async () => {
    let t = new Date("2026-12-05T10:00:00Z");
    const ledger = new MemoryQuotaLedger(() => t);
    const g = new QuotaGuard(ledger, [{ service: "x", period: "day", limit: 2, label: "requêtes X" }], () => t);
    await g.reserve("x"); await g.reserve("x");
    const e = await g.reserve("x").catch((err) => err as Error);
    expect(e).toBeInstanceOf(QuotaExhaustedError);
    expect((e as Error).message).toContain(QUOTA_MARKER);
    expect((e as Error).message).toMatch(/2\/2 aujourd'hui.*2026-12-06.*rien n'a été facturé/);
    expect(ledger.entries).toHaveLength(2); // la 3e unité n'a pas été consommée
    t = new Date("2026-12-06T00:00:01Z"); // le lendemain : remis à zéro
    await expect(g.reserve("x")).resolves.toBeUndefined();
  });

  it("un service sans plafond défini est REFUSÉ (fail-closed) ; plusieurs règles (jour ET mois) s'appliquent toutes", async () => {
    const g = new QuotaGuard(new MemoryQuotaLedger(), [{ service: "m", period: "day", limit: 10, label: "m" }, { service: "m", period: "month", limit: 2, label: "m mois" }]);
    await expect(g.reserve("inconnu")).rejects.toThrow(/Aucun plafond/);
    await g.reserve("m"); await g.reserve("m");
    await expect(g.reserve("m")).rejects.toThrow(/m mois/); // le plafond mensuel bloque alors que le jour permet encore
  });
});

describe("configuration : plafonds bornés par les offres gratuites, tout désactivé par défaut", () => {
  it("environnement vide : aucun service actif", () => {
    const c = loadIntegrationsConfig({});
    expect([c.llm.enabled, c.hunter.enabled, c.resend.enabled]).toEqual([false, false, false]);
  });
  it("un plafond configuré ne dépasse jamais l'offre gratuite", () => {
    const c = loadIntegrationsConfig({ HUNTER_MONTHLY_CREDITS_CAP: "5000", RESEND_DAILY_CAP: "99999", RESEND_MONTHLY_CAP: "99999", ASSISTANT_LLM_DAILY_REQUESTS: "999999" });
    expect(c.hunter.monthlyCap).toBe(50);
    expect(c.hunter.monthlyCap).toBe(FREE_CEILINGS.hunterCreditsPerMonth);
    expect([c.resend.dailyCap, c.resend.monthlyCap]).toEqual([100, 3000]);
    expect(c.llm.requestsPerDay).toBe(FREE_CEILINGS.llmRequestsPerDay);
  });
  it("une clé seule n'active rien : il faut l'interrupteur explicite ET les prérequis", () => {
    const key = "k".repeat(20);
    expect(loadIntegrationsConfig({ HUNTER_API_KEY: key }).hunter.enabled).toBe(false);
    expect(loadIntegrationsConfig({ HUNTER_API_KEY: key, HUNTER_ENABLED: "true" }).hunter.enabled).toBe(true);
    expect(loadIntegrationsConfig({ ASSISTANT_LLM_PROVIDER: "groq", ASSISTANT_LLM_API_KEY: key, ASSISTANT_LLM_ENABLED: "true" }).llm.enabled).toBe(false); // modèle manquant
    expect(loadIntegrationsConfig({ ASSISTANT_LLM_PROVIDER: "groq", ASSISTANT_LLM_API_KEY: key, ASSISTANT_LLM_MODEL: "m", ASSISTANT_LLM_ENABLED: "true" }).llm.enabled).toBe(true);
    const r = loadIntegrationsConfig({ EMAIL_PROVIDER: "resend", RESEND_API_KEY: key, EMAIL_SENDING_ENABLED: "true" });
    expect(r.resend.enabled).toBe(false); // adresses d'expédition, de réponse et postale manquantes
    expect(r.resend.missing).toEqual(expect.arrayContaining(["EMAIL_FROM_ADDRESS", "EMAIL_REPLY_TO", "OUTREACH_POSTAL_ADDRESS"]));
  });
  it("toutes les règles de quota existent pour chaque service", () => {
    const services = new Set(quotaRules(loadIntegrationsConfig({}), 20).map((r) => r.service));
    expect([...services].sort()).toEqual(["hunter.credits", "llm.requests", "llm.tokens", "overpass.requests", "resend.emails"]);
  });
});

describe("compteur persistant (journal d'événements) et cache de requêtes", () => {
  let db: TestDb;
  beforeEach(async () => { db = await newTestDb(); });
  afterEach(async () => db.close());

  it("le rôle de prospection enregistre et lit la consommation sans migration ; le plafond tient", async () => {
    const reader = prospecting(db);
    const g = new QuotaGuard(new EventsQuotaLedger(reader), [{ service: "overpass.requests", period: "day", limit: 2, label: "Overpass" }]);
    await g.reserve("overpass.requests"); await g.reserve("overpass.requests");
    await expect(g.reserve("overpass.requests")).rejects.toBeInstanceOf(QuotaExhaustedError);
    expect((await g.usage())[0]).toMatchObject({ used: 2, limit: 2 });
    const ev = (await db.query<{ data: unknown }>("select data from agency.events where type = 'quota.use'")).rows;
    expect(ev).toHaveLength(2);
    expect(JSON.stringify(ev)).not.toMatch(/@|\+\d{6}/); // compteurs seulement
  });

  it("cache : une requête récente est reconnue, une ancienne ne l'est plus", async () => {
    const cache = new EventsQueryCache(prospecting(db));
    expect(await cache.recent("k", 60_000)).toBeNull();
    await cache.mark("k", "openstreetmap", 12);
    expect(await cache.recent("k", 60_000)).toBe(12);
    expect(await cache.recent("autre", 60_000)).toBeNull();
    await new Promise((r) => setTimeout(r, 15));
    expect(await cache.recent("k", 1)).toBeNull(); // plus « fraîche » après son délai
  });
});

describe("quotas par portée, fournisseur, historique, coût estimé et budget (prêt pour client / utilisateur / abonnement)", () => {
  const rules = [
    { service: "x", period: "month" as const, limit: 100, label: "appels X", provider: "fournisseur-x", unitCostMicros: 2000 },
    { service: "x", period: "month" as const, limit: 3, label: "appels X (client 1)", scope: "client:1", provider: "fournisseur-x", unitCostMicros: 2000 },
  ];
  it("une portée client a son propre plafond sans bloquer les autres ; chaque consommation compte aussi au niveau global", async () => {
    const ledger = new MemoryQuotaLedger();
    const g = new QuotaGuard(ledger, rules);
    for (let i = 0; i < 3; i++) await g.reserve("x", 1, { scopes: [scopeOf.client("1")] });
    await expect(g.reserve("x", 1, { scopes: [scopeOf.client("1")] })).rejects.toThrow(/\[client:1\]/);
    await expect(g.reserve("x", 1, { scopes: [scopeOf.client("2")] })).resolves.toBeUndefined(); // autre client : aucune règle propre, seul le global s'applique
    expect(await ledger.used("x", new Date(0), "global")).toBe(4);
    expect(await ledger.used("x", new Date(0), "client:1")).toBe(3);
  });
  it("coût estimé et fournisseur enregistrés ; historique par jour ; budget estimé = blocage automatique", async () => {
    const ledger = new MemoryQuotaLedger();
    const g = new QuotaGuard(ledger, [{ service: "p", period: "month", limit: 1000, label: "appels payants (simulation)", provider: "p", unitCostMicros: 10_000, budgetMicros: 50_000 }]);
    for (let i = 0; i < 5; i++) await g.reserve("p"); // 5 × 0,01 $ = 0,05 $
    const e = await g.reserve("p").catch((x) => x as Error);
    expect(e).toBeInstanceOf(QuotaExhaustedError);
    expect((e as Error).message).toMatch(/budget estimé.*0\.05\/0\.05 \$/);
    const h = await g.history(new Date(0));
    expect(h).toEqual([{ day: new Date().toISOString().slice(0, 10), service: "p", scope: "global", provider: "p", units: 5, costMicros: 50_000 }]);
  });
  it("même chose avec le journal persistant (base locale) : portée, fournisseur, coût et historique", async () => {
    const db = await newTestDb();
    try {
      const reader = prospecting(db);
      const g = new QuotaGuard(new EventsQuotaLedger(reader), rules);
      await g.reserve("x", 2, { scopes: [scopeOf.client("1")] });
      await g.reserve("x", 1);
      const h = await g.history(new Date(0));
      expect(h.map((r) => [r.scope, r.units, r.costMicros, r.provider]).sort()).toEqual([["client:1", 2, 4000, "fournisseur-x"], ["global", 3, 6000, "fournisseur-x"]].sort());
      expect(await g.history(new Date(0), "client:1")).toHaveLength(1);
      // anciennes lignes sans portée = global
      await db.query("select agency.log_event('quota.use', null, '{\"service\":\"x\",\"units\":4}'::jsonb)");
      expect(await new EventsQuotaLedger(reader).used("x", new Date(0))).toBe(7);
    } finally { await db.close(); }
  });
});
