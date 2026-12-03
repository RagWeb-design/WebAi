import { hashInput } from "@/core/jobs";
import { applyBps } from "./money";
import type { Billing, Discount, PriceItem, ProjectType, QuoteLine, SalesSettings } from "./types";

/**
 * Moteur de tarification CONFIGURABLE. Aucun prix n'est inventé : tout montant vient du catalogue configuré par un administrateur, dans la devise du devis
 * (aucun taux de change). Ce qui n'a pas de tarif est signalé comme « à chiffrer par un humain », jamais estimé.
 */

export const PRICING_VERSION = "1.0.0";

const norm = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export interface PlanInput {
  confirmed: Partial<Record<string, unknown>>;       // valeurs CONFIRMÉES uniquement
  catalog: readonly PriceItem[];
  discounts: readonly Discount[];
  settings: SalesSettings;
  currency: string;
  /** Remises demandées pour l'agent (codes du catalogue) ; celles non autorisées sont refusées. */
  discountCodes?: readonly string[];
}
export interface PlanResult {
  lines: QuoteLine[];
  /** Ce qui empêche un devis complet : l'agent ouvre un point bloquant pour chacun. */
  unpriced: { key: string; label: string; reason: string }[];
  /** Remises refusées (non autorisées, inconnues, plafond) : jamais appliquées. */
  rejectedDiscounts: { code: string; reason: string }[];
  fatal: string | null;
}

const appliesTo = (it: PriceItem, pt: ProjectType | null): boolean => it.projectTypes.length === 0 || (pt !== null && it.projectTypes.includes(pt));

function makeLine(position: number, it: PriceItem, quantity: number, currency: string, from: string): QuoteLine | null {
  const price = it.prices[currency];
  if (price === undefined) return null;
  return {
    position, kind: "item", itemCode: it.code, label: it.label, description: it.description, quantity, unitAmount: price, billing: it.billing, lineTotal: quantity * price,
    catalogItemId: it.id, discountCode: null, discountBps: null, priceOverridden: false, overrideReason: null, fromRequirement: from,
  };
}

export function planQuote(i: PlanInput): PlanResult {
  const res: PlanResult = { lines: [], unpriced: [], rejectedDiscounts: [], fatal: null };
  const projectType = (i.confirmed["project_type"] as ProjectType | undefined) ?? null;
  if (!projectType) { res.fatal = "Type de site non confirmé : aucun devis."; return res; }
  const active = i.catalog.filter((c) => c.active);

  // prestation de base : la plus spécifique au type de projet ; ambiguïté = un humain tranche
  const bases = active.filter((c) => c.kind === "base" && appliesTo(c, projectType));
  const specific = bases.filter((c) => c.projectTypes.length > 0);
  const pool = specific.length > 0 ? specific : bases;
  if (pool.length === 0) { res.fatal = `Aucune prestation de base configurée pour « ${projectType} » : un administrateur doit la définir.`; return res; }
  if (pool.length > 1) { res.fatal = `Plusieurs prestations de base possibles pour « ${projectType} » (${pool.map((p) => p.code).join(", ")}) : un humain choisit.`; return res; }
  const base = pool[0]!;
  const baseLine = makeLine(1, base, 1, i.currency, "project_type");
  if (!baseLine) { res.fatal = `Aucun tarif en ${i.currency} pour « ${base.code} » : aucune conversion n'est faite, un administrateur doit le configurer.`; return res; }
  res.lines.push(baseLine);

  // pages supplémentaires
  const pages = i.confirmed["page_count"] as number | undefined;
  if (pages === undefined) { res.fatal = "Nombre de pages non confirmé : aucun devis."; return res; }
  const extra = Math.max(0, pages - (base.includedPages ?? 0));
  if (extra > 0) {
    const cands = active.filter((c) => c.kind === "extra_page" && appliesTo(c, projectType));
    const it = cands.find((c) => c.projectTypes.length > 0) ?? cands[0];
    const line = it && extra >= it.minQty && extra <= it.maxQty ? makeLine(res.lines.length + 1, it, extra, i.currency, "page_count") : null;
    if (line) res.lines.push(line);
    else res.unpriced.push({ key: "unpriced:pages", label: `${extra} page(s) supplémentaire(s)`, reason: !it ? "aucune page supplémentaire au catalogue" : extra < it.minQty || extra > it.maxQty ? "quantité hors limites du catalogue" : `aucun tarif en ${i.currency}` });
  }

  // fonctionnalités confirmées : correspondance EXACTE (code ou libellé) avec le catalogue, jamais approximative
  const features = (i.confirmed["features"] as string[] | undefined) ?? [];
  const used = new Set<string>();
  for (const f of features) {
    const n = norm(f);
    const it = active.find((c) => !["base", "extra_page"].includes(c.kind) && appliesTo(c, projectType) && (norm(c.code) === n || norm(c.label) === n));
    if (!it) { res.unpriced.push({ key: `unpriced:${n.replace(/ /g, "-").slice(0, 60)}`, label: f, reason: "aucune prestation correspondante au catalogue" }); continue; }
    if (used.has(it.code)) continue;
    const line = makeLine(res.lines.length + 1, it, 1, i.currency, "features");
    if (!line) { res.unpriced.push({ key: `unpriced:${it.code}`, label: f, reason: `aucun tarif en ${i.currency}` }); continue; }
    used.add(it.code);
    res.lines.push(line);
  }

  // remises : seulement celles du catalogue, autorisées à l'agent, dans son plafond
  const baseOneTime = res.lines.filter((l) => l.billing === "one_time").reduce((s, l) => s + l.lineTotal, 0);
  let usedBps = 0;
  for (const code of i.discountCodes ?? []) {
    const d = i.discounts.find((x) => x.code === code);
    if (!d || !d.active) { res.rejectedDiscounts.push({ code, reason: "remise inconnue ou inactive" }); continue; }
    if (!d.agentApplicable) { res.rejectedDiscounts.push({ code, reason: "remise réservée à un humain" }); continue; }
    if (usedBps + d.percentBps > i.settings.agentMaxDiscountBps) { res.rejectedDiscounts.push({ code, reason: "plafond de remise de l'agent dépassé" }); continue; }
    usedBps += d.percentBps;
    const amount = -applyBps(baseOneTime, d.percentBps);
    res.lines.push({
      position: res.lines.length + 1, kind: "discount", itemCode: null, label: d.label, description: d.description, quantity: 1, unitAmount: amount, billing: "one_time", lineTotal: amount,
      catalogItemId: null, discountCode: d.code, discountBps: d.percentBps, priceOverridden: false, overrideReason: null, fromRequirement: null,
    });
  }
  return res;
}

/** Empreinte des ENTRÉES d'un devis généré : mêmes entrées = même brouillon (idempotence). Les dates en sont exclues. */
export function planSourceHash(i: PlanInput, extra: Record<string, unknown> = {}): string {
  const used = i.catalog.filter((c) => c.active).map((c) => ({ code: c.code, kind: c.kind, p: c.prices[i.currency] ?? null, inc: c.includedPages, pt: c.projectTypes, min: c.minQty, max: c.maxQty, b: c.billing }));
  return hashInput({
    v: PRICING_VERSION, currency: i.currency, confirmed: i.confirmed, items: used,
    discounts: i.discounts.filter((d) => (i.discountCodes ?? []).includes(d.code)).map((d) => [d.code, d.percentBps, d.agentApplicable, d.active]),
    cap: i.settings.agentMaxDiscountBps, ...extra,
  });
}

export interface Totals { subtotal: number; discountTotal: number; total: number; recurringMonthly: number; recurringYearly: number }
/** Miroir de agency.sales_version_totals. */
export function computeTotals(lines: readonly Pick<QuoteLine, "kind" | "billing" | "lineTotal">[]): Totals {
  const sum = (f: (l: (typeof lines)[number]) => boolean) => lines.filter(f).reduce((s, l) => s + l.lineTotal, 0);
  const subtotal = sum((l) => l.kind === "item" && l.billing === "one_time");
  const discountTotal = sum((l) => l.kind === "discount");
  return {
    subtotal, discountTotal, total: subtotal + discountTotal,
    recurringMonthly: sum((l) => l.kind === "item" && l.billing === "monthly"),
    recurringYearly: sum((l) => l.kind === "item" && l.billing === "yearly"),
  };
}
export const BILLING_SUFFIX: Record<Billing, string> = { one_time: "", monthly: " / mois", yearly: " / an" };
