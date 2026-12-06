import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { keyFingerprint, keySha256, loadIntegrationsConfig, revokedKeyHashes } from "@/integrations/config";
import { testHunterConnection, testLlmConnection } from "@/integrations/diagnostics";
import { evaluateReadiness } from "@/workspace/readiness";
import { fakeFetch, reply } from "./helpers/fake-http";

/** Rotation de clé : une clé RÉVOQUÉE n'est jamais utilisée, même posée par erreur ; l'empreinte permet de vérifier la clé active sans la révéler. */
const OLD = "gsk_ANCIENNE_CLE_COMPROMISE_0123456789";
const NEW = "gsk_NOUVELLE_CLE_ABCDEFGHIJ_9876543210";
const base = { ASSISTANT_LLM_PROVIDER: "groq", ASSISTANT_LLM_MODEL: "m", ASSISTANT_LLM_ENABLED: "true", HUNTER_ENABLED: "true" };

describe("empreintes et clés révoquées", () => {
  it("empreinte courte stable (8 caractères), SHA-256 complet de 64 ; l'empreinte ne contient pas la clé", () => {
    expect(keyFingerprint(NEW)).toMatch(/^[0-9a-f]{8}$/);
    expect(keySha256(NEW)).toHaveLength(64);
    expect(keySha256(NEW).startsWith(keyFingerprint(NEW))).toBe(true);
    expect(keyFingerprint(NEW)).not.toBe(keyFingerprint(OLD));
    expect(JSON.stringify([keyFingerprint(NEW), keySha256(NEW)])).not.toContain("NOUVELLE");
  });
  it("liste de révocation : séparateurs variés, hachages invalides ignorés", () => {
    const h = keySha256(OLD);
    expect([...revokedKeyHashes({ REVOKED_API_KEY_SHA256: `${h}, pas-un-hash ; ${keySha256(NEW).toUpperCase()}` })]).toEqual([h, keySha256(NEW)]);
    expect(revokedKeyHashes({}).size).toBe(0);
  });
  it("une clé révoquée est REFUSÉE : service désactivé, aucune clé exposée à l'appelant, raison explicite", () => {
    const cfg = loadIntegrationsConfig({ ...base, ASSISTANT_LLM_API_KEY: OLD, HUNTER_API_KEY: OLD, REVOKED_API_KEY_SHA256: keySha256(OLD) });
    expect(cfg.llm).toMatchObject({ revoked: true, enabled: false, apiKeyPresent: true });
    expect(cfg.llm.apiKey).toBeUndefined();
    expect(cfg.llm.missing.join(" ")).toMatch(/RÉVOQUÉE/);
    expect(cfg.hunter).toMatchObject({ revoked: true, enabled: false });
    expect(cfg.hunter.apiKey).toBeUndefined();
  });
  it("la NOUVELLE clé fonctionne même quand l'ancienne est listée comme révoquée ; son empreinte est exposée", () => {
    const cfg = loadIntegrationsConfig({ ...base, ASSISTANT_LLM_API_KEY: NEW, REVOKED_API_KEY_SHA256: keySha256(OLD) });
    expect(cfg.llm).toMatchObject({ revoked: false, enabled: true, apiKey: NEW, fingerprint: keyFingerprint(NEW) });
  });
  it("les diagnostics refusent une clé révoquée SANS appel réseau", async () => {
    const f = fakeFetch(() => reply(200, {}));
    const cfg = loadIntegrationsConfig({ ...base, ASSISTANT_LLM_API_KEY: OLD, HUNTER_API_KEY: OLD, REVOKED_API_KEY_SHA256: keySha256(OLD) });
    expect(await testLlmConnection(cfg.llm, f.fetch)).toMatchObject({ ok: false, error: expect.stringMatching(/RÉVOQUÉE/) });
    expect(await testHunterConnection(cfg.hunter, f.fetch)).toMatchObject({ ok: false, error: expect.stringMatching(/RÉVOQUÉE/) });
    expect(f.calls).toHaveLength(0);
  });
  it("la page Configuration signale la clé révoquée et montre l'empreinte de la clé active, jamais la clé", () => {
    const items = (env: Record<string, string>) => evaluateReadiness(env).flatMap((s) => s.items);
    const revoked = items({ ...base, ASSISTANT_LLM_API_KEY: OLD, REVOKED_API_KEY_SHA256: keySha256(OLD) }).find((i) => i.id === "assistant_llm")!;
    expect(revoked.status).toBe("todo");
    expect(revoked.detail).toMatch(/CLÉ RÉVOQUÉE/);
    const active = items({ ...base, ASSISTANT_LLM_API_KEY: NEW }).find((i) => i.id === "assistant_llm")!;
    expect(active.detail).toContain(keyFingerprint(NEW));
    expect(JSON.stringify(items({ ...base, ASSISTANT_LLM_API_KEY: NEW, HUNTER_API_KEY: NEW }))).not.toContain("NOUVELLE_CLE");
  });
  it("script : la clé est lue sur l'entrée standard (jamais en argument) et n'est jamais réaffichée", () => {
    const out = execFileSync("npx", ["tsx", "scripts/key-fingerprint.ts"], { input: `${NEW}\n`, encoding: "utf8" });
    expect(out).toContain(keyFingerprint(NEW));
    expect(out).toContain(keySha256(NEW));
    expect(out).not.toContain("NOUVELLE");
  }, 60000);
});

describe("adresse de l'API Hunter : redéfinissable seulement en local", () => {
  const url = "http://localhost:4011/v2";
  it("acceptée hors Vercel et hors production, vers un faux serveur local uniquement", async () => {
    const { hunterBaseUrl } = await import("@/integrations/config");
    expect(hunterBaseUrl({ HUNTER_API_BASE_URL: url })).toBe(url);
    expect(hunterBaseUrl({ HUNTER_API_BASE_URL: "http://127.0.0.1:4011/v2" })).toBe("http://127.0.0.1:4011/v2");
  });
  it("REFUSÉE sur Vercel (Preview ou Production), en production, ou vers un hôte distant ou une adresse mal formée", async () => {
    const { hunterBaseUrl, loadIntegrationsConfig } = await import("@/integrations/config");
    expect(hunterBaseUrl({ HUNTER_API_BASE_URL: url, VERCEL_ENV: "preview" })).toBeUndefined();
    expect(hunterBaseUrl({ HUNTER_API_BASE_URL: url, VERCEL_ENV: "production" })).toBeUndefined();
    expect(hunterBaseUrl({ HUNTER_API_BASE_URL: url, NODE_ENV: "production" })).toBeUndefined();
    for (const bad of ["https://evil.example/v2", "http://evil.example:4011/v2", "http://localhost/v2", "http://localhost:4011/v3", "http://localhost:4011/v2/../x", "https://api.hunter.io/v2"]) expect(hunterBaseUrl({ HUNTER_API_BASE_URL: bad }), bad).toBeUndefined();
    expect(loadIntegrationsConfig({ HUNTER_API_BASE_URL: url, VERCEL_ENV: "preview", HUNTER_API_KEY: "k".repeat(20) }).hunter.baseUrl).toBeUndefined();
  });
});
