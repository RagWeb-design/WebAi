import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Protection d'accès TEMPORAIRE du tableau de bord (en attendant une vraie authentification).
 *
 * Fonctionne en deux couches, toutes deux FERMÉES par défaut en production :
 *  1. `src/proxy.ts` exige des identifiants (HTTP Basic) pour TOUTE requête, pages, actions serveur, routes et téléchargements compris ;
 *  2. `getAppDb()` refuse tout accès aux données si la requête n'a pas été validée par la couche 1 (jeton dérivé du mot de passe, injecté
 *     par le proxy dans un en-tête de requête que le client ne peut pas forger). Un oubli de configuration du proxy ne donne donc jamais accès aux données.
 * Ce n'est PAS une authentification d'utilisateurs : un seul secret partagé. À remplacer avant tout usage public.
 */
export const GATE_HEADER = "x-agency-gate";
export const MIN_PASSWORD_LENGTH = 20;

export interface AccessConfig { user: string; password: string }

/** Lit la configuration ; renvoie null si elle est absente ou faible (le serveur refuse alors toute requête). */
export function readAccessConfig(env: Record<string, string | undefined>): AccessConfig | null {
  const user = (env["APP_ACCESS_USER"] ?? "").trim();
  const password = env["APP_ACCESS_PASSWORD"] ?? "";
  if (user.length < 3 || password.length < MIN_PASSWORD_LENGTH) return null;
  return { user, password };
}

const sha = (s: string): Buffer => createHash("sha256").update(s).digest();
const safeEqual = (a: string, b: string): boolean => timingSafeEqual(sha(a), sha(b)); // empreintes de longueur fixe : pas de fuite par la longueur

/** Vérifie un en-tête `Authorization: Basic …` en temps constant. */
export function checkBasicAuth(header: string | null, cfg: AccessConfig): boolean {
  if (!header || !/^Basic\s+/i.test(header)) return false;
  let decoded: string;
  try { decoded = Buffer.from(header.replace(/^Basic\s+/i, ""), "base64").toString("utf8"); } catch { return false; }
  const i = decoded.indexOf(":");
  if (i < 0) return false;
  const okUser = safeEqual(decoded.slice(0, i), cfg.user);
  const okPass = safeEqual(decoded.slice(i + 1), cfg.password);
  return okUser && okPass;
}

/** Jeton transmis du proxy à l'application : dérivé du mot de passe, jamais renvoyé au client. */
export function gateToken(cfg: AccessConfig): string {
  return createHash("sha256").update(`agency-gate:v1:${cfg.user}:${cfg.password}`).digest("hex");
}
export function gateIsValid(headerValue: string | null, cfg: AccessConfig | null): boolean {
  return cfg !== null && headerValue !== null && safeEqual(headerValue, gateToken(cfg));
}
