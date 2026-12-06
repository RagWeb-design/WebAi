import { PermanentError } from "@/core/errors";
import type { SqlClient } from "@/db/sql";
import type { HunterConfig } from "./config";
import { FREE_CEILINGS } from "./config";
import { httpError, realFetch, request, type FetchLike } from "./http";
import { HUNTER_CREDITS } from "./rules";
import { QuotaExhaustedError, periodEnd, type QuotaGuard } from "./quota";

/**
 * Recherche d'adresses e-mail professionnelles avec Hunter, offre GRATUITE (50 crédits par mois, selon la page d'aide de Hunter : à reconfirmer).
 *
 * Garde-fous, dans cet ordre, avant chaque recherche :
 *  1. le compteur RÉEL de Hunter (`/v2/account`, appel gratuit) est lu : les crédits consommés ailleurs (tableau de bord Hunter) comptent aussi ;
 *     si cette lecture échoue, la recherche est REFUSÉE (fail-closed) ;
 *  2. on refuse si (crédits utilisés + coût maximal possible) dépasserait le plafond configuré, lui-même borné à 50 ;
 *     coût maximal prudent = nombre d'adresses demandées (1 crédit par adresse), même si Hunter facture moins ;
 *  3. après la recherche, le compteur est relu : la consommation RÉELLE est enregistrée.
 * Aucune adresse n'est stockée si la confiance est faible, si le domaine ne correspond pas, ou si la valeur figure sur la liste d'exclusion.
 * Les adresses personnelles nominatives sont écartées par défaut (adresses génériques seulement : info@, contact@…).
 */
const BASE = "https://api.hunter.io/v2";

export interface HunterAccount { used: number; available: number; resetDate?: string }
export interface HunterEmail { value: string; type: "generic" | "personal"; confidence: number }

interface AccountJson { data?: { reset_date?: string; requests?: { credits?: { used?: number; available?: number }; searches?: { used?: number; available?: number } } } }
interface DomainJson { data?: { domain?: string; emails?: { value?: string; type?: string; confidence?: number }[] } }

export class HunterClient {
  constructor(private readonly apiKey: string, private readonly fetchImpl: FetchLike = realFetch, private readonly timeoutMs = 10_000, private readonly base: string = BASE) {
    if (apiKey.length < 10) throw new PermanentError("Clé Hunter invalide.");
  }
  private get headers(): Record<string, string> { return { "x-api-key": this.apiKey, accept: "application/json" }; }

  /** Compteur de crédits (appel gratuit chez Hunter). */
  async account(): Promise<HunterAccount> {
    const res = await request(this.fetchImpl, `${this.base}/account`, { method: "GET", headers: this.headers }, this.timeoutMs);
    if (!res.ok) throw httpError("Hunter", res);
    const d = ((await res.json()) as AccountJson).data;
    const c = d?.requests?.credits ?? d?.requests?.searches;
    if (!c || typeof c.used !== "number" || typeof c.available !== "number") throw new PermanentError("Hunter : compteur de crédits illisible (recherche refusée par prudence).");
    return { used: c.used, available: c.available, ...(d?.reset_date ? { resetDate: d.reset_date } : {}) };
  }

  async domainSearch(domain: string, limit: number): Promise<HunterEmail[]> {
    const url = `${this.base}/domain-search?domain=${encodeURIComponent(domain)}&limit=${limit}`;
    const res = await request(this.fetchImpl, url, { method: "GET", headers: this.headers }, this.timeoutMs);
    if (!res.ok) throw httpError("Hunter", res);
    const d = ((await res.json()) as DomainJson).data;
    return (d?.emails ?? []).filter((e) => typeof e.value === "string").map((e) => ({ value: e.value!.trim().toLowerCase(), type: e.type === "personal" ? "personal" : "generic", confidence: Number(e.confidence ?? 0) } as HunterEmail));
  }
}

export interface FindEmailsResult { stored: number; skipped: number; creditsUsed: number }

export const HUNTER_COOLDOWN_MS = 24 * 3600_000;
export const HUNTER_INFLIGHT_MS = 60_000;

export interface HunterEligibility {
  allowed: boolean;
  /** Raison lisible quand `allowed` est faux. */
  reason?: string;
  domain: string | null;
  lastLookup: { at: string; stored: number; credits: number } | null;
}

/**
 * Peut-on lancer une recherche pour ce prospect MAINTENANT ? Règles : service activé, site connu (Hunter cherche par domaine), prospect non exclu,
 * pas de double clic (60 s), une recherche par prospect et par 24 h (Hunter ne refacture pas les doublons du mois, mais WebAI ne les relance pas).
 * Ne consomme rien et n'appelle aucun service externe.
 */
export async function hunterEligibility(db: SqlClient, cfg: HunterConfig, businessId: string, now: Date = new Date()): Promise<HunterEligibility> {
  const biz = (await db.query<{ website_domain: string | null }>("select website_domain from agency.businesses where id = $1", [businessId])).rows[0];
  const domain = biz?.website_domain?.trim().toLowerCase() || null;
  const last = (await db.query<{ at: string; data: { stored?: number; credits?: number } }>("select at, data from agency.events where type = 'hunter.emails_found' and business_id = $1 order by id desc limit 1", [businessId])).rows[0];
  const lastLookup = last ? { at: new Date(last.at).toISOString(), stored: Number(last.data.stored ?? 0), credits: Number(last.data.credits ?? 0) } : null;
  const deny = (reason: string): HunterEligibility => ({ allowed: false, reason, domain, lastLookup });
  if (!cfg.enabled) return deny("Hunter est désactivé (HUNTER_ENABLED et HUNTER_API_KEY à renseigner dans Vercel). Aucun crédit n'est consommé.");
  if (!biz) return deny("Prospect introuvable.");
  if (!domain) return deny("Ce prospect n'a pas de site web connu : Hunter cherche par nom de domaine.");
  if ((await db.query<{ s: boolean }>("select agency.is_suppressed($1) s", [businessId])).rows[0]?.s) return deny("Ce prospect est sur la liste d'exclusion : aucune recherche.");
  const started = (await db.query<{ n: number }>("select count(*)::int n from agency.events where type = 'hunter.lookup_started' and business_id = $1 and at > $2::timestamptz", [businessId, new Date(now.getTime() - HUNTER_INFLIGHT_MS).toISOString()])).rows[0]!.n;
  if (started > 0) return deny("Une recherche vient d'être lancée pour ce prospect : patientez une minute.");
  if (lastLookup && now.getTime() - new Date(lastLookup.at).getTime() < HUNTER_COOLDOWN_MS) return deny("Une recherche a déjà été faite pour ce prospect il y a moins de 24 h : aucun crédit consommé.");
  return { allowed: true, domain, lastLookup };
}

export class HunterService {
  constructor(private readonly deps: { db: SqlClient; client: HunterClient; guard: QuotaGuard; cfg: HunterConfig; now?: () => Date }) {}

  /** Cherche et enregistre les adresses d'un prospect. Lève `QuotaExhaustedError` (rien n'est envoyé) si le plafond serait dépassé. */
  async findEmailsForBusiness(businessId: string): Promise<FindEmailsResult> {
    const { db, client, guard, cfg } = this.deps;
    const el = await hunterEligibility(db, cfg, businessId, (this.deps.now ?? (() => new Date()))());
    if (!el.allowed || !el.domain) throw new PermanentError(el.reason ?? "Recherche impossible.");
    const domain = el.domain;
    await db.query("select agency.log_event('hunter.lookup_started', $1::uuid, '{}'::jsonb)", [businessId]); // anti double clic ; aucune donnée personnelle

    const limit = cfg.maxEmailsPerDomain;
    const before = await client.account(); // gratuit ; échec = refus
    const cap = Math.min(cfg.monthlyCap, FREE_CEILINGS.hunterCreditsPerMonth);
    if (before.used + limit > cap || before.available < 1) {
      const at = (this.deps.now ?? (() => new Date()))();
      throw new QuotaExhaustedError({ service: HUNTER_CREDITS, period: "month", limit: cap, used: before.used, label: "crédits Hunter", resetsAt: periodEnd("month", at) });
    }
    await guard.check(HUNTER_CREDITS, limit); // plafond propre à WebAI (mesures enregistrées)
    const found = await client.domainSearch(domain, limit);
    let spent = limit; // pessimiste si la relecture échoue
    try { spent = Math.max(0, (await client.account()).used - before.used); } catch { /* on garde la valeur prudente */ }
    await guard.record(HUNTER_CREDITS, spent);

    let stored = 0;
    let skipped = 0;
    for (const e of found) {
      const ok = e.confidence >= cfg.minConfidence && (cfg.includePersonal || e.type === "generic") && e.value.endsWith(`@${domain}`);
      const blocked = ok && (await db.query<{ n: number }>("select count(*)::int n from agency.suppression_list where kind = 'email' and value_hash = agency.hash_value($1)", [e.value])).rows[0]!.n > 0;
      if (!ok || blocked) { skipped++; continue; }
      const r = await db.query("insert into agency.contacts (business_id, channel, value, is_public_professional) values ($1, 'email', $2, true) on conflict (business_id, channel, value) do nothing returning id", [businessId, e.value]);
      if (r.rows.length > 0) stored++; else skipped++;
    }
    // journal sans donnée personnelle : identifiants et compteurs seulement
    await db.query("select agency.log_event('hunter.emails_found', $1::uuid, $2::jsonb)", [businessId, JSON.stringify({ stored, skipped, credits: spent })]);
    return { stored, skipped, creditsUsed: spent };
  }
}
