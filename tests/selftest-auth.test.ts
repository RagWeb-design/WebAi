import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GATE_HEADER } from "@/core/access";
import { generateKeyPairSync } from "node:crypto";
import { SELFTEST_PATH, resetSelftestReplayCache, selftestSign, selftestState, verifySelftest } from "@/core/selftest-auth";
import { proxy } from "@/proxy";

/** Route d'auto-test OpenStreetMap : conditions d'ouverture, signature, proxy. TESTS SIMULÉS (aucun réseau). */
const pair = () => { const k = generateKeyPairSync("ed25519"); return { pub: k.publicKey.export({ format: "der", type: "spki" }).toString("base64"), priv: k.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64") }; };
const KEYS = pair();
const OTHER = pair();
const NOW = 1_800_000_000;
const inHours = (h: number) => new Date((NOW + h * 3600) * 1000).toISOString();
const ENV = { VERCEL_ENV: "preview", SELFTEST_ENABLED: "true", SELFTEST_PUBLIC_KEY: KEYS.pub, SELFTEST_EXPIRES_AT: inHours(2) };
const sig = (ts = NOW, step = "search", n = "1", priv = KEYS.priv) => selftestSign(priv, String(ts), step, n);
const verify = (over: Partial<Parameters<typeof verifySelftest>[0]> = {}) =>
  verifySelftest({ env: ENV, method: "GET", path: SELFTEST_PATH, step: "search", n: "1", timestamp: String(NOW), signature: sig(), nowSeconds: NOW, ...over });
beforeEach(() => resetSelftestReplayCache());

describe("conditions d'ouverture : Preview seulement, interrupteur, secret, expiration", () => {
  it("ouverte uniquement si TOUT est réuni", () => {
    expect(selftestState(ENV, NOW * 1000)).toMatchObject({ ok: true });
  });
  it("JAMAIS en Production ni en développement ni hors Vercel (même avec le bon secret et l'interrupteur)", () => {
    for (const v of ["production", "development", undefined, "", "Preview"]) expect(selftestState({ ...ENV, VERCEL_ENV: v }, NOW * 1000)).toEqual({ ok: false, reason: "not_preview" });
    expect(verify({ env: { ...ENV, VERCEL_ENV: "production" } })).toBe("disabled");
  });
  it("fermée par défaut : interrupteur absent ou faux, clé publique absente ou invalide", () => {
    expect(selftestState({ VERCEL_ENV: "preview" }, NOW * 1000).ok).toBe(false);
    expect(selftestState({ ...ENV, SELFTEST_ENABLED: "false" }, NOW * 1000)).toEqual({ ok: false, reason: "disabled" });
    expect(selftestState({ ...ENV, SELFTEST_PUBLIC_KEY: "pas-une-cle" }, NOW * 1000)).toEqual({ ok: false, reason: "not_configured" });
    expect(selftestState({ ...ENV, SELFTEST_PUBLIC_KEY: undefined }, NOW * 1000).ok).toBe(false);
    // une clé qui n'est pas Ed25519 (RSA) est refusée
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "der", type: "spki" }).toString("base64");
    expect(selftestState({ ...ENV, SELFTEST_PUBLIC_KEY: rsa }, NOW * 1000).ok).toBe(false);
  });
  it("EXPIRATION automatique : date passée refusée ; date lointaine (> 12 h) refusée ; date invalide refusée", () => {
    expect(selftestState({ ...ENV, SELFTEST_EXPIRES_AT: inHours(-1) }, NOW * 1000)).toEqual({ ok: false, reason: "expired" });
    expect(selftestState({ ...ENV, SELFTEST_EXPIRES_AT: inHours(13) }, NOW * 1000)).toEqual({ ok: false, reason: "horizon" });
    expect(selftestState({ ...ENV, SELFTEST_EXPIRES_AT: "pas une date" }, NOW * 1000).ok).toBe(false);
    expect(selftestState({ ...ENV, SELFTEST_EXPIRES_AT: undefined }, NOW * 1000).ok).toBe(false);
    expect(verify({ nowSeconds: NOW + 3 * 3600, timestamp: String(NOW + 3 * 3600), signature: sig(NOW + 3 * 3600) })).toBe("disabled"); // 3 h plus tard : expiré
  });
});

describe("signature : liée à l'étape, au numéro, à l'horodatage ; usage unique ; fenêtre de 120 s", () => {
  it("accepte une signature valide, une seule fois dans l'instance (proxy)", () => {
    expect(verify({ remember: true })).toBe("ok");
    expect(verify({ remember: true })).toBe("replayed");
    expect(verify()).toBe("ok"); // contrôle sans mémoire (route) : l'usage unique est alors garanti en base
  });
  it("refuse toute modification de l'étape, du numéro, de l'horodatage, un autre secret, une signature mal formée", () => {
    expect(verify({ step: "cache" })).toBe("bad_signature");
    expect(verify({ n: "2" })).toBe("bad_signature");
    expect(verify({ timestamp: String(NOW + 1) })).toBe("bad_signature");
    expect(verify({ signature: sig(NOW, "search", "1", OTHER.priv) })).toBe("bad_signature");
    expect(verify({ signature: "xyz" })).toBe("bad_request");
    expect(verify({ signature: "0".repeat(64) })).toBe("bad_request"); // ancienne longueur HMAC : refusée
    expect(verify({ signature: null })).toBe("bad_request");
    expect(verify({ step: "supprimer-tout", signature: sig(NOW, "supprimer-tout") })).toBe("bad_request");
  });
  it("seulement en GET et seulement sur ce chemin", () => {
    expect(verify({ method: "POST" })).toBe("bad_request");
    expect(verify({ path: "/sales" })).toBe("bad_request");
  });
  it("fenêtre ±120 s", () => {
    expect(verify({ timestamp: String(NOW - 121), signature: sig(NOW - 121) })).toBe("expired");
    expect(verify({ timestamp: String(NOW + 121), signature: sig(NOW + 121) })).toBe("expired");
    expect(verify({ timestamp: String(NOW - 119), signature: sig(NOW - 119) })).toBe("ok");
  });
});

describe("proxy.ts : la signature n'ouvre QUE ce chemin ; la garde générale reste intacte", () => {
  const GATE = { APP_ACCESS_USER: "agence", APP_ACCESS_PASSWORD: "un-mot-de-passe-de-recette-long" };
  const basic = `Basic ${Buffer.from(`${GATE.APP_ACCESS_USER}:${GATE.APP_ACCESS_PASSWORD}`).toString("base64")}`;
  const stubAll = (extra: Record<string, string> = {}) => {
    vi.stubEnv("NODE_ENV", "production");
    for (const [k, v] of Object.entries({ ...GATE, ...ENV, ...extra })) vi.stubEnv(k, v);
  };
  afterEach(() => vi.unstubAllEnvs());
  const now = () => Math.floor(Date.now() / 1000);
  const url = (path = SELFTEST_PATH, over: { step?: string; n?: string; ts?: number; sig?: string } = {}, priv = KEYS.priv) => {
    const ts = over.ts ?? now();
    const step = over.step ?? "search"; const n = over.n ?? "1";
    return `http://localhost${path}?step=${step}&n=${n}&ts=${ts}&sig=${over.sig ?? selftestSign(priv, String(ts), step, n)}`;
  };
  const withWindow = (extra: Record<string, string> = {}) => stubAll({ SELFTEST_EXPIRES_AT: new Date(Date.now() + 2 * 3600_000).toISOString(), ...extra });

  it("signature valide sur le chemin d'auto-test : passage avec le jeton interne ; rejeu refusé ; la signature d'un autre chemin ne sert à rien", () => {
    withWindow();
    const r = proxy(new NextRequest(url()));
    expect(r.status).toBe(200);
    expect(r.headers.get("x-middleware-request-" + GATE_HEADER)).toBeTruthy();
    const same = url(SELFTEST_PATH, { n: "2" });
    expect(proxy(new NextRequest(same)).status).toBe(200);
    expect(proxy(new NextRequest(same)).status).toBe(401); // rejeu de la même signature
    // la même requête signée, sur une AUTRE route : garde générale, 401
    const sp = new URL(url()).search;
    expect(proxy(new NextRequest(`http://localhost/sales${sp}`)).status).toBe(401);
    expect(proxy(new NextRequest(`http://localhost/api/worker/tick${sp}`)).status).toBe(401);
    expect(proxy(new NextRequest(`http://localhost/configuration${sp}`)).status).toBe(401);
  });

  it("signature fausse ou périmée : 401 ; sans signature : garde Basic habituelle (le mot de passe fonctionne toujours, rien n'est affaibli)", () => {
    withWindow();
    expect(proxy(new NextRequest(url(SELFTEST_PATH, { sig: "0".repeat(128) }))).status).toBe(401);
    expect(proxy(new NextRequest(url(SELFTEST_PATH, { ts: now() - 600 }))).status).toBe(401);
    expect(proxy(new NextRequest(url(SELFTEST_PATH, {}, OTHER.priv))).status).toBe(401);
    expect(proxy(new NextRequest(`http://localhost${SELFTEST_PATH}`)).status).toBe(401);
    expect(proxy(new NextRequest("http://localhost/sales", { headers: { authorization: basic } })).status).toBe(200);
    expect(proxy(new NextRequest("http://localhost/sales")).status).toBe(401);
  });

  it("hors conditions (Production, interrupteur coupé, expiré) : la signature n'ouvre RIEN, le chemin retombe sur la garde Basic", () => {
    const cases: Record<string, string>[] = [{ VERCEL_ENV: "production" }, { SELFTEST_ENABLED: "false" }, { SELFTEST_EXPIRES_AT: new Date(Date.now() - 1000).toISOString() }];
    for (const extra of cases) {
      vi.unstubAllEnvs();
      withWindow(extra);
      expect(proxy(new NextRequest(url())).status, JSON.stringify(extra)).toBe(401);
      expect(proxy(new NextRequest(url(), { headers: { authorization: basic } })).status).toBe(200); // la garde habituelle reste la seule porte
    }
  });
});
