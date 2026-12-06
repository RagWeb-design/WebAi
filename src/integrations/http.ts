import { PermanentError, TransientError } from "@/core/errors";

/** Client HTTP minimal injectable (les tests n'appellent JAMAIS le réseau : ils fournissent leur propre `FetchLike`). */
export interface FetchResponse { ok: boolean; status: number; headers: { get(name: string): string | null }; json(): Promise<unknown>; text(): Promise<string> }
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<FetchResponse>;

export const realFetch: FetchLike = (url, init) => fetch(url, init) as unknown as Promise<FetchResponse>;

/** Appel avec délai maximal. Aucune nouvelle tentative automatique : chaque appel compte dans un quota gratuit. */
export async function request(fetchImpl: FetchLike, url: string, init: { method: string; headers: Record<string, string>; body?: string }, timeoutMs: number): Promise<FetchResponse> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: ctl.signal });
  } catch (e) {
    // code d'erreur réseau (ECONNRESET, ENOTFOUND, ETIMEDOUT, certificat…) : aucune donnée sensible, indispensable pour diagnostiquer
    const err = e as { code?: string; cause?: { code?: string; message?: string } };
    const code = err.cause?.code ?? err.code;
    throw new TransientError(ctl.signal.aborted ? "Délai dépassé." : `Réseau indisponible${code ? ` (${code})` : ""}.`, undefined, { cause: e });
  } finally {
    clearTimeout(t);
  }
}

/** Délai demandé par le serveur (en-tête Retry-After en secondes), borné à 1 h. */
export function retryAfterMs(res: FetchResponse): number | undefined {
  const v = Number(res.headers.get("retry-after"));
  return Number.isFinite(v) && v > 0 ? Math.min(v, 3600) * 1000 : undefined;
}

/** Classe une réponse d'erreur : 401/403 permanente (clé refusée), 429 et 5xx passagères, le reste permanent. Ne reprend jamais le corps (peut contenir des données). */
export function httpError(service: string, res: FetchResponse): Error {
  if (res.status === 401 || res.status === 403) return new PermanentError(`${service} : clé refusée ou accès interdit (HTTP ${res.status}).`);
  if (res.status === 429) return new TransientError(`${service} : limite de débit atteinte (HTTP 429).`, retryAfterMs(res));
  if (res.status >= 500) return new TransientError(`${service} : service indisponible (HTTP ${res.status}).`, retryAfterMs(res));
  return new PermanentError(`${service} : requête refusée (HTTP ${res.status}).`);
}
