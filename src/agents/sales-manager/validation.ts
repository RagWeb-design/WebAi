import { computeTotals } from "./pricing";
import { applyBps } from "./money";
import type { QuoteLine, QuoteVersion } from "./types";

/**
 * Contrôles d'un devis avant validation humaine (miroir de agency.sales_version_problems, pour l'aperçu et les tests). La base refuse de toute façon.
 */
const PLACEHOLDER = /\{\{[^}]*\}\}/;

export function quoteProblems(v: Pick<QuoteVersion, "projectDescription" | "paymentTerms" | "particularConditions" | "client" | "validUntil" | "lines">, today: Date = new Date(), openUnpriced = 0): string[] {
  const out: string[] = [];
  const t = computeTotals(v.lines);
  if (!v.lines.some((l) => l.kind === "item" && l.billing === "one_time")) out.push("aucune prestation ponctuelle");
  if (t.total <= 0) out.push("le total doit être strictement positif");
  if (!v.projectDescription.trim()) out.push("description du projet absente");
  if (!v.paymentTerms.trim()) out.push("conditions de paiement absentes");
  if (!v.client.companyName.trim()) out.push("nom du client absent");
  const day = today.toISOString().slice(0, 10);
  if (v.validUntil < day) out.push("date d'expiration dépassée");
  if ([v.projectDescription, v.paymentTerms, v.particularConditions ?? "", ...v.lines.flatMap((l) => [l.label, l.description ?? ""])].some((s) => PLACEHOLDER.test(s))) out.push("emplacement « {{…}} » non renseigné");
  const base = v.lines.filter((l) => l.kind === "item" && l.billing === "one_time").reduce((s, l) => s + l.lineTotal, 0);
  for (const l of v.lines) if (l.kind === "discount" && l.discountCode && !l.priceOverridden && l.unitAmount !== -applyBps(base, l.discountBps ?? 0)) out.push(`ligne ${l.position} : montant de remise incohérent`);
  for (const l of v.lines) if (l.kind === "item" && l.catalogItemId === null && !l.priceOverridden) out.push(`ligne ${l.position} : prix libre sans dérogation`);
  if (openUnpriced > 0) out.push("des prestations demandées restent à chiffrer");
  return out;
}

/** Lignes dont le prix s'écarte du catalogue (dérogations humaines) : à afficher et à journaliser. */
export const overriddenLines = (lines: readonly QuoteLine[]): QuoteLine[] => lines.filter((l) => l.priceOverridden);
