import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GATE_HEADER, MIN_PASSWORD_LENGTH, checkBasicAuth, gateIsValid, gateToken, readAccessConfig } from "@/core/access";
import { proxy } from "@/proxy";
import { resetTickReplayCache, tickSignature } from "@/core/tick-auth";
import { foreignPublicTables, foreignSchemas, parseTarget, targetRefusals } from "@/db/remote-guard";

const cfg = { user: "agence", password: "un-mot-de-passe-de-recette-long" };
const basic = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString("base64")}`;

describe("Protection d'accès temporaire", () => {
  it("refuse une configuration absente, un utilisateur trop court ou un mot de passe faible", () => {
    expect(readAccessConfig({})).toBeNull();
    expect(readAccessConfig({ APP_ACCESS_USER: "ab", APP_ACCESS_PASSWORD: cfg.password })).toBeNull();
    expect(readAccessConfig({ APP_ACCESS_USER: "agence", APP_ACCESS_PASSWORD: "x".repeat(MIN_PASSWORD_LENGTH - 1) })).toBeNull();
    expect(readAccessConfig({ APP_ACCESS_USER: " agence ", APP_ACCESS_PASSWORD: cfg.password })).toEqual(cfg);
  });
  it("Basic auth : seuls les bons identifiants passent ; tout l'extérieur est refusé", () => {
    expect(checkBasicAuth(basic(cfg.user, cfg.password), cfg)).toBe(true);
    expect(checkBasicAuth(basic(cfg.user, "mauvais"), cfg)).toBe(false);
    expect(checkBasicAuth(basic("autre", cfg.password), cfg)).toBe(false);
    expect(checkBasicAuth(null, cfg)).toBe(false);
    expect(checkBasicAuth("Bearer abc", cfg)).toBe(false);
    expect(checkBasicAuth("Basic !!!pas-du-base64", cfg)).toBe(false);
    expect(checkBasicAuth(`Basic ${Buffer.from("sans-deux-points").toString("base64")}`, cfg)).toBe(false);
    expect(checkBasicAuth(basic(cfg.user, `${cfg.password}x`), cfg)).toBe(false);
  });
  it("le mot de passe peut contenir « : »", () => {
    const c = { user: "agence", password: "a:b:c-un-long-mot-de-passe" };
    expect(checkBasicAuth(basic(c.user, c.password), c)).toBe(true);
  });
  it("jeton de passage : dérivé, stable, lié aux identifiants, jamais égal au mot de passe", () => {
    const t = gateToken(cfg);
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(t).toBe(gateToken(cfg));
    expect(t).not.toContain(cfg.password);
    expect(gateToken({ ...cfg, password: `${cfg.password}!` })).not.toBe(t);
    expect(gateIsValid(t, cfg)).toBe(true);
    expect(gateIsValid("0".repeat(64), cfg)).toBe(false);
    expect(gateIsValid(null, cfg)).toBe(false);
    expect(gateIsValid(t, null)).toBe(false);
  });
});

describe("proxy.ts : garde de toute l'application", () => {
  afterEach(() => vi.unstubAllEnvs());
  const req = (headers: Record<string, string> = {}) => new NextRequest("http://localhost/sales", { headers });
  const stub = (nodeEnv: string, withCfg: boolean) => {
    vi.stubEnv("NODE_ENV", nodeEnv);
    vi.stubEnv("APP_ACCESS_USER", withCfg ? cfg.user : "");
    vi.stubEnv("APP_ACCESS_PASSWORD", withCfg ? cfg.password : "");
  };
  it("production sans configuration : 503 (fermé par défaut), même avec des identifiants", () => {
    stub("production", false);
    expect(proxy(req()).status).toBe(503);
    expect(proxy(req({ authorization: basic(cfg.user, cfg.password) })).status).toBe(503);
  });
  it("configuré : 401 sans identifiants ou avec de mauvais identifiants, avec www-authenticate", () => {
    stub("production", true);
    const r = proxy(req());
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toMatch(/^Basic/);
    expect(r.headers.get("x-robots-tag")).toContain("noindex");
    expect(proxy(req({ authorization: basic(cfg.user, "faux") })).status).toBe(401);
  });
  it("identifiants valides : la requête passe avec le jeton ; un en-tête forgé par le client est ignoré", () => {
    stub("production", true);
    const ok = proxy(req({ authorization: basic(cfg.user, cfg.password), [GATE_HEADER]: "forge" }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("x-middleware-request-x-agency-gate")).toBe(gateToken(cfg));
  });
  it("route de traitement planifié : signature HMAC dédiée, jamais le mot de passe d'accès ; la signature n'ouvre aucune autre route", () => {
    stub("production", true);
    const secret = "s".repeat(40);
    vi.stubEnv("WORKER_TICK_SECRET", secret);
    resetTickReplayCache();
    const now = String(Math.floor(Date.now() / 1000));
    const tick = (headers: Record<string, string> = {}, method = "POST", path = "/api/worker/tick") => new NextRequest(`http://localhost${path}`, { method, headers });
    const signed = (ts = now, sec = secret, path = "/api/worker/tick") => ({ "x-tick-timestamp": ts, "x-tick-signature": tickSignature(sec, ts, "POST", path) });
    expect(proxy(tick()).status).toBe(401);                                                                  // rien
    expect(proxy(tick({ authorization: basic(cfg.user, cfg.password) })).status).toBe(401);                   // le mot de passe d'accès n'ouvre PAS cette route
    expect(proxy(tick({ [GATE_HEADER]: gateToken(cfg) })).status).toBe(401);                                  // en-tête forgé
    expect(proxy(tick(signed(now, "x".repeat(40)))).status).toBe(401);                                        // mauvais secret
    expect(proxy(tick(signed(String(Number(now) - 600)))).status).toBe(401);                                  // horodatage hors fenêtre
    expect(proxy(tick(signed(), "GET")).status).toBe(401);                                                    // seulement POST
    const ok = proxy(tick(signed()));
    expect(ok.status).toBe(200);                                                                              // signature valide : passe, avec le jeton interne
    expect(proxy(tick(signed())).status).toBe(401);                                                           // la même signature n'est pas rejouable
    // une signature valide pour le chemin du tick n'ouvre aucune autre route
    const other = new NextRequest("http://localhost/sales", { method: "POST", headers: signed() });
    expect(proxy(other).status).toBe(401);
    vi.stubEnv("WORKER_TICK_SECRET", "court");                                                                // secret trop court : route fermée
    expect(proxy(tick(signed(now, "court"))).status).toBe(401);
  });
  it("un en-tête forgé sans identifiants valides ne donne rien", () => {
    stub("production", true);
    expect(proxy(req({ [GATE_HEADER]: gateToken(cfg) })).status).toBe(401);
  });
  it("développement sans configuration : ouvert, mais l'en-tête forgé est retiré", () => {
    stub("development", false);
    const r = proxy(req({ [GATE_HEADER]: "forge" }));
    expect(r.status).toBe(200);
    expect(r.headers.get("x-middleware-request-x-agency-gate")).toBeNull();
  });
});

describe("Garde-fou de base distante", () => {
  const ref = "abcdefghijklmnopqrst";
  const other = "zzzzzzzzzzzzzzzzzzzz";
  const direct = `postgresql://postgres:pw@db.${ref}.supabase.co:5432/postgres`;
  const pooled = `postgresql://postgres.${ref}:pw@aws-0-eu-west-3.pooler.supabase.com:6543/postgres`;
  const g = (connectionString: string, over: Partial<{ expectedRef: string; forbiddenRefs: string[]; confirm: string }> = {}) =>
    targetRefusals({ connectionString, expectedRef: ref, forbiddenRefs: [], confirm: `I-CONFIRM-${ref}`, ...over });

  it("identifie le projet par l'hôte direct ou par l'utilisateur du pooler", () => {
    expect(parseTarget(direct).projectRef).toBe(ref);
    expect(parseTarget(pooled).projectRef).toBe(ref);
    expect(parseTarget("postgresql://u:p@example.com/x").projectRef).toBeNull();
  });
  it("accepte la cible attendue, confirmée", () => {
    expect(g(direct)).toEqual([]);
    expect(g(pooled)).toEqual([]);
  });
  it("refuse un autre projet, un projet interdit, une confirmation absente, une référence absente", () => {
    expect(g(direct, { expectedRef: other, confirm: `I-CONFIRM-${other}` }).join(" ")).toMatch(/pas «/);
    expect(g(direct, { forbiddenRefs: [ref] }).join(" ")).toMatch(/INTERDITS/);
    expect(g(direct, { confirm: undefined }).join(" ")).toMatch(/Confirmation absente/);
    expect(g(direct, { confirm: "oui" }).join(" ")).toMatch(/Confirmation absente/);
    expect(g(direct, { expectedRef: undefined }).join(" ")).toMatch(/project-ref/);
    expect(g("postgresql://u:p@example.com/x").join(" ")).toMatch(/référence introuvable/);
  });
  it("la base locale de recette n'est pas soumise au garde-fou", () => {
    expect(g("postgresql://u:p@127.0.0.1:5432/x", { expectedRef: undefined, confirm: undefined })).toEqual([]);
  });
  it("détecte les schémas et tables étrangers (base non neuve)", () => {
    expect(foreignSchemas(["public", "auth", "agency", "pg_temp_1", "health", "patients"])).toEqual(["health", "patients"]);
    expect(foreignSchemas(["public", "auth", "storage", "extensions"])).toEqual([]);
    expect(foreignPublicTables(["_agency_migrations", "patients"])).toEqual(["patients"]);
    expect(foreignPublicTables(["_agency_migrations"])).toEqual([]);
  });
});
