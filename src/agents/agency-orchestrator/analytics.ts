import type { SqlClient } from "@/db/sql";
import type { MoneyByCurrency } from "./repository";

type Row = Record<string, unknown>;
const n = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));

export interface Period { from: string | null; to: string | null }
export interface Metric { key: string; label: string; value: number; unit?: "count" | "percent" | "days"; note?: string }
export interface AnalyticsReport {
  period: Period;
  prospecting: Metric[]; sectors: { sector: string; count: number }[];
  production: Metric[]; commercial: Metric[];
  finance: { revenue: MoneyByCurrency[]; deposits: MoneyByCurrency[]; remaining: MoneyByCurrency[]; confirmedPayments: number } | null;
  delivery: Metric[];
}

/** Bornes inclusives en jours (UTC). Une borne absente n'est pas appliquée. */
function range(col: string, p: Period, params: unknown[]): string {
  const parts: string[] = [];
  if (p.from) { params.push(p.from); parts.push(`${col} >= $${params.length}::date`); }
  if (p.to) { params.push(p.to); parts.push(`${col} < ($${params.length}::date + 1)`); }
  return parts.length ? ` and ${parts.join(" and ")}` : "";
}

/**
 * Agrégats calculés EN DIRECT sur les tables des modules (aucune table d'agrégats : rien à désynchroniser). Règles anti-double-comptage :
 *  - un prospect, une opportunité, un projet est compté UNE fois par indicateur (`count(distinct …)`) ;
 *  - un paiement n'est compté que confirmé par un humain, une fois ;
 *  - les montants restent PAR DEVISE, jamais additionnés entre devises ;
 *  - le taux de conversion est calculé sur la cohorte des opportunités créées pendant la période.
 * Les chiffres financiers ne sont lus que si `includeFinance` (droit « finance.view »).
 */
export async function analytics(db: SqlClient, period: Period, opts: { includeFinance: boolean }): Promise<AnalyticsReport> {
  const one = async (sql: string, params: unknown[]): Promise<Row> => (await db.query<Row>(sql, params)).rows[0]!;
  const p1: unknown[] = []; const r1 = range("discovered_at", period, p1);
  const biz = await one(`select count(*)::int discovered, count(*) filter (where website_url is not null)::int with_site, count(*) filter (where website_url is null)::int without_site from agency.businesses where true${r1}`, p1);
  const p2: unknown[] = []; const r2 = range("a.fetched_at", period, p2);
  const qual = await one(`select count(distinct a.business_id)::int analysed, count(distinct a.business_id) filter (where a.commercial_priority in ('medium', 'high', 'very_high'))::int qualified, count(*)::int audit_rows from agency.audits a where true${r2}`, p2);
  const p3: unknown[] = []; const r3 = range("discovered_at", period, p3);
  const sectors = (await db.query<Row>(`select sector, count(*)::int c from agency.businesses where true${r3} group by sector order by c desc, sector`, p3)).rows.map((r) => ({ sector: String(r["sector"]), count: n(r["c"]) }));

  const p4: unknown[] = []; const r4 = range("created_at", period, p4);
  const research = await one(`select count(distinct business_id)::int c from agency.research_dossiers where status = 'complete'${r4}`, p4);
  const p5: unknown[] = []; const r5 = range("created_at", period, p5);
  const builds = await one(`select count(distinct business_id)::int c from agency.site_builds where true${r5}`, p5);
  const p6: unknown[] = []; const r6 = range("reviewed_at", period, p6);
  const validated = await one(`select count(distinct business_id)::int c from agency.site_builds where review_status = 'validated'${r6}`, p6);

  const p7: unknown[] = []; const r7 = range("created_at", period, p7);
  const msgs = await one(`select count(*)::int c from agency.outreach_messages where status <> 'superseded'${r7}`, p7);
  const p8: unknown[] = []; const r8 = range("occurred_at", period, p8);
  const replies = await one(`select count(distinct business_id)::int c from agency.outreach_communications where direction = 'inbound'${r8}`, p8);
  const p9: unknown[] = []; const r9 = range("created_at", period, p9);
  const opps = await one(`select count(*)::int c, count(*) filter (where accepted_quote_version_id is not null and status not in ('lost', 'cancelled'))::int accepted from agency.sales_opportunities where true${r9}`, p9);
  const p10: unknown[] = []; const r10 = range("decided_at", period, p10);
  const accepted = await one(`select count(distinct q.opportunity_id)::int c from agency.sales_quote_versions v join agency.sales_quotes q on q.id = v.quote_id where v.status = 'accepted'${r10.replaceAll("decided_at", "v.decided_at")}`, p10);

  const p11: unknown[] = []; const r11 = range("delivered_at", period, p11);
  const delivered = await one(`select count(*)::int c, coalesce(avg(extract(epoch from (delivered_at - created_at)) / 86400), 0)::float8 avg_days from agency.onb_projects where status = 'delivered'${r11}`, p11);
  const snapshot = await one(`select count(*) filter (where status not in ('cancelled', 'delivered'))::int active,
      count(*) filter (where status not in ('cancelled', 'delivered') and (blocked_reason is not null or exists (select 1 from agency.onb_tasks t where t.project_id = p.id and t.status = 'blocked')))::int blocked from agency.onb_projects p`, []);

  let finance: AnalyticsReport["finance"] = null;
  if (opts.includeFinance) {
    const money = async (sql: string, params: unknown[] = []): Promise<MoneyByCurrency[]> => (await db.query<Row>(sql, params)).rows.map((r) => ({ currency: String(r["currency"]).trim(), amount: n(r["amount"]) }));
    const pf: unknown[] = []; const rf = range("confirmed_at", period, pf);
    finance = {
      revenue: await money(`select currency, sum(confirmed_amount)::bigint amount from agency.sales_payments where status = 'confirmed'${rf} group by currency order by currency`, pf),
      deposits: await money(`select currency, sum(confirmed_amount)::bigint amount from agency.sales_payments where status = 'confirmed' and kind = 'deposit'${rf} group by currency order by currency`, pf),
      remaining: await money(`select o.currency, sum(greatest(agency.sales_accepted_total(o.id) - agency.sales_confirmed_paid(o.id), 0))::bigint amount from agency.sales_opportunities o where o.accepted_quote_version_id is not null and o.status not in ('lost', 'cancelled') group by o.currency order by o.currency`),
      confirmedPayments: n((await one(`select count(*)::int c from agency.sales_payments where status = 'confirmed'${rf}`, pf))["c"]),
    };
  }
  const oppCount = n(opps["c"]);
  return {
    period,
    prospecting: [
      { key: "discovered", label: "Prospects découverts", value: n(biz["discovered"]) },
      { key: "qualified", label: "Prospects qualifiés (priorité moyenne ou plus)", value: n(qual["qualified"]), note: "Prospects distincts audités dans la période." },
      { key: "with_site", label: "Avec site web", value: n(biz["with_site"]) },
      { key: "without_site", label: "Sans site web", value: n(biz["without_site"]) },
    ],
    sectors,
    production: [
      { key: "audited", label: "Prospects audités (distincts)", value: n(qual["analysed"]) },
      { key: "audit_rows", label: "Audits réalisés (re-audits inclus)", value: n(qual["audit_rows"]) },
      { key: "research", label: "Dossiers de recherche complets (prospects distincts)", value: n(research["c"]) },
      { key: "demos_created", label: "Démonstrations créées (prospects distincts)", value: n(builds["c"]) },
      { key: "demos_validated", label: "Démonstrations validées (prospects distincts)", value: n(validated["c"]) },
    ],
    commercial: [
      { key: "messages", label: "Messages préparés (hors remplacés)", value: n(msgs["c"]) },
      { key: "replies", label: "Prospects ayant répondu", value: n(replies["c"]) },
      { key: "opportunities", label: "Opportunités ouvertes dans la période", value: oppCount },
      { key: "quotes_accepted", label: "Devis acceptés (opportunités distinctes)", value: n(accepted["c"]) },
      { key: "conversion", label: "Taux de conversion (cohorte des opportunités de la période)", value: oppCount === 0 ? 0 : Math.round((n(opps["accepted"]) / oppCount) * 1000) / 10, unit: "percent", note: "Opportunités de la période dont le devis est accepté, sur les opportunités de la période." },
    ],
    finance,
    delivery: [
      { key: "active", label: "Projets actifs (état actuel)", value: n(snapshot["active"]) },
      { key: "finished", label: "Projets livrés dans la période", value: n(delivered["c"]) },
      { key: "avg_days", label: "Délai moyen de réalisation (jours, projets livrés dans la période)", value: Math.round(n(delivered["avg_days"]) * 10) / 10, unit: "days" },
      { key: "blocked", label: "Projets bloqués (état actuel)", value: n(snapshot["blocked"]) },
    ],
  };
}

/** Une cellule qui commencerait par = + - @ (ou tabulation / retour) serait interprétée comme une formule par un tableur : on la neutralise. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(rows: readonly (readonly unknown[])[]): string { return `﻿${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`; }

export function reportRows(r: AnalyticsReport): (string | number)[][] {
  const out: (string | number)[][] = [["Section", "Indicateur", "Valeur", "Unité", "Devise"]];
  const add = (section: string, ms: Metric[]) => { for (const m of ms) out.push([section, m.label, m.value, m.unit ?? "nombre", ""]); };
  add("Prospection", r.prospecting);
  for (const s of r.sectors) out.push(["Prospection", `Secteur : ${s.sector}`, s.count, "nombre", ""]);
  add("Production", r.production); add("Commercial", r.commercial);
  if (r.finance) {
    out.push(["Finances", "Paiements confirmés", r.finance.confirmedPayments, "nombre", ""]);
    for (const [label, list] of [["Chiffre d'affaires encaissé", r.finance.revenue], ["Acomptes confirmés", r.finance.deposits], ["Solde restant dû", r.finance.remaining]] as const) for (const m of list) out.push(["Finances", label, m.amount, "unités mineures", m.currency]);
  }
  add("Livraison", r.delivery);
  return out;
}
