import { createPrivateKey, createPublicKey, sign as edSign, verify as edVerify, type KeyObject } from "node:crypto";

/**
 * AUTO-TEST TEMPORAIRE d'OpenStreetMap sur le PREVIEW (à supprimer après validation).
 *
 * Route unique `GET /api/selftest/osm`, authentifiée par signature ASYMÉTRIQUE Ed25519 : Vercel ne détient que la CLÉ PUBLIQUE (`SELFTEST_PUBLIC_KEY`, variable
 * « Sensitive »), la clé privée reste chez l'opérateur du test et ne transite jamais par une conversation ni par Vercel. Aucun mot de passe d'accès réutilisé,
 * aucun affaiblissement de la garde générale : la signature n'ouvre QUE ce chemin ; toute autre route, avec ou sans signature, reste derrière la garde.
 * Conditions cumulatives pour qu'elle réponde :
 *  1. déploiement Preview uniquement (`VERCEL_ENV === "preview"` : jamais Production, jamais développement) ;
 *  2. interrupteur explicite `SELFTEST_ENABLED=true` ;
 *  3. clé publique valide (Ed25519) ;
 *  4. expiration automatique : `SELFTEST_EXPIRES_AT` (date ISO) future ET à moins de 12 h (une date lointaine par erreur est refusée) ;
 *  5. signature valide de l'étape, du numéro et de l'horodatage (fenêtre ±120 s) ; une signature ne sert qu'une fois.
 * Sinon : le chemin se comporte comme n'importe quelle autre route (garde HTTP Basic).
 */
export const SELFTEST_PATH = "/api/selftest/osm";
export const SELFTEST_STEPS = ["search", "cache", "cap", "status", "net"] as const;
export type SelftestStep = (typeof SELFTEST_STEPS)[number];
export const SELFTEST_WINDOW_SECONDS = 120;
export const SELFTEST_MAX_HORIZON_SECONDS = 12 * 3600;

type Env = Record<string, string | undefined>;

const message = (timestamp: string, step: string, n: string): Buffer => Buffer.from(`v1|GET|${SELFTEST_PATH}|${step}|${n}|${timestamp}`);

/** Signature (128 caractères hexadécimaux) avec la clé PRIVÉE : utilisée seulement par l'opérateur du test (script de signature, tests), jamais par l'application. */
export function selftestSign(privateKeyDerBase64: string, timestamp: string, step: string, n: string): string {
  const key = createPrivateKey({ key: Buffer.from(privateKeyDerBase64, "base64"), format: "der", type: "pkcs8" });
  return edSign(null, message(timestamp, step, n), key).toString("hex");
}

/** Clé publique Ed25519 (DER SPKI en base64) ou `null` si absente ou invalide. */
export function readPublicKey(b64: string | undefined): KeyObject | null {
  if (!b64) return null;
  try {
    const k = createPublicKey({ key: Buffer.from(b64.trim(), "base64"), format: "der", type: "spki" });
    return k.asymmetricKeyType === "ed25519" ? k : null;
  } catch { return null; }
}

export type SelftestState = { ok: true; expiresAt: Date } | { ok: false; reason: "not_preview" | "disabled" | "not_configured" | "expired" | "horizon" };

/** La route est-elle ouverte à cet instant ? Toutes les conditions d'environnement, sans regarder la signature. */
export function selftestState(env: Env, nowMs: number = Date.now()): SelftestState {
  if (env["VERCEL_ENV"] !== "preview") return { ok: false, reason: "not_preview" };
  if ((env["SELFTEST_ENABLED"] ?? "").trim().toLowerCase() !== "true") return { ok: false, reason: "disabled" };
  if (!readPublicKey(env["SELFTEST_PUBLIC_KEY"])) return { ok: false, reason: "not_configured" };
  const exp = new Date(env["SELFTEST_EXPIRES_AT"] ?? "");
  if (Number.isNaN(exp.getTime())) return { ok: false, reason: "not_configured" };
  if (exp.getTime() <= nowMs) return { ok: false, reason: "expired" };
  if (exp.getTime() - nowMs > SELFTEST_MAX_HORIZON_SECONDS * 1000) return { ok: false, reason: "horizon" };
  return { ok: true, expiresAt: exp };
}

export type SelftestVerdict = "ok" | "disabled" | "bad_request" | "expired" | "bad_signature" | "replayed";

const seen = new Map<string, number>(); // signature → expiration (s) ; par instance (le contrôle définitif de « une seule fois » est en base, dans la route)

export function verifySelftest(opts: { env: Env; method: string; path: string; step: string | null; n: string | null; timestamp: string | null; signature: string | null; nowSeconds?: number; remember?: boolean }): SelftestVerdict {
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!selftestState(opts.env, now * 1000).ok) return "disabled";
  const { step, n, timestamp, signature } = opts;
  if (opts.method.toUpperCase() !== "GET" || opts.path !== SELFTEST_PATH) return "bad_request";
  if (!step || !(SELFTEST_STEPS as readonly string[]).includes(step) || !n || !/^[0-9]$/.test(n)) return "bad_request";
  if (!timestamp || !/^\d{10}$/.test(timestamp) || !signature || !/^[0-9a-f]{128}$/.test(signature)) return "bad_request";
  if (Math.abs(now - Number(timestamp)) > SELFTEST_WINDOW_SECONDS) return "expired";
  const pub = readPublicKey(opts.env["SELFTEST_PUBLIC_KEY"])!;
  if (!edVerify(null, message(timestamp, step, n), pub, Buffer.from(signature, "hex"))) return "bad_signature";
  if (opts.remember) {
    for (const [k, exp] of seen) if (exp < now) seen.delete(k);
    if (seen.has(signature)) return "replayed";
    seen.set(signature, now + 2 * SELFTEST_WINDOW_SECONDS);
  }
  return "ok";
}

export function resetSelftestReplayCache(): void { seen.clear(); }
