import { PermanentError } from "@/core/errors";
import type { HunterConfig, LlmConfig } from "./config";
import { GROQ_BASE_URL } from "./config";
import { HunterClient } from "./hunter";
import { httpError, realFetch, request, type FetchLike } from "./http";

/**
 * Tests de connexion déclenchés par un humain depuis /configuration, pour valider une clé SANS qu'elle transite par une conversation :
 * la clé est lue côté serveur dans l'environnement, utilisée dans un en-tête, et n'apparaît dans aucun résultat ni aucune erreur.
 *  - Groq : liste des modèles disponibles pour la clé (aide à choisir ASSISTANT_LLM_MODEL). Aucune génération de texte, aucun jeton consommé.
 *  - Hunter : lecture du compteur de crédits (appel gratuit chez Hunter, aucun crédit consommé).
 * Ces tests fonctionnent même si le service n'est pas encore activé (avant la pose de l'interrupteur).
 */
export type TestResult<T> = ({ ok: true } & T) | { ok: false; error: string };

export async function testLlmConnection(cfg: LlmConfig, fetchImpl: FetchLike = realFetch, timeoutMs = 10_000): Promise<TestResult<{ models: string[] }>> {
  if (cfg.revoked) return { ok: false, error: "Cette clé est RÉVOQUÉE (REVOKED_API_KEY_SHA256) : elle n'est pas utilisée. Créez une nouvelle clé et remplacez ASSISTANT_LLM_API_KEY dans Vercel." };
  if (!cfg.apiKey) return { ok: false, error: "Clé absente : ASSISTANT_LLM_API_KEY n'est pas définie dans Vercel (Preview)." };
  const base = cfg.provider === "groq" ? GROQ_BASE_URL : cfg.baseUrl;
  if (!base || !/^https:\/\//.test(base)) return { ok: false, error: "Fournisseur non configuré : ASSISTANT_LLM_PROVIDER (groq) manquant ou adresse invalide." };
  try {
    const res = await request(fetchImpl, `${base.replace(/\/$/, "")}/models`, { method: "GET", headers: { authorization: `Bearer ${cfg.apiKey}`, accept: "application/json" } }, timeoutMs);
    if (!res.ok) return { ok: false, error: httpError(cfg.provider ?? "Modèle de langage", res).message };
    const ids = ((await res.json()) as { data?: { id?: string }[] }).data?.map((m) => m.id).filter((x): x is string => typeof x === "string") ?? [];
    return { ok: true, models: ids.sort().slice(0, 40) };
  } catch (e) {
    return { ok: false, error: e instanceof PermanentError || e instanceof Error ? e.message : "Connexion impossible." };
  }
}

export async function testHunterConnection(cfg: HunterConfig, fetchImpl: FetchLike = realFetch): Promise<TestResult<{ used: number; available: number; resetDate?: string }>> {
  if (cfg.revoked) return { ok: false, error: "Cette clé est RÉVOQUÉE (REVOKED_API_KEY_SHA256) : elle n'est pas utilisée. Créez une nouvelle clé et remplacez HUNTER_API_KEY dans Vercel." };
  if (!cfg.apiKey) return { ok: false, error: "Clé absente : HUNTER_API_KEY n'est pas définie dans Vercel (Preview)." };
  try {
    const a = await new HunterClient(cfg.apiKey, fetchImpl, 10_000, cfg.baseUrl).account();
    return { ok: true, used: a.used, available: a.available, ...(a.resetDate ? { resetDate: a.resetDate } : {}) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Connexion impossible." };
  }
}
