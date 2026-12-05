import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadIntegrationsConfig } from "@/integrations/config";
import { testHunterConnection, testLlmConnection } from "@/integrations/diagnostics";
import { insertBusiness, newTestDb, type TestDb } from "./helpers/db";
import { fakeFetch, reply } from "./helpers/fake-http";

/** TESTS SIMULÉS : faux `fetch`, base locale. Aucune clé réelle, aucun appel réseau. */
const h = vi.hoisted(() => ({ db: null as unknown, adminId: "" }));
vi.mock("@/db/app-db", () => ({ getAppDb: async () => ({ db: h.db, adminUserId: h.adminId }) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`NEXT_REDIRECT ${url}`); } }));
import { testConnection } from "@/app/configuration/actions";

const KEY = "SECRETKEY_0123456789_abcdef";
const realFetch = globalThis.fetch;
let db: TestDb;
const calls: { url: string; headers: Record<string, string> }[] = [];
let status = 200;

beforeEach(async () => {
  db = await newTestDb(); h.db = db; h.adminId = db.adminId; calls.length = 0; status = 200;
  globalThis.fetch = (async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, headers: init.headers });
    if (status !== 200) return reply(status);
    if (url.includes("groq")) return reply(200, { data: [{ id: "modele-b" }, { id: "modele-a" }] });
    return reply(200, { data: { reset_date: "2027-01-01", requests: { credits: { used: 12, available: 38 } } } });
  }) as unknown as typeof fetch;
});
afterEach(async () => { globalThis.fetch = realFetch; vi.unstubAllEnvs(); await db.close(); });

const run = async (service: string): Promise<URL> => {
  const fd = new FormData(); fd.set("service", service);
  const e = await testConnection(fd).then(() => null, (x: Error) => x);
  expect(e?.message).toMatch(/^NEXT_REDIRECT /);
  return new URL(e!.message.replace("NEXT_REDIRECT ", ""), "http://local");
};

describe("diagnostics purs", () => {
  it("Groq : liste triée des modèles ; clé en en-tête seulement ; erreurs sans la clé", async () => {
    const cfg = loadIntegrationsConfig({ ASSISTANT_LLM_PROVIDER: "groq", ASSISTANT_LLM_API_KEY: KEY }).llm;
    const ok = fakeFetch(() => reply(200, { data: [{ id: "z" }, { id: "a" }] }));
    expect(await testLlmConnection(cfg, ok.fetch)).toEqual({ ok: true, models: ["a", "z"] });
    expect(ok.calls[0]!.url).toBe("https://api.groq.com/openai/v1/models");
    expect(ok.calls[0]!.headers["authorization"]).toBe(`Bearer ${KEY}`);
    const bad = fakeFetch(() => reply(401, { error: KEY }));
    const r = await testLlmConnection(cfg, bad.fetch);
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/clé refusée/) });
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect(await testLlmConnection(loadIntegrationsConfig({}).llm)).toMatchObject({ ok: false, error: expect.stringMatching(/Clé absente/) });
  });
  it("Hunter : compteur de crédits lu ; clé absente refusée sans appel", async () => {
    const cfg = loadIntegrationsConfig({ HUNTER_API_KEY: KEY }).hunter;
    const f = fakeFetch(() => reply(200, { data: { requests: { credits: { used: 3, available: 47 } } } }));
    expect(await testHunterConnection(cfg, f.fetch)).toEqual({ ok: true, used: 3, available: 47 });
    expect(f.calls.map((c) => new URL(c.url).pathname)).toEqual(["/v2/account"]);
    expect(await testHunterConnection(loadIntegrationsConfig({}).hunter, f.fetch)).toMatchObject({ ok: false });
    expect(f.calls).toHaveLength(1);
  });
});

describe("action « Tester la connexion » (bouton de /configuration)", () => {
  it("Groq : modèles affichés pour choisir ASSISTANT_LLM_MODEL ; la clé n'apparaît nulle part ; 1 requête comptée (prudence)", async () => {
    vi.stubEnv("ASSISTANT_LLM_PROVIDER", "groq"); vi.stubEnv("ASSISTANT_LLM_API_KEY", KEY);
    const url = await run("groq");
    expect(url.pathname).toBe("/configuration");
    expect(url.searchParams.get("ok")).toMatch(/Connexion Groq valide.*modele-a, modele-b/);
    expect(url.toString()).not.toContain(KEY);
    expect(calls.map((c) => c.url)).toEqual(["https://api.groq.com/openai/v1/models"]);
    expect((await db.query<{ data: { service: string; units: number } }>("select data from agency.events where type = 'quota.use'")).rows.map((r) => [r.data.service, r.data.units])).toEqual([["llm.requests", 1]]);
  });

  it("Groq avec une mauvaise clé : message clair, aucune clé affichée", async () => {
    vi.stubEnv("ASSISTANT_LLM_PROVIDER", "groq"); vi.stubEnv("ASSISTANT_LLM_API_KEY", KEY);
    status = 401;
    const url = await run("groq");
    expect(url.searchParams.get("error")).toMatch(/clé refusée/);
    expect(url.toString()).not.toContain(KEY);
  });

  it("Hunter : crédits lus (aucun crédit consommé) ; fonctionne AVANT l'interrupteur HUNTER_ENABLED", async () => {
    vi.stubEnv("HUNTER_API_KEY", KEY);
    const url = await run("hunter");
    expect(url.searchParams.get("ok")).toMatch(/12 crédit\(s\) utilisé\(s\), 38 disponible\(s\).*2027-01-01.*Aucun crédit consommé/);
    expect(url.toString()).not.toContain(KEY);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(["/v2/account"]);
    expect(Number((await db.query<{ n: string }>("select count(*) n from agency.events where type = 'quota.use'")).rows[0]!.n)).toBe(0);
  });

  it("clé absente : refus sans appel ; double clic : délai de 15 s ; service inconnu : refusé", async () => {
    const none = await run("hunter");
    expect(none.searchParams.get("error")).toMatch(/Clé absente/);
    expect(calls).toHaveLength(0);
    vi.stubEnv("HUNTER_API_KEY", KEY);
    const second = await run("hunter");
    expect(second.searchParams.get("error")).toMatch(/patientez 15 secondes/);
    expect(calls).toHaveLength(0);
    expect((await run("autre")).searchParams.get("error")).toMatch(/invalide/i);
  });

  it("quota du modèle atteint : le test Groq est bloqué avant l'appel", async () => {
    vi.stubEnv("ASSISTANT_LLM_PROVIDER", "groq"); vi.stubEnv("ASSISTANT_LLM_API_KEY", KEY); vi.stubEnv("ASSISTANT_LLM_DAILY_REQUESTS", "1");
    await db.query("select agency.log_event('quota.use', null, '{\"service\":\"llm.requests\",\"units\":1}'::jsonb)");
    const url = await run("groq");
    expect(url.searchParams.get("error")).toMatch(/Quota gratuit atteint/);
    expect(calls).toHaveLength(0);
  });
});
void insertBusiness;
