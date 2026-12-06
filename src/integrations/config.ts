/**
 * Configuration des services GRATUITS. Lecture seule d'un objet d'environnement (aucun accès direct à `process.env`).
 * Règles : chaque service est DÉSACTIVÉ tant qu'un interrupteur explicite n'est pas à `true` ET que ses prérequis sont présents ;
 * tous les plafonds sont bornés par des maxima fixes (le plafond configuré ne peut pas dépasser l'offre gratuite).
 */
import { createHash } from "node:crypto";

type Env = Record<string, string | undefined>;
const txt = (e: Env, k: string): string | undefined => { const v = (e[k] ?? "").trim(); return v === "" ? undefined : v; };
const flag = (e: Env, k: string): boolean => (e[k] ?? "").trim().toLowerCase() === "true";
const int = (e: Env, k: string, def: number, min: number, max: number): number => {
  const raw = txt(e, k);
  const n = raw === undefined ? def : Math.floor(Number(raw));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
};

/** Maxima fixes. Hunter, Resend : offres gratuites annoncées par les fournisseurs (à reconfirmer sur leurs pages). Groq : valeurs prudentes, la limite réelle dépend du modèle. */
export const FREE_CEILINGS = {
  hunterCreditsPerMonth: 50,
  resendPerDay: 100,
  resendPerMonth: 3000,
  llmRequestsPerDay: 1000,
  llmTokensPerDay: 200_000,
  overpassPerDay: 100, // l'instance publique tolère davantage, mais recommande d'en utiliser une fraction pour un usage régulier
} as const;

/** Empreinte SHA-256 complète d'une clé (jamais la clé). Sert à reconnaître une clé révoquée sans jamais la stocker en clair. */
export const keySha256 = (key: string): string => createHash("sha256").update(key).digest("hex");
/** Empreinte courte (8 caractères) affichée pour vérifier QUELLE clé est active, sans la révéler. */
export const keyFingerprint = (key: string): string => keySha256(key).slice(0, 8);

/** Hachages SHA-256 des clés RÉVOQUÉES (variable non secrète REVOKED_API_KEY_SHA256, séparés par des virgules) : une clé révoquée n'est JAMAIS utilisée, même posée par erreur. */
export function revokedKeyHashes(env: Env): Set<string> {
  return new Set((env["REVOKED_API_KEY_SHA256"] ?? "").split(/[\s,;]+/).map((h) => h.trim().toLowerCase()).filter((h) => /^[0-9a-f]{64}$/.test(h)));
}

export interface LlmConfig { revoked: boolean; fingerprint?: string; enabled: boolean; provider: "groq" | "openai_compatible" | null; apiKeyPresent: boolean; apiKey?: string; model?: string; baseUrl?: string; requestsPerDay: number; tokensPerDay: number; maxOutputTokens: number; timeoutMs: number; missing: string[] }
/** Adresse de l'API Hunter. Redéfinissable UNIQUEMENT hors Vercel et hors production, vers un faux serveur LOCAL (http://localhost:<port>/v2) : jamais en Preview ni en Production. */
export function hunterBaseUrl(env: Env): string | undefined {
  const u = (env["HUNTER_API_BASE_URL"] ?? "").trim();
  if (!u || env["VERCEL_ENV"] || env["NODE_ENV"] === "production") return undefined;
  return /^http:\/\/(localhost|127\.0\.0\.1):\d{2,5}\/v2$/.test(u) ? u : undefined;
}

export interface HunterConfig { baseUrl?: string; revoked: boolean; fingerprint?: string; enabled: boolean; apiKeyPresent: boolean; apiKey?: string; monthlyCap: number; maxEmailsPerDomain: number; minConfidence: number; includePersonal: boolean; missing: string[] }
export interface ResendConfig { revoked: boolean; fingerprint?: string; enabled: boolean; apiKeyPresent: boolean; apiKey?: string; from?: string; replyTo?: string; postalAddress?: string; dailyCap: number; monthlyCap: number; missing: string[] }
export interface IntegrationsConfig { llm: LlmConfig; hunter: HunterConfig; resend: ResendConfig }

export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";

export function loadIntegrationsConfig(env: Env): IntegrationsConfig {
  // --- IA ---
  const providerRaw = txt(env, "ASSISTANT_LLM_PROVIDER")?.toLowerCase();
  const provider = providerRaw === "groq" || providerRaw === "openai_compatible" ? providerRaw : null;
  const revoked = revokedKeyHashes(env);
  /** Clé utilisable : présente, assez longue et NON révoquée. */
  const usable = (k: string | undefined): { key?: string; revoked: boolean; fingerprint?: string } => (!k ? { revoked: false } : revoked.has(keySha256(k)) ? { revoked: true } : { key: k, revoked: false, fingerprint: keyFingerprint(k) });
  const llmU = usable(txt(env, "ASSISTANT_LLM_API_KEY"));
  const llmKey = llmU.key;
  const model = txt(env, "ASSISTANT_LLM_MODEL");
  const baseUrl = provider === "groq" ? GROQ_BASE_URL : txt(env, "ASSISTANT_LLM_BASE_URL");
  const llmMissing: string[] = [];
  if (!provider) llmMissing.push("ASSISTANT_LLM_PROVIDER (groq ou openai_compatible)");
  if (llmU.revoked) llmMissing.push("ASSISTANT_LLM_API_KEY (clé RÉVOQUÉE : à remplacer)");
  else if (!llmKey || llmKey.length < 10) llmMissing.push("ASSISTANT_LLM_API_KEY");
  if (!model) llmMissing.push("ASSISTANT_LLM_MODEL");
  if (provider === "openai_compatible" && !(baseUrl && /^https:\/\//.test(baseUrl))) llmMissing.push("ASSISTANT_LLM_BASE_URL (https)");
  // --- Hunter ---
  const hU = usable(txt(env, "HUNTER_API_KEY"));
  const hKey = hU.key;
  const hMissing: string[] = [];
  if (hU.revoked) hMissing.push("HUNTER_API_KEY (clé RÉVOQUÉE : à remplacer)");
  else if (!hKey || hKey.length < 10) hMissing.push("HUNTER_API_KEY");
  // --- Resend ---
  const rU = usable(txt(env, "RESEND_API_KEY"));
  const rKey = rU.key;
  const from = txt(env, "EMAIL_FROM_ADDRESS");
  const rMissing: string[] = [];
  if (rU.revoked) rMissing.push("RESEND_API_KEY (clé RÉVOQUÉE : à remplacer)");
  else if (!rKey || rKey.length < 10) rMissing.push("RESEND_API_KEY");
  if (!from) rMissing.push("EMAIL_FROM_ADDRESS");
  if (!txt(env, "EMAIL_REPLY_TO")) rMissing.push("EMAIL_REPLY_TO");
  if (!txt(env, "OUTREACH_POSTAL_ADDRESS")) rMissing.push("OUTREACH_POSTAL_ADDRESS");
  return {
    llm: { revoked: llmU.revoked, ...(llmU.fingerprint ? { fingerprint: llmU.fingerprint } : {}), enabled: flag(env, "ASSISTANT_LLM_ENABLED") && llmMissing.length === 0, provider, apiKeyPresent: !!llmKey || llmU.revoked, ...(llmKey ? { apiKey: llmKey } : {}), ...(model ? { model } : {}), ...(baseUrl ? { baseUrl } : {}),
      requestsPerDay: int(env, "ASSISTANT_LLM_DAILY_REQUESTS", 150, 1, FREE_CEILINGS.llmRequestsPerDay), tokensPerDay: int(env, "ASSISTANT_LLM_DAILY_TOKENS", 60_000, 1000, FREE_CEILINGS.llmTokensPerDay),
      maxOutputTokens: int(env, "ASSISTANT_LLM_MAX_OUTPUT_TOKENS", 400, 50, 1000), timeoutMs: int(env, "ASSISTANT_LLM_TIMEOUT_MS", 8000, 1000, 20_000), missing: llmMissing },
    hunter: { ...(hunterBaseUrl(env) ? { baseUrl: hunterBaseUrl(env)! } : {}), revoked: hU.revoked, ...(hU.fingerprint ? { fingerprint: hU.fingerprint } : {}), enabled: flag(env, "HUNTER_ENABLED") && hMissing.length === 0, apiKeyPresent: !!hKey || hU.revoked, ...(hKey ? { apiKey: hKey } : {}),
      monthlyCap: int(env, "HUNTER_MONTHLY_CREDITS_CAP", 40, 1, FREE_CEILINGS.hunterCreditsPerMonth), maxEmailsPerDomain: int(env, "HUNTER_MAX_EMAILS_PER_DOMAIN", 3, 1, 10),
      minConfidence: int(env, "HUNTER_MIN_CONFIDENCE", 70, 0, 100), includePersonal: flag(env, "HUNTER_INCLUDE_PERSONAL"), missing: hMissing },
    resend: { revoked: rU.revoked, ...(rU.fingerprint ? { fingerprint: rU.fingerprint } : {}), enabled: flag(env, "EMAIL_SENDING_ENABLED") && (txt(env, "EMAIL_PROVIDER")?.toLowerCase() === "resend") && rMissing.length === 0, apiKeyPresent: !!rKey || rU.revoked, ...(rKey ? { apiKey: rKey } : {}), ...(from ? { from } : {}),
      ...(txt(env, "EMAIL_REPLY_TO") ? { replyTo: txt(env, "EMAIL_REPLY_TO")! } : {}), ...(txt(env, "OUTREACH_POSTAL_ADDRESS") ? { postalAddress: txt(env, "OUTREACH_POSTAL_ADDRESS")! } : {}),
      dailyCap: int(env, "RESEND_DAILY_CAP", 50, 1, FREE_CEILINGS.resendPerDay), monthlyCap: int(env, "RESEND_MONTHLY_CAP", 1000, 1, FREE_CEILINGS.resendPerMonth), missing: rMissing },
  };
}
