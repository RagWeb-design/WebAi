import type { FetchLike, FetchResponse } from "@/integrations/http";

/** Faux client HTTP : AUCUN appel réseau. Chaque test fournit les réponses ; les appels sont consignés. */
export interface Call { url: string; method: string; headers: Record<string, string>; body?: string | undefined }
export function reply(status: number, json: unknown = {}, headers: Record<string, string> = {}): FetchResponse {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { ok: status >= 200 && status < 300, status, headers: { get: (n: string) => h[n.toLowerCase()] ?? null }, json: async () => json, text: async () => JSON.stringify(json) };
}
export function fakeFetch(handler: (c: Call, n: number) => FetchResponse | Promise<FetchResponse>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const f: FetchLike = async (url, init) => {
    const c: Call = { url, method: init.method, headers: init.headers, body: init.body };
    calls.push(c);
    return handler(c, calls.length);
  };
  return { fetch: f, calls };
}
