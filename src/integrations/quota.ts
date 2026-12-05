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

/**
 * Portée d'un plafond : `global` (l'agence) par défaut ; plus tard `client:<id>`, `user:<id>`, `subscription:<id>` (simples chaînes : l'architecture est prête,
 * mais aucun concept de client ou d'abonnement n'existe encore en base : l'application par client demandera des tables, donc une migration à autoriser).
 * Une consommation peut compter dans plusieurs portées à la fois (ex. `["global", "client:42"]`) ; chaque portée a ses règles, et `global` est obligatoire (fail-closed).
 */
export type QuotaScope = string;
export const GLOBAL_SCOPE: QuotaScope = "global";
export const scopeOf = { client: (id: string): QuotaScope => `client:${id}`, user: (id: string): QuotaScope => `user:${id}`, subscription: (id: string): QuotaScope => `subscription:${id}` };

export interface QuotaRule {
  service: string; period: QuotaPeriod; limit: number; label: string;
  scope?: QuotaScope;
  /** Fournisseur du service (information et historique). */
  provider?: string;
  /** Coût estimé d'une unité, en millionièmes de dollar (0 = offre gratuite). Sert à l'historique et au blocage par budget. */
  unitCostMicros?: number;
  /** Budget estimé maximal de la période, en millionièmes de dollar : atteint, l'appel est bloqué automatiquement. */
  budgetMicros?: number;
}
export interface QuotaUsage { service: string; period: QuotaPeriod; limit: number; used: number; label: string; resetsAt: Date; scope?: QuotaScope; /** « budget » : limit et used sont en dollars estimés. */ unit?: "units" | "budget" }
export interface UsageMeta { scope?: QuotaScope; provider?: string | undefined; costMicros?: number }
export interface UsageRow { day: string; service: string; scope: QuotaScope; provider: string | null; units: number; costMicros: number }

export interface QuotaLedger {
  used(service: string, since: Date, scope?: QuotaScope): Promise<number>;
  usedCostMicros(service: string, since: Date, scope?: QuotaScope): Promise<number>;
  record(service: string, units: number, meta?: UsageMeta): Promise<void>;
  /** Historique de consommation par jour (le plus récent d'abord). */
  history(since: Date, scope?: QuotaScope): Promise<UsageRow[]>;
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
    const fig = usage.unit === "budget" ? `${usage.used.toFixed(2)}/${usage.limit.toFixed(2)} $ estimés` : `${usage.used}/${usage.limit}`;
    super(`${QUOTA_MARKER} : ${usage.label}${usage.scope && usage.scope !== GLOBAL_SCOPE ? ` [${usage.scope}]` : ""} (${fig} ${usage.period === "day" ? "aujourd'hui" : "ce mois-ci"}). Reprise le ${usage.resetsAt.toISOString().slice(0, 10)} (UTC). Aucune requête n'a été envoyée et rien n'a été facturé.`);
  }
}

export class QuotaGuard {
  constructor(private readonly ledger: QuotaLedger, private readonly rules: readonly QuotaRule[], private readonly now: () => Date = () => new Date()) {}

  private rulesFor(service: string, scope: QuotaScope): QuotaRule[] { return this.rules.filter((r) => r.service === service && (r.scope ?? GLOBAL_SCOPE) === scope); }

  async usageOf(rule: QuotaRule): Promise<QuotaUsage> {
    const at = this.now();
    const scope = rule.scope ?? GLOBAL_SCOPE;
    return { service: rule.service, period: rule.period, limit: rule.limit, label: rule.label, scope, used: await this.ledger.used(rule.service, periodStart(rule.period, at), scope), resetsAt: periodEnd(rule.period, at) };
  }

  /**
   * Lève `QuotaExhaustedError` si `units` unités dépasseraient une règle (unités OU budget estimé) dans l'une des portées ; ne consomme rien.
   * La portée `global` sans règle est REFUSÉE (fail-closed) ; une portée spécifique sans règle n'ajoute simplement aucune limite.
   */
  async check(service: string, units = 1, scopes: readonly QuotaScope[] = [GLOBAL_SCOPE]): Promise<void> {
    const all = scopes.includes(GLOBAL_SCOPE) ? scopes : [GLOBAL_SCOPE, ...scopes];
    for (const scope of all) {
      const rules = this.rulesFor(service, scope);
      if (rules.length === 0 && scope === GLOBAL_SCOPE) throw new PermanentError(`Aucun plafond n'est défini pour « ${service} » : appel refusé.`);
      for (const rule of rules) {
        const u = await this.usageOf(rule);
        if (u.used + units > u.limit) throw new QuotaExhaustedError(u);
        if (rule.budgetMicros !== undefined) {
          const since = periodStart(rule.period, this.now());
          const spent = await this.ledger.usedCostMicros(service, since, scope);
          const next = spent + units * (rule.unitCostMicros ?? 0);
          if (next > rule.budgetMicros) throw new QuotaExhaustedError({ ...u, limit: rule.budgetMicros / 1e6, used: spent / 1e6, unit: "budget", label: `budget estimé : ${rule.label}` });
        }
      }
    }
  }

  private metaFor(service: string, scope: QuotaScope, units: number, provider?: string): UsageMeta {
    const r = this.rulesFor(service, scope)[0] ?? this.rulesFor(service, GLOBAL_SCOPE)[0];
    return { scope, provider: provider ?? r?.provider, costMicros: units * (r?.unitCostMicros ?? 0) };
  }

  /** Vérifie puis enregistre la consommation AVANT l'appel externe, dans chaque portée. */
  async reserve(service: string, units = 1, opts: { scopes?: readonly QuotaScope[]; provider?: string } = {}): Promise<void> {
    const scopes = opts.scopes ?? [GLOBAL_SCOPE];
    await this.check(service, units, scopes);
    for (const scope of scopes.includes(GLOBAL_SCOPE) ? scopes : [GLOBAL_SCOPE, ...scopes]) await this.ledger.record(service, units, this.metaFor(service, scope, units, opts.provider));
  }

  /** Enregistre une consommation constatée après coup (ex. crédits réellement dépensés). */
  async record(service: string, units: number, opts: { scopes?: readonly QuotaScope[]; provider?: string } = {}): Promise<void> {
    if (units <= 0) return;
    const scopes = opts.scopes ?? [GLOBAL_SCOPE];
    for (const scope of scopes.includes(GLOBAL_SCOPE) ? scopes : [GLOBAL_SCOPE, ...scopes]) await this.ledger.record(service, units, this.metaFor(service, scope, units, opts.provider));
  }

  async usage(): Promise<QuotaUsage[]> { return Promise.all(this.rules.map((r) => this.usageOf(r))); }

  /** Historique de consommation (unités, fournisseur, coût estimé) depuis `since`. */
  async history(since: Date, scope?: QuotaScope): Promise<UsageRow[]> { return this.ledger.history(since, scope); }
}

/** Compteur persistant dans le journal d'événements (rôle de prospection ou humain : lecture et `agency.log_event`). Anciennes lignes sans portée = `global`. */
export class EventsQuotaLedger implements QuotaLedger {
  constructor(private readonly db: SqlClient) {}
  async used(service: string, since: Date, scope: QuotaScope = GLOBAL_SCOPE): Promise<number> {
    const r = await this.db.query<{ n: string }>("select coalesce(sum((data->>'units')::numeric), 0) n from agency.events where type = 'quota.use' and data->>'service' = $1 and coalesce(data->>'scope', 'global') = $3 and at >= $2::timestamptz", [service, since.toISOString(), scope]);
    return Number(r.rows[0]?.n ?? 0);
  }
  async usedCostMicros(service: string, since: Date, scope: QuotaScope = GLOBAL_SCOPE): Promise<number> {
    const r = await this.db.query<{ n: string }>("select coalesce(sum((data->>'costMicros')::numeric), 0) n from agency.events where type = 'quota.use' and data->>'service' = $1 and coalesce(data->>'scope', 'global') = $3 and at >= $2::timestamptz", [service, since.toISOString(), scope]);
    return Number(r.rows[0]?.n ?? 0);
  }
  async record(service: string, units: number, meta: UsageMeta = {}): Promise<void> {
    // compteurs seulement : aucune donnée personnelle (le journal d'événements l'interdit)
    await this.db.query("select agency.log_event('quota.use', null, $1::jsonb)", [JSON.stringify({ service, units, scope: meta.scope ?? GLOBAL_SCOPE, ...(meta.provider ? { provider: meta.provider } : {}), costMicros: meta.costMicros ?? 0 })]);
  }
  async history(since: Date, scope?: QuotaScope): Promise<UsageRow[]> {
    const r = await this.db.query<{ day: string; service: string; scope: string; provider: string | null; units: string; cost: string }>(
      `select to_char(date_trunc('day', at at time zone 'UTC'), 'YYYY-MM-DD') as day, data->>'service' as service, coalesce(data->>'scope', 'global') as scope, max(data->>'provider') as provider,
              sum((data->>'units')::numeric) as units, sum(coalesce((data->>'costMicros')::numeric, 0)) as cost
         from agency.events where type = 'quota.use' and at >= $1::timestamptz and ($2::text is null or coalesce(data->>'scope', 'global') = $2)
        group by 1, 2, 3 order by 1 desc, 2, 3`, [since.toISOString(), scope ?? null]);
    return r.rows.map((x) => ({ day: x.day, service: x.service, scope: x.scope, provider: x.provider, units: Number(x.units), costMicros: Number(x.cost) }));
  }
}

/** Compteur en mémoire (tests). */
export class MemoryQuotaLedger implements QuotaLedger {
  readonly entries: { service: string; units: number; at: Date; scope: QuotaScope; provider: string | null; costMicros: number }[] = [];
  constructor(private readonly now: () => Date = () => new Date()) {}
  async used(service: string, since: Date, scope: QuotaScope = GLOBAL_SCOPE): Promise<number> { return this.entries.filter((e) => e.service === service && e.scope === scope && e.at >= since).reduce((n, e) => n + e.units, 0); }
  async usedCostMicros(service: string, since: Date, scope: QuotaScope = GLOBAL_SCOPE): Promise<number> { return this.entries.filter((e) => e.service === service && e.scope === scope && e.at >= since).reduce((n, e) => n + e.costMicros, 0); }
  async record(service: string, units: number, meta: UsageMeta = {}): Promise<void> { this.entries.push({ service, units, at: this.now(), scope: meta.scope ?? GLOBAL_SCOPE, provider: meta.provider ?? null, costMicros: meta.costMicros ?? 0 }); }
  async history(since: Date, scope?: QuotaScope): Promise<UsageRow[]> {
    const m = new Map<string, UsageRow>();
    for (const e of this.entries.filter((x) => x.at >= since && (!scope || x.scope === scope))) {
      const day = e.at.toISOString().slice(0, 10);
      const k = `${day}|${e.service}|${e.scope}`;
      const row = m.get(k) ?? { day, service: e.service, scope: e.scope, provider: e.provider, units: 0, costMicros: 0 };
      row.units += e.units; row.costMicros += e.costMicros; m.set(k, row);
    }
    return [...m.values()].sort((a, b) => b.day.localeCompare(a.day) || a.service.localeCompare(b.service));
  }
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
