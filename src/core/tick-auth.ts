import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Authentification de l'appel planifié (pg_cron → POST /api/worker/tick) par signature HMAC-SHA256, SANS réutiliser le mot de passe d'accès.
 *  - le secret technique `WORKER_TICK_SECRET` (≥ 32 caractères) n'ouvre QUE cette route et seulement en POST ; il ne donne aucun accès aux pages ;
 *  - la signature couvre l'horodatage, la méthode et le chemin : une signature volée ne sert ni ailleurs ni avec un autre horodatage ;
 *  - anti-rejeu : horodatage accepté dans une fenêtre de ±120 s, et une signature déjà vue n'est pas acceptée deux fois (par instance : l'effet d'un rejeu
 *    resterait de toute façon limité à une passe de plus sur la file, sans donnée en entrée ni en sortie).
 */
export const TICK_PATH = "/api/worker/tick";
export const TICK_HEADER_TIMESTAMP = "x-tick-timestamp";
export const TICK_HEADER_SIGNATURE = "x-tick-signature";
export const TICK_WINDOW_SECONDS = 120;
export const MIN_TICK_SECRET_LENGTH = 32;

export function tickSignature(secret: string, timestamp: string, method: string, path: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${method.toUpperCase()}.${path}`).digest("hex");
}

/** Comparaison en temps constant, sans mémoire d'état (contrôle de la route elle-même). */
export function signatureMatches(secret: string, timestamp: string, signature: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(signature)) return false;
  return timingSafeEqual(Buffer.from(tickSignature(secret, timestamp, "POST", TICK_PATH), "hex"), Buffer.from(signature, "hex"));
}

export type TickVerdict = "ok" | "not_configured" | "bad_request" | "expired" | "bad_signature" | "replayed";

const seen = new Map<string, number>(); // signature → expiration (s) ; par instance

export function verifyTick(opts: { secret: string | undefined; timestamp: string | null; signature: string | null; method: string; path: string; nowSeconds?: number }): TickVerdict {
  const { secret, timestamp, signature } = opts;
  if (!secret || secret.length < MIN_TICK_SECRET_LENGTH) return "not_configured";
  if (opts.method.toUpperCase() !== "POST" || opts.path !== TICK_PATH) return "bad_request";
  if (!timestamp || !/^\d{10}$/.test(timestamp) || !signature || !/^[0-9a-f]{64}$/.test(signature)) return "bad_request";
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > TICK_WINDOW_SECONDS) return "expired";
  const expected = Buffer.from(tickSignature(secret, timestamp, opts.method, opts.path), "hex");
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return "bad_signature";
  for (const [k, exp] of seen) if (exp < now) seen.delete(k);
  if (seen.has(signature)) return "replayed";
  seen.set(signature, now + 2 * TICK_WINDOW_SECONDS);
  return "ok";
}

/** Pour les tests : oublie les signatures déjà vues. */
export function resetTickReplayCache(): void { seen.clear(); }
