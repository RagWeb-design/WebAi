import { GuardedProvider, OVERPASS_REQUESTS } from "@/agents/prospector/guarded-provider";
import { OverpassProvider } from "@/agents/prospector/overpass-provider";
import type { SearchQuery } from "@/agents/prospector/types";
import type { SelftestStep } from "@/core/selftest-auth";
import type { SqlClient } from "@/db/sql";
import { lookup } from "node:dns/promises";
import { connect } from "node:tls";
import { realFetch, type FetchLike } from "./http";
import { EventsQueryCache, EventsQuotaLedger, QuotaExhaustedError, QuotaGuard } from "./quota";

/**
 * Scénario de l'auto-test OpenStreetMap (TEMPORAIRE, supprimé après validation). Une étape par appel signé :
 *  - search 1..5 : une VRAIE requête Overpass (secteurs/villes différents) ; 5 au plus, jamais plus que le plafond (borné à 5) ;
 *  - cache        : refait la recherche n° 1 : aucune requête ne doit partir ;
 *  - cap          : 6e recherche distincte : doit être bloquée par le plafond AVANT tout appel (si le plafond n'est pas atteint, rien n'est lancé) ;
 *  - status       : consommation du jour.
 * Garanties : AUCUN prospect n'est enregistré, aucune tâche n'est créée ; le rapport ne contient que des compteurs, durées et statuts (ni nom, ni téléphone, ni
 * adresse, ni site). Les requêtes comptent dans le plafond RÉEL (`overpass.requests`) ; le cache de l'auto-test a son propre espace de noms et n'influence
 * pas les recherches réelles.
 */
export const SELFTEST_HARD_CAP = 5;
export const SELFTEST_QUERIES: readonly SearchQuery[] = [
  { sector: "restaurant", city: "Conakry", countryCode: "GN", limit: 5 },
  { sector: "health", city: "Dakar", countryCode: "SN", limit: 5 },
  { sector: "hotel", city: "Abidjan", countryCode: "CI", limit: 5 },
  { sector: "auto", city: "Bamako", countryCode: "ML", limit: 5 },
  { sector: "beauty", city: "Accra", countryCode: "GH", limit: 5 },
];
export const CAP_PROBE: SearchQuery = { sector: "education", city: "Lomé", countryCode: "TG", limit: 5 };
const KEY_PREFIX = "selftest";

export interface SelftestReport {
  step: SelftestStep; n: number;
  query?: { sector: string; city: string; country: string };
  outcome: "ok" | "cached" | "blocked" | "cap_not_reached" | "error" | "status";
  httpCalls: number; httpStatus: number | null; httpMs: number | null; totalMs: number;
  found: number | null; withPhone: number | null; withWebsite: number | null;
  cached: boolean | null; previousCount: number | null;
  quota: { used: number; limit: number; resetsAt: string };
  error?: { class: string; message: string };
  note?: string;
  net?: NetProbe[];
}

/** Diagnostic de connexion (AUCUNE requête HTTP, aucun quota) : résolution DNS puis poignée de main TLS vers un hôte, avec le code d'erreur exact. */
export interface NetProbe { host: string; dns: { ok: boolean; addresses?: number; code?: string }; tls: { ok: boolean; protocol?: string; authorized?: boolean; code?: string }; ms: number }
export type NetProber = (host: string) => Promise<NetProbe>;
export const PROBE_HOSTS = ["overpass-api.de", "registry.npmjs.org"] as const; // l'hôte visé et un hôte public de contrôle

export const realNetProber: NetProber = async (host) => {
  const t0 = Date.now();
  const out: NetProbe = { host, dns: { ok: false }, tls: { ok: false }, ms: 0 };
  try {
    const a = await lookup(host, { all: true });
    out.dns = { ok: true, addresses: a.length };
  } catch (e) { out.dns = { ok: false, code: (e as { code?: string }).code ?? "ERR" }; }
  if (out.dns.ok) {
    await new Promise<void>((resolve) => {
      const sock = connect({ host, port: 443, servername: host, timeout: 6000 }, () => {
        out.tls = { ok: true, protocol: sock.getProtocol() ?? undefined, authorized: sock.authorized };
        sock.end(); resolve();
      });
      sock.on("error", (e) => { out.tls = { ok: false, code: (e as { code?: string }).code ?? "ERR" }; resolve(); });
      sock.on("timeout", () => { out.tls = { ok: false, code: "TIMEOUT" }; sock.destroy(); resolve(); });
    });
  }
  out.ms = Date.now() - t0;
  return out;
};

export interface SelftestDeps { db: SqlClient; env: Record<string, string | undefined>; fetchImpl?: FetchLike; now?: () => Date; prober?: NetProber }

export async function runSelftestStep(deps: SelftestDeps, step: SelftestStep, n: number): Promise<SelftestReport> {
  const t0 = Date.now();
  const now = deps.now ?? (() => new Date());
  const cap = Math.max(1, Math.min(SELFTEST_HARD_CAP, Math.floor(Number(deps.env["OVERPASS_DAILY_REQUEST_CAP"] ?? SELFTEST_HARD_CAP)) || SELFTEST_HARD_CAP));
  const ttlMs = Math.max(1, Math.min(60, Math.floor(Number(deps.env["OVERPASS_CACHE_DAYS"] ?? 7)) || 7)) * 86_400_000;
  const guard = new QuotaGuard(new EventsQuotaLedger(deps.db), [{ service: OVERPASS_REQUESTS, period: "day", limit: cap, label: "requêtes OpenStreetMap (Overpass)", provider: "overpass", unitCostMicros: 0 }], now);
  const usage = async () => { const u = (await guard.usage())[0]!; return { used: u.used, limit: u.limit, resetsAt: u.resetsAt.toISOString() }; };

  // instrumentation du réseau : nombre d'appels, statut, durée (aucun contenu conservé)
  const net = { calls: 0, status: null as number | null, ms: null as number | null };
  const base = deps.fetchImpl ?? realFetch;
  const instrumented: FetchLike = async (url, init) => {
    net.calls++;
    const s = Date.now();
    const res = await base(url, init);
    net.status = res.status; net.ms = Date.now() - s;
    return res;
  };
  const provider = new GuardedProvider(new OverpassProvider({ fetchImpl: instrumented }), { guard, cache: new EventsQueryCache(deps.db), service: OVERPASS_REQUESTS, ttlMs, keyPrefix: KEY_PREFIX });
  const rep = async (r: Partial<SelftestReport> & Pick<SelftestReport, "outcome">, q?: SearchQuery): Promise<SelftestReport> => {
    const out: SelftestReport = {
      step, n, ...(q ? { query: { sector: q.sector, city: q.city, country: q.countryCode } } : {}),
      httpCalls: net.calls, httpStatus: net.status, httpMs: net.ms, totalMs: Date.now() - t0,
      found: null, withPhone: null, withWebsite: null, cached: null, previousCount: null, quota: await usage(), ...r,
    };
    await deps.db.query("select agency.log_event('selftest.step', null, $1::jsonb)", [JSON.stringify({ step, n, outcome: out.outcome, httpCalls: net.calls })]); // compteurs seulement
    return out;
  };

  if (step === "net") return rep({ outcome: "status", net: await Promise.all(PROBE_HOSTS.map((h) => (deps.prober ?? realNetProber)(h))), note: "Diagnostic de connexion : DNS puis TLS, aucune requête HTTP, aucun quota." });

  if (step === "status") return rep({ outcome: "status", note: `plafond effectif ${cap} (maximum de l'auto-test : ${SELFTEST_HARD_CAP}), cache ${ttlMs / 86_400_000} jour(s)` });

  if (step === "cap") {
    const u = await usage();
    if (u.used < u.limit) return rep({ outcome: "cap_not_reached", note: `Plafond non atteint (${u.used}/${u.limit}) : aucune requête n'est lancée pour tester le blocage.` }, CAP_PROBE);
    try {
      await provider.search(CAP_PROBE);
      return rep({ outcome: "error", error: { class: "unexpected", message: "La recherche n'a PAS été bloquée alors que le plafond est atteint." } }, CAP_PROBE);
    } catch (e) {
      if (e instanceof QuotaExhaustedError) return rep({ outcome: "blocked", error: { class: "quota", message: e.message } }, CAP_PROBE);
      return rep({ outcome: "error", error: { class: (e as { errorClass?: string }).errorClass ?? "unknown", message: (e as Error).message.slice(0, 300) } }, CAP_PROBE);
    }
  }

  const index = step === "cache" ? 1 : n;
  const q = SELFTEST_QUERIES[index - 1];
  if (!q) return rep({ outcome: "error", error: { class: "bad_request", message: "Numéro de recherche invalide (1 à 5)." } });
  try {
    const found = await provider.search(q);
    if (provider.lastMeta.cached) return rep({ outcome: "cached", cached: true, previousCount: (provider.lastMeta as { previousCount: number }).previousCount, found: 0 }, q);
    return rep({
      outcome: "ok", cached: false, found: found.length, withPhone: found.filter((c) => c.phone).length, withWebsite: found.filter((c) => c.websiteUrl).length,
      ...(found.length === 0 ? { note: "Requête acceptée mais 0 entreprise : à examiner (ville introuvable dans OpenStreetMap ou couverture faible)." } : {}),
    }, q);
  } catch (e) {
    if (e instanceof QuotaExhaustedError) return rep({ outcome: "blocked", error: { class: "quota", message: e.message } }, q);
    return rep({ outcome: "error", error: { class: (e as { errorClass?: string }).errorClass ?? "unknown", message: (e as Error).message.slice(0, 300) } }, q);
  }
}
