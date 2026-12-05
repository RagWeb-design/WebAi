import { PermanentError } from "@/core/errors";
import type { SqlClient } from "@/db/sql";

/**
 * Plafonds de consommation des offres GRATUITES. Rien n'est jamais appelé au-delà : on réserve AVANT l'appel, et un quota atteint
 * produit un arrêt propre (erreur lisible, aucune requête envoyée), jamais un contournement ni un passage à une offre payante.
 *
 * Le compteur est le journal `agency.events` (type `quota.use`, compteurs seulement : aucune donnée personnelle, aucune migration).
 * Limite connue : « vérifier puis enregistrer » n'est pas atomique ; deux appels simultanés peuvent dépasser le plafond d'une unité.
 * Les plafonds par défaut sont donc volontairement sous les limites publiées par les fournisseurs.
 */
export type QuotaPeriod = "day" | "month";
export interface QuotaRule { service: string; period: QuotaPeriod; limit: number; label: string }
export interface QuotaUsage { service: string; period: QuotaPeriod; limit: number; used: number; label: string; resetsAt: Date }

export interface QuotaLedger {
  used(service: string, since: Date): Promise<number>;
  record(service: string, units: number): Promise<void>;
}

/** Début de la période en cours (UTC). */
export function periodStart(period: QuotaPeriod, now: Date): Date {
  return period === "day" ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}
/** Prochaine remise à zéro (UTC). */
export function periodEnd(period: QuotaPeriod, now: Date): Date {
  const s = periodStart(period, now);
  return period === "day" ? new Date(s.getTime() + 86_400_000) : new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 1));
}

export const QUOTA_MARKER = "Quota gratuit atteint";

export class QuotaExhaustedError extends PermanentError {
  constructor(public readonly usage: QuotaUsage) {
    super(`${QUOTA_MARKER} : ${usage.label} (${usage.used}/${usage.limit} ${usage.period === "day" ? "aujourd'hui" : "ce mois-ci"}). Reprise le ${usage.resetsAt.toISOString().slice(0, 10)} (UTC). Aucune requête n'a été envoyée et rien n'a été facturé.`);
  }
}

export class QuotaGuard {
  constructor(private readonly ledger: QuotaLedger, private readonly rules: readonly QuotaRule[], private readonly now: () => Date = () => new Date()) {}

  private rulesFor(service: string): QuotaRule[] { return this.rules.filter((r) => r.service === service); }

  async usageOf(rule: QuotaRule): Promise<QuotaUsage> {
    const at = this.now();
    return { service: rule.service, period: rule.period, limit: rule.limit, label: rule.label, used: await this.ledger.used(rule.service, periodStart(rule.period, at)), resetsAt: periodEnd(rule.period, at) };
  }

  /** Lève `QuotaExhaustedError` si `units` unités dépasseraient une règle ; ne consomme rien. Un service sans règle est REFUSÉ (fail-closed). */
  async check(service: string, units = 1): Promise<void> {
    const rules = this.rulesFor(service);
    if (rules.length === 0) throw new PermanentError(`Aucun plafond n'est défini pour « ${service} » : appel refusé.`);
    for (const rule of rules) {
      const u = await this.usageOf(rule);
      if (u.used + units > u.limit) throw new QuotaExhaustedError(u);
    }
  }

  /** Vérifie puis enregistre la consommation AVANT l'appel externe. */
  async reserve(service: string, units = 1): Promise<void> {
    await this.check(service, units);
    await this.ledger.record(service, units);
  }

  async record(service: string, units: number): Promise<void> { if (units > 0) await this.ledger.record(service, units); }

  async usage(): Promise<QuotaUsage[]> { return Promise.all(this.rules.map((r) => this.usageOf(r))); }
}

/** Compteur persistant dans le journal d'événements (rôle de prospection : lecture et `agency.log_event`). */
export class EventsQuotaLedger implements QuotaLedger {
  constructor(private readonly db: SqlClient) {}
  async used(service: string, since: Date): Promise<number> {
    const r = await this.db.query<{ n: string }>("select coalesce(sum((data->>'units')::numeric), 0) n from agency.events where type = 'quota.use' and data->>'service' = $1 and at >= $2::timestamptz", [service, since.toISOString()]);
    return Number(r.rows[0]?.n ?? 0);
  }
  async record(service: string, units: number): Promise<void> {
    await this.db.query("select agency.log_event('quota.use', null, $1::jsonb)", [JSON.stringify({ service, units })]);
  }
}

/** Compteur en mémoire (tests). */
export class MemoryQuotaLedger implements QuotaLedger {
  readonly entries: { service: string; units: number; at: Date }[] = [];
  constructor(private readonly now: () => Date = () => new Date()) {}
  async used(service: string, since: Date): Promise<number> { return this.entries.filter((e) => e.service === service && e.at >= since).reduce((n, e) => n + e.units, 0); }
  async record(service: string, units: number): Promise<void> { this.entries.push({ service, units, at: this.now() }); }
}

/** Cache de requêtes : mémorise qu'une même requête a déjà été faite récemment (les résultats sont déjà en base). Compteurs seulement. */
export interface QueryCache {
  /** Nombre de résultats de la dernière exécution encore « fraîche », sinon `null`. */
  recent(key: string, ttlMs: number): Promise<number | null>;
  mark(key: string, provider: string, count: number): Promise<void>;
}
export class EventsQueryCache implements QueryCache {
  constructor(private readonly db: SqlClient) {}
  async recent(key: string, ttlMs: number): Promise<number | null> {
    const r = await this.db.query<{ n: string | null }>("select data->>'count' n from agency.events where type = 'provider.query' and data->>'key' = $1 and at >= now() - ($2::bigint * interval '1 millisecond') order by id desc limit 1", [key, Math.round(ttlMs)]);
    return r.rows[0] ? Number(r.rows[0].n ?? 0) : null;
  }
  async mark(key: string, provider: string, count: number): Promise<void> {
    await this.db.query("select agency.log_event('provider.query', null, $1::jsonb)", [JSON.stringify({ key, provider, count })]);
  }
}
export class MemoryQueryCache implements QueryCache {
  private readonly m = new Map<string, { at: number; count: number }>();
  constructor(private readonly now: () => number = () => Date.now()) {}
  async recent(key: string, ttlMs: number): Promise<number | null> { const e = this.m.get(key); return e && this.now() - e.at <= ttlMs ? e.count : null; }
  async mark(key: string, _provider: string, count: number): Promise<void> { this.m.set(key, { at: this.now(), count }); }
}
