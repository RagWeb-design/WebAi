import { hashInput } from "@/core/jobs";
import { depositRequired, formatMoney } from "./money";
import { PdfDoc } from "./pdf";
import { computeTotals, PRICING_VERSION } from "./pricing";
import {
  BILLING_LABEL, PROJECT_TYPE_LABEL, VERSION_STATUS_LABEL,
  type ClientSnapshot, type Currency, type ProjectType, type QuoteLine, type QuoteVersion, type SalesSettings,
} from "./types";

export const QUOTE_GENERATOR_VERSION = `quote-${PRICING_VERSION}`;

const addDays = (d: Date, n: number): string => new Date(d.getTime() + n * 86400000).toISOString().slice(0, 10);

/**
 * Contenu d'un brouillon généré à partir de VALEURS CONFIRMÉES et des réglages. Rien n'est inventé : un délai inconnu reste « à convenir ».
 */
export function composeDraftContent(i: {
  confirmed: Partial<Record<string, unknown>>;
  settings: SalesSettings;
  currency: Currency;
  now: Date;
  lines: readonly QuoteLine[];
  depositBps: number;
  channels: ClientSnapshot["channels"];
  sector: string | null;
}): {
  projectDescription: string; validUntil: string; paymentTerms: string; deliveryDays: number | null; particularConditions: string | null;
  client: ClientSnapshot; requirementsSnapshot: Record<string, unknown>;
} {
  const c = i.confirmed;
  const pt = c["project_type"] as ProjectType;
  const company = String(c["company_name"] ?? "");
  const parts = [`Création d'un ${PROJECT_TYPE_LABEL[pt].toLowerCase()} pour ${company}.`];
  if (c["site_goal"]) parts.push(`Objectif du site : ${String(c["site_goal"])}.`.replace(/\.\.$/, "."));
  if (c["page_count"]) parts.push(`Nombre de pages : ${String(c["page_count"])}.`);
  if (Array.isArray(c["languages"])) parts.push(`Langues : ${(c["languages"] as string[]).join(", ")}.`);
  if (Array.isArray(c["features"])) parts.push(`Fonctionnalités demandées : ${(c["features"] as string[]).join(", ")}.`);
  if (c["special_needs"]) parts.push(`Besoins particuliers : ${String(c["special_needs"])}.`.replace(/\.\.$/, "."));
  const totals = computeTotals(i.lines);
  const dep = totals.total > 0 ? depositRequired(totals.total, i.depositBps) : 0;
  const paymentTerms =
    `Acompte de ${i.depositBps / 100} % (${formatMoney(dep, i.currency)}) à verser après acceptation du devis ; il n'est pris en compte qu'une fois vérifié et confirmé par l'agence. ${i.settings.balanceTerms}`;
  const snapshot: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(c)) snapshot[k] = v;
  return {
    projectDescription: parts.join(" "),
    validUntil: addDays(i.now, i.settings.quoteValidityDays),
    paymentTerms,
    deliveryDays: i.settings.defaultDeliveryDays,
    particularConditions: i.settings.particularConditions,
    client: { companyName: company, contactName: (c["contact_name"] as string | undefined) ?? null, channels: i.channels, sector: i.sector },
    requirementsSnapshot: snapshot,
  };
}

/** Contenu canonique (ce qui est signé par l'empreinte) : numéro, version, client, textes, lignes, totaux, devise, acompte. */
export function canonicalContent(v: Pick<QuoteVersion, "number" | "version" | "currency" | "depositBps" | "projectDescription" | "validUntil" | "paymentTerms" | "deliveryDays" | "particularConditions" | "client" | "lines" | "subtotal" | "discountTotal" | "total" | "recurringMonthly" | "recurringYearly">): unknown {
  return {
    number: v.number, version: v.version, currency: v.currency, depositBps: v.depositBps, description: v.projectDescription, validUntil: v.validUntil,
    paymentTerms: v.paymentTerms, deliveryDays: v.deliveryDays, particular: v.particularConditions, client: v.client,
    lines: [...v.lines].sort((a, b) => a.position - b.position).map((l) => ({
      p: l.position, k: l.kind, code: l.itemCode, label: l.label, desc: l.description, q: l.quantity, u: l.unitAmount, b: l.billing, t: l.lineTotal,
      dc: l.discountCode, db: l.discountBps, ov: l.priceOverridden, or: l.overrideReason,
    })),
    totals: { subtotal: v.subtotal, discount: v.discountTotal, total: v.total, monthly: v.recurringMonthly, yearly: v.recurringYearly },
  };
}
export const contentHash = (v: Parameters<typeof canonicalContent>[0]): string => hashInput(canonicalContent(v));

/** Vrai si la version est intègre : lignes cohérentes, totaux recalculés égaux, empreinte (si posée) égale au contenu actuel. */
export function verifyIntegrity(v: QuoteVersion): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  for (const l of v.lines) {
    if (l.kind === "item" && l.lineTotal !== l.quantity * l.unitAmount) problems.push(`ligne ${l.position} : total incohérent`);
  }
  const t = computeTotals(v.lines);
  if (t.subtotal !== v.subtotal || t.discountTotal !== v.discountTotal || t.total !== v.total) problems.push("totaux incohérents avec les lignes");
  if (v.contentHash !== null && v.contentHash !== contentHash(v)) problems.push("l'empreinte ne correspond plus au contenu (modification détectée)");
  return { ok: problems.length === 0, problems };
}

export const isExpired = (validUntil: string, today: Date = new Date()): boolean => validUntil < today.toISOString().slice(0, 10);

export interface QuoteDocContext {
  currency: Currency;
  agencyName: string | null;
  quoteNumber: string;
  createdAt: string;
  paidSummary?: { confirmed: number; remaining: number } | null;
}

export function quoteRows(v: QuoteVersion, cur: Currency): { label: string; qty: string; unit: string; total: string; note: string }[] {
  return [...v.lines].sort((a, b) => a.position - b.position).map((l) => ({
    label: l.label,
    qty: l.kind === "discount" ? "" : String(l.quantity),
    unit: l.kind === "discount" ? (l.discountBps ? `${l.discountBps / 100} %` : "") : formatMoney(l.unitAmount, cur),
    total: formatMoney(l.lineTotal, cur) + (l.billing === "one_time" ? "" : ` ${BILLING_LABEL[l.billing]}`),
    note: l.priceOverridden ? `Prix dérogatoire : ${l.overrideReason ?? ""}` : "",
  }));
}

/** Devis texte (impression simple et corps du PDF). */
export function renderQuoteText(v: QuoteVersion, ctx: QuoteDocContext): string {
  const cur = ctx.currency;
  const out: string[] = [];
  out.push(`DEVIS ${v.number} - version ${v.version}`, `Statut : ${VERSION_STATUS_LABEL[v.status]}`, `Créé le ${ctx.createdAt.slice(0, 10)} - valable jusqu'au ${v.validUntil}`);
  if (v.status === "draft") out.push("BROUILLON : non validé, non envoyé, sans valeur contractuelle.");
  out.push("", `Client : ${v.client.companyName}${v.client.contactName ? ` (contact : ${v.client.contactName})` : ""}`);
  for (const ch of v.client.channels) out.push(`  ${ch.channel} : ${ch.value}`);
  out.push("", "Projet :", v.projectDescription, "", "Prestations :");
  for (const r of quoteRows(v, cur)) out.push(`- ${r.label}${r.qty ? ` x ${r.qty}` : ""}${r.unit ? ` @ ${r.unit}` : ""} = ${r.total}${r.note ? ` (${r.note})` : ""}`);
  out.push("", `Sous-total : ${formatMoney(v.subtotal, cur)}`);
  if (v.discountTotal !== 0) out.push(`Réductions : ${formatMoney(v.discountTotal, cur)}`);
  out.push(`TOTAL : ${formatMoney(v.total, cur)}`);
  if (v.recurringMonthly) out.push(`Récurrent mensuel : ${formatMoney(v.recurringMonthly, cur)}`);
  if (v.recurringYearly) out.push(`Récurrent annuel : ${formatMoney(v.recurringYearly, cur)}`);
  out.push("", `Conditions de paiement : ${v.paymentTerms}`, `Délai prévisionnel : ${v.deliveryDays ? `${v.deliveryDays} jours` : "à convenir"}`);
  if (v.particularConditions) out.push(`Conditions particulières : ${v.particularConditions}`);
  if (v.contentHash) out.push("", `Empreinte du contenu (SHA-256) : ${v.contentHash}`);
  return out.join("\n");
}

export function renderQuotePdf(v: QuoteVersion, ctx: QuoteDocContext): Buffer {
  const cur = ctx.currency;
  const doc = new PdfDoc(`${v.number} v${v.version}${ctx.agencyName ? ` - ${ctx.agencyName}` : ""}`);
  if (ctx.agencyName) doc.line(ctx.agencyName, { font: "F2", size: 12 });
  doc.line(`DEVIS ${v.number} - version ${v.version}`, { font: "F2", size: 18, gap: 8 });
  if (v.status === "draft") doc.line("BROUILLON - non validé, non envoyé, sans valeur contractuelle", { font: "F2", size: 11, gray: 0.5 });
  else doc.line(`Statut : ${VERSION_STATUS_LABEL[v.status]}`, { size: 10 });
  doc.line(`Créé le ${ctx.createdAt.slice(0, 10)}  -  Valable jusqu'au ${v.validUntil}`, { size: 10 });
  doc.rule();
  doc.line("Client", { font: "F2", size: 11 });
  doc.line(v.client.companyName + (v.client.contactName ? `  (contact : ${v.client.contactName})` : ""), { size: 10 });
  for (const ch of v.client.channels) doc.line(`${ch.channel} : ${ch.value}`, { size: 9, x: 10, gray: 0.3 });
  doc.space();
  doc.line("Description du projet", { font: "F2", size: 11 });
  doc.para(v.projectDescription, { size: 10 });
  doc.space();
  doc.line("Détail des prestations", { font: "F2", size: 11 });
  const W = doc.monoWidth(8);
  const row = (a: string, q: string, u: string, t: string) => {
    const right = (s: string, n: number) => s.padStart(n);
    const tail = `${right(q, 4)} ${right(u, 14)} ${right(t, 16)}`;
    const labelW = Math.max(10, W - tail.length - 1);
    return [a.slice(0, labelW).padEnd(labelW) + " " + tail];
  };
  doc.line(row("Prestation", "Qté", "Prix unit.", "Total")[0]!, { font: "F3", size: 8, gray: 0.3 });
  for (const r of quoteRows(v, cur)) {
    doc.line(row(r.label, r.qty, r.unit, r.total)[0]!, { font: "F3", size: 8 });
    if (r.note) doc.line(`   ${r.note}`, { font: "F3", size: 7, gray: 0.4 });
  }
  doc.rule();
  doc.line(`Sous-total : ${formatMoney(v.subtotal, cur)}`, { size: 10 });
  if (v.discountTotal !== 0) doc.line(`Réductions : ${formatMoney(v.discountTotal, cur)}`, { size: 10 });
  doc.line(`TOTAL : ${formatMoney(v.total, cur)}`, { font: "F2", size: 13, gap: 6 });
  if (v.recurringMonthly) doc.line(`Récurrent mensuel : ${formatMoney(v.recurringMonthly, cur)}`, { size: 10 });
  if (v.recurringYearly) doc.line(`Récurrent annuel : ${formatMoney(v.recurringYearly, cur)}`, { size: 10 });
  doc.space();
  doc.line("Conditions de paiement", { font: "F2", size: 11 });
  doc.para(v.paymentTerms, { size: 10 });
  doc.line(`Acompte : ${v.depositBps / 100} % du total, solde avant la mise en ligne et la livraison.`, { size: 9, gray: 0.3 });
  doc.line(`Délai prévisionnel : ${v.deliveryDays ? `${v.deliveryDays} jours après l'acompte confirmé` : "à convenir"}`, { size: 10 });
  if (v.particularConditions) { doc.space(4); doc.line("Conditions particulières", { font: "F2", size: 11 }); doc.para(v.particularConditions, { size: 10 }); }
  if (v.contentHash) { doc.space(6); doc.para(`Empreinte du contenu (SHA-256) : ${v.contentHash}`, { font: "F3", size: 7, gray: 0.4 }); }
  return doc.build();
}
