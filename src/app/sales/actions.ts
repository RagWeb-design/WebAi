"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { SalesManagerAgent } from "@/agents/sales-manager/agent";
import { SalesAdminRepository } from "@/agents/sales-manager/repository";
import { applyBps, MoneyError, parseMoneyInput } from "@/agents/sales-manager/money";
import { DECISION_CHANNELS, FIELDS, PRICE_KINDS, PROJECT_TYPES, VERIFICATION_METHODS, type QuoteLine, type SalesStatus, STATUSES } from "@/agents/sales-manager/types";
import { parseRequirementValue } from "@/agents/sales-manager/qualification";
import { hashInput } from "@/core/jobs";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { processNextJob } from "@/runners/worker";

/**
 * Actions du tableau de bord Sales Manager.
 *  - PRÉPARER (accueil, qualification, devis brouillon, dossier de transfert, échéances) : l'agent `follow_up` (rôle `app_prospecting`). Il propose, il ne décide de rien.
 *  - TOUS les actes engageants (confirmer une information, valider/envoyer un devis, enregistrer l'accord du client, déclarer/confirmer/rejeter un paiement,
 *    valider un transfert, fixer les tarifs…) : rôle `app_admin` avec l'identité de l'humain déclaré. La base refuse tout autre chemin.
 * Aucun envoi, aucun paiement réel, aucun prélèvement, aucune infrastructure.
 */

const uuid = z.string().uuid();
type Outcome = { ok: string } | { error: string };

async function finish(target: string, run: () => Promise<Outcome>): Promise<never> {
  let out: Outcome;
  try {
    out = await run();
  } catch (e) {
    out = { error: e instanceof MoneyError || e instanceof Error ? e.message : "Erreur inattendue." };
  }
  return redirect(`${target}?${new URLSearchParams(out).toString()}`);
}
async function human(): Promise<SalesAdminRepository> {
  const { db, adminUserId } = await getAppDb();
  return new SalesAdminRepository(asRole(db, "app_admin", { adminUserId }), adminUserId);
}
const back = (oppId: string) => `/sales/${oppId}`;
const invalid = (target = "/sales") => redirect(`${target}?error=Demande%20invalide.`);
const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).optional().transform((v) => (v === "" || v === undefined ? undefined : v));

// ============================================================ agent : préparer ============================================================

async function runAgent(payload: Record<string, unknown>, businessId: string | null): Promise<{ ok: boolean; message: string }> {
  const { db } = await getAppDb();
  const prospecting = asRole(db, "app_prospecting");
  const input = { ...payload, at: Date.now() };
  await prospecting.query("select agency.enqueue_job('follow_up', $1::uuid, null, $2::jsonb, $3, $4)", [businessId, JSON.stringify(payload), `sales-manual-${hashInput(input)}`, hashInput(input)]);
  const agent = new SalesManagerAgent({ db: prospecting });
  const r = await processNextJob({ db: prospecting, handlers: { follow_up: agent }, allowedSteps: ["follow_up"], workerId: "dev-sales" });
  if (!r) return { ok: false, message: "Aucune tâche à traiter." };
  if (r.outcome === "done") return { ok: true, message: "" };
  const err = (await prospecting.query<{ last_error: string | null }>("select last_error from agency.jobs where id = $1", [r.jobId])).rows[0]?.last_error;
  return { ok: false, message: err ?? r.error ?? "La préparation n'a pas abouti." };
}

/** Accueille les prospects « intéressés » (Outreach) : une opportunité chacun, qualifiée à partir des seules données connues (déduit / inconnu). */
export async function intake(): Promise<void> {
  await finish("/sales", async () => {
    const r = await runAgent({ action: "intake" }, null);
    return r.ok ? { ok: "Prospects intéressés accueillis : vérifiez et confirmez les besoins avec le client." } : { error: r.message };
  });
}
export async function scanQuotes(): Promise<void> {
  await finish("/sales", async () => {
    const r = await runAgent({ action: "scan" }, null);
    return r.ok ? { ok: "Échéances des devis examinées (une alerte par devis au plus)." } : { error: r.message };
  });
}
const oppForm = z.object({ opportunityId: uuid, businessId: uuid });
export async function qualify(formData: FormData): Promise<void> {
  const p = oppForm.safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    const r = await runAgent({ action: "qualify", opportunityId: p.data!.opportunityId }, p.data!.businessId);
    return r.ok ? { ok: "Qualification mise à jour (déduit / inconnu : rien n'est confirmé sans vous)." } : { error: r.message };
  });
}
export async function prepareProposal(formData: FormData): Promise<void> {
  const p = oppForm.extend({ discount: optText(60), force: optText(10) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    const payload = { action: "prepare_proposal", opportunityId: p.data!.opportunityId, ...(p.data!.discount ? { discountCodes: [p.data!.discount] } : {}), ...(p.data!.force ? { force: `ui-${Date.now()}` } : {}) };
    const r = await runAgent(payload, p.data!.businessId);
    return r.ok ? { ok: "Brouillon de devis préparé aux tarifs du catalogue : relisez-le, puis validez-le. Il n'est ni validé, ni envoyé." } : { error: r.message };
  });
}
export async function prepareHandoff(formData: FormData): Promise<void> {
  const p = oppForm.safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    const r = await runAgent({ action: "prepare_handoff", opportunityId: p.data!.opportunityId }, p.data!.businessId);
    return r.ok ? { ok: "Dossier de transfert préparé : un humain doit le valider. Aucune infrastructure n'est créée." } : { error: r.message };
  });
}

// ============================================================ humain : ouverture, conditions, statut ============================================================

export async function openOpportunity(formData: FormData): Promise<void> {
  const p = z.object({ businessId: uuid, currency: z.string().length(3), depositPercent: z.coerce.number().min(50).max(100) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  let id: string | null = null;
  await finish("/sales", async () => {
    const o = await (await human()).openWith(p.data!.businessId, { currency: p.data!.currency, depositBps: Math.round(p.data!.depositPercent * 100) });
    id = o.id;
    return { ok: "Opportunité ouverte." };
  });
  if (id) redirect(back(id));
}
export async function changeTerms(formData: FormData): Promise<void> {
  const p = z.object({ opportunityId: uuid, currency: z.string().length(3), depositPercent: z.coerce.number().min(50).max(100) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    await (await human()).changeTerms(p.data!.opportunityId, { currency: p.data!.currency, depositBps: Math.round(p.data!.depositPercent * 100) });
    return { ok: "Conditions mises à jour (devise et acompte ne changent plus dès qu'un devis existe)." };
  });
}
export async function transition(formData: FormData): Promise<void> {
  const p = z.object({
    opportunityId: uuid, to: z.enum(STATUSES), reason: optText(500), confirm: z.string().optional(),
  }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  const to = p.data!.to as SalesStatus;
  await finish(back(p.data!.opportunityId), async () => {
    if ((to === "lost" || to === "cancelled") && (!p.data!.reason || p.data!.confirm !== "yes")) return { error: "Indiquez un motif et cochez la confirmation." };
    await (await human()).transition(p.data!.opportunityId, to, to === "lost" ? { lostReason: p.data!.reason } : to === "cancelled" ? { cancelReason: p.data!.reason } : {});
    return { ok: "Statut mis à jour." };
  });
}

// ============================================================ humain : besoins ============================================================

export async function confirmRequirement(formData: FormData): Promise<void> {
  const p = z.object({ opportunityId: uuid, field: z.enum(FIELDS), value: text(2000), source: z.enum(["client_statement", "human_entry"]), sourceRef: optText(300), note: optText(500) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    const raw = p.data!.value;
    const value = parseRequirementValue(p.data!.field, parseFormValue(p.data!.field, raw));
    await (await human()).confirm(p.data!.opportunityId, { field: p.data!.field, value, sourceKind: p.data!.source, sourceRef: p.data!.sourceRef ?? null, note: p.data!.note ?? null });
    return { ok: "Information confirmée (source consignée)." };
  });
}
export async function markUnknown(formData: FormData): Promise<void> {
  const p = z.object({ opportunityId: uuid, field: z.enum(FIELDS) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    await (await human()).markUnknown(p.data!.opportunityId, p.data!.field);
    return { ok: "Information retirée : elle redevient « inconnue »." };
  });
}
/** Saisie texte → valeur typée selon le champ (listes séparées par des virgules, nombres, canaux « canal:valeur »). */
function parseFormValue(field: (typeof FIELDS)[number], raw: string): unknown {
  switch (field) {
    case "page_count": return Number(raw);
    case "features": case "languages": return raw.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
    case "contact_channels": return raw.split(/[;\n]+/).map((s) => s.trim()).filter(Boolean).map((s) => { const i = s.indexOf(":"); return { channel: s.slice(0, i).trim(), value: s.slice(i + 1).trim() }; });
    case "budget": { const m = raw.match(/^([\d\s.,]+)\s*([A-Za-z]{3})$/); return m ? { amount: Number(m[1]!.replace(/[\s]/g, "").replace(",", ".")), currency: m[2]!.toUpperCase() } : raw; }
    default: return raw;
  }
}

// ============================================================ humain : devis ============================================================

const ver = z.object({ opportunityId: uuid, versionId: uuid });
export async function editDraft(formData: FormData): Promise<void> {
  const p = ver.extend({ projectDescription: text(4000), paymentTerms: text(2000), validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), deliveryDays: z.string().optional(), particularConditions: optText(3000) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    const d = p.data!.deliveryDays?.trim();
    await (await human()).editDraftTexts(p.data!.versionId, { projectDescription: p.data!.projectDescription, paymentTerms: p.data!.paymentTerms, validUntil: p.data!.validUntil, deliveryDays: d ? Number(d) : null, particularConditions: p.data!.particularConditions ?? null });
    return { ok: "Brouillon modifié. Les montants se recalculent depuis les lignes." };
  });
}
export async function addCatalogLine(formData: FormData): Promise<void> {
  const p = ver.extend({ itemCode: text(60), quantity: z.coerce.number().int().min(1).max(1000) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    const h = await human();
    const [v, catalog] = [await h.version(p.data!.versionId), await h.catalog()];
    const it = catalog.find((c) => c.code === p.data!.itemCode && c.active);
    if (!v || !it) return { error: "Prestation ou version introuvable." };
    const price = it.prices[v.currency];
    if (price === undefined) return { error: `Aucun tarif en ${v.currency} pour cette prestation : configurez-le dans « Tarifs » (aucune conversion n'est faite).` };
    await h.addLine(v.id, { kind: "item", itemCode: it.code, label: it.label, description: it.description, quantity: p.data!.quantity, unitAmount: price, billing: it.billing, catalogItemId: it.id, discountCode: null, discountBps: null, priceOverridden: false, overrideReason: null, fromRequirement: null });
    return { ok: "Ligne ajoutée au tarif du catalogue." };
  });
}
export async function addFreeLine(formData: FormData): Promise<void> {
  const p = ver.extend({ label: text(200), amount: text(30), quantity: z.coerce.number().int().min(1).max(1000), reason: text(500) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    const h = await human();
    const v = await h.version(p.data!.versionId);
    if (!v) return { error: "Version introuvable." };
    const cur = (await h.currencies()).find((c) => c.code === v.currency);
    const unit = parseMoneyInput(p.data!.amount, cur ?? { minorUnits: 0 });
    await h.addLine(v.id, { kind: "item", itemCode: null, label: p.data!.label, description: null, quantity: p.data!.quantity, unitAmount: unit, billing: "one_time", catalogItemId: null, discountCode: null, discountBps: null, priceOverridden: true, overrideReason: p.data!.reason, fromRequirement: null });
    return { ok: "Ligne dérogatoire ajoutée : justification consignée dans l'historique." };
  });
}
export async function addDiscountLine(formData: FormData): Promise<void> {
  const p = ver.extend({ discountCode: text(60) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    const h = await human();
    const v = await h.version(p.data!.versionId);
    const d = (await h.discounts()).find((x) => x.code === p.data!.discountCode && x.active);
    if (!v || !d) return { error: "Remise ou version introuvable." };
    const base = v.lines.filter((l) => l.kind === "item" && l.billing === "one_time").reduce((s, l) => s + l.lineTotal, 0);
    const amount = -applyBps(base, d.percentBps);
    const line: Omit<QuoteLine, "position" | "lineTotal"> = { kind: "discount", itemCode: null, label: d.label, description: d.description, quantity: 1, unitAmount: amount, billing: "one_time", catalogItemId: null, discountCode: d.code, discountBps: d.percentBps, priceOverridden: false, overrideReason: null, fromRequirement: null };
    await h.addLine(v.id, line);
    return { ok: "Remise du catalogue appliquée." };
  });
}
export async function removeLine(formData: FormData): Promise<void> {
  const p = ver.extend({ position: z.coerce.number().int().min(1) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    await (await human()).removeLine(p.data!.versionId, p.data!.position);
    return { ok: "Ligne retirée du brouillon." };
  });
}
export async function validateVersion(formData: FormData): Promise<void> {
  const p = ver.safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    const hash = await (await human()).validateVersion(p.data!.versionId);
    return { ok: `Devis validé : contenu et prix désormais figés (empreinte ${hash.slice(0, 12)}…). Toute modification créera une nouvelle version.` };
  });
}
export async function withdrawVersion(formData: FormData): Promise<void> {
  const p = ver.safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    await (await human()).withdrawVersion(p.data!.versionId);
    return { ok: "Version retirée." };
  });
}
export async function reviseVersion(formData: FormData): Promise<void> {
  const p = ver.safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    await (await human()).reviseVersion(p.data!.versionId);
    return { ok: "Nouvelle version créée en brouillon (l'ancienne reste intacte)." };
  });
}
export async function markQuoteSent(formData: FormData): Promise<void> {
  const p = ver.extend({ confirm: z.literal("yes", { error: "Cochez la confirmation : vous déclarez avoir envoyé ce devis vous-même." }) }).safeParse(Object.fromEntries(formData));
  const o = uuid.safeParse(formData.get("opportunityId"));
  if (!o.success) invalid();
  await finish(back(o.data!), async () => {
    if (!p.success) return { error: p.error.issues[0]!.message };
    const h = await human();
    await h.markQuoteSent(p.data.versionId);
    await h.transition(p.data.opportunityId, "proposal_sent").catch(() => undefined);
    return { ok: "Devis déclaré envoyé manuellement. La plateforme n'envoie jamais rien." };
  });
}
export async function recordDecision(formData: FormData): Promise<void> {
  const p = ver.extend({ decision: z.enum(["accepted", "refused"]), decidedByName: text(120), channel: z.enum(DECISION_CHANNELS), evidence: text(2000), confirm: z.literal("yes", { error: "Cochez la confirmation : vous attestez que le client a bien donné cette réponse." }) }).safeParse(Object.fromEntries(formData));
  const o = uuid.safeParse(formData.get("opportunityId"));
  if (!o.success) invalid();
  await finish(back(o.data!), async () => {
    if (!p.success) return { error: p.error.issues[0]!.message };
    await (await human()).recordDecision({ versionId: p.data.versionId, decision: p.data.decision, decidedByName: p.data.decidedByName, channel: p.data.channel, evidence: p.data.evidence });
    return { ok: p.data.decision === "accepted" ? "Acceptation du client enregistrée pour cette version exacte du devis." : "Refus du client enregistré." };
  });
}

// ============================================================ humain : négociation, blocages ============================================================

export async function addNote(formData: FormData): Promise<void> {
  const p = z.object({ opportunityId: uuid, kind: z.enum(["client_request", "counter_offer", "concession", "our_response"]), body: text(3000) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    await (await human()).addNote(p.data!.opportunityId, { kind: p.data!.kind, body: p.data!.body });
    return { ok: "Note de négociation ajoutée." };
  });
}
export async function addBlocker(formData: FormData): Promise<void> {
  const p = z.object({ opportunityId: uuid, label: text(200), detail: optText(1000) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    await (await human()).addBlocker(p.data!.opportunityId, p.data!.label, p.data!.detail ?? null);
    return { ok: "Point bloquant ouvert." };
  });
}
export async function resolveBlocker(formData: FormData): Promise<void> {
  const p = z.object({ opportunityId: uuid, blockerId: uuid, note: text(500) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    await (await human()).resolveBlocker(p.data!.blockerId, p.data!.note);
    return { ok: "Point bloquant levé (consigné)." };
  });
}

// ============================================================ humain : paiements ============================================================

const PROOF_MIMES = ["application/pdf", "image/png", "image/jpeg", "image/webp"];
export async function declarePayment(formData: FormData): Promise<void> {
  const p = z.object({
    opportunityId: uuid, versionId: uuid, kind: z.enum(["deposit", "balance"]), method: text(40), reference: text(120), amount: text(30), payerName: optText(120), occurredOn: optText(10),
  }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    const h = await human();
    const opp = await h.opportunity(p.data!.opportunityId);
    if (!opp) return { error: "Opportunité introuvable." };
    const cur = (await h.currencies()).find((c) => c.code === opp.currency);
    const amount = parseMoneyInput(p.data!.amount, cur ?? { minorUnits: 0 });
    const id = await h.declarePayment({ opportunityId: opp.id, versionId: p.data!.versionId, kind: p.data!.kind, methodCode: p.data!.method, reference: p.data!.reference, amount, currency: opp.currency, payerName: p.data!.payerName ?? null, occurredOn: p.data!.occurredOn ?? null });
    const file = formData.get("proof");
    if (file instanceof File && file.size > 0) {
      if (!PROOF_MIMES.includes(file.type) || file.size > 5_000_000) return { error: "Paiement déclaré, mais la pièce jointe est refusée (PDF, PNG, JPEG ou WebP, 5 Mo au plus). Joignez-la ensuite." };
      const doc = await h.addDocument(opp.id, { kind: "payment_proof", filename: file.name.replace(/[/\\]/g, "_").slice(0, 120) || "preuve", mime: file.type, bytes: Buffer.from(await file.arrayBuffer()) });
      await h.attachProof(id, doc);
    }
    return { ok: "Paiement DÉCLARÉ. Il ne compte pour rien tant qu'un humain ne l'a pas vérifié et confirmé." };
  });
}
export async function attachProof(formData: FormData): Promise<void> {
  const p = z.object({ opportunityId: uuid, paymentId: uuid }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    const file = formData.get("proof");
    if (!(file instanceof File) || file.size === 0) return { error: "Choisissez un fichier." };
    if (!PROOF_MIMES.includes(file.type) || file.size > 5_000_000) return { error: "Format refusé (PDF, PNG, JPEG ou WebP, 5 Mo au plus)." };
    const h = await human();
    const doc = await h.addDocument(p.data!.opportunityId, { kind: "payment_proof", filename: file.name.replace(/[/\\]/g, "_").slice(0, 120) || "preuve", mime: file.type, bytes: Buffer.from(await file.arrayBuffer()) });
    await h.attachProof(p.data!.paymentId, doc);
    return { ok: "Pièce jointe enregistrée. Une preuve fournie par le client n'est PAS une confirmation bancaire." };
  });
}
export async function confirmPayment(formData: FormData): Promise<void> {
  const p = z.object({ opportunityId: uuid, paymentId: uuid, amount: text(30), verification: z.enum(VERIFICATION_METHODS), note: optText(500), confirm: z.literal("yes", { error: "Cochez la confirmation : vous avez vérifié la réception de l'argent." }) }).safeParse(Object.fromEntries(formData));
  const o = uuid.safeParse(formData.get("opportunityId"));
  if (!o.success) invalid();
  await finish(back(o.data!), async () => {
    if (!p.success) return { error: p.error.issues[0]!.message };
    const h = await human();
    const opp = await h.opportunity(p.data.opportunityId);
    const cur = (await h.currencies()).find((c) => c.code === opp?.currency);
    await h.confirmPayment(p.data.paymentId, { confirmedAmount: parseMoneyInput(p.data.amount, cur ?? { minorUnits: 0 }), verificationMethod: p.data.verification, note: p.data.note ?? null });
    return { ok: "Paiement CONFIRMÉ par un humain. Cette confirmation est définitive et consignée." };
  });
}
export async function rejectPayment(formData: FormData): Promise<void> {
  const p = z.object({ opportunityId: uuid, paymentId: uuid, reason: text(500) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    await (await human()).rejectPayment(p.data!.paymentId, p.data!.reason);
    return { ok: "Paiement rejeté (il ne compte pas, et reste dans l'historique)." };
  });
}

// ============================================================ humain : transfert ============================================================

export async function validateHandoff(formData: FormData): Promise<void> {
  const p = z.object({ opportunityId: uuid, handoffId: uuid, confirm: z.literal("yes", { error: "Cochez la confirmation de validation du transfert." }) }).safeParse(Object.fromEntries(formData));
  const o = uuid.safeParse(formData.get("opportunityId"));
  if (!o.success) invalid();
  await finish(back(o.data!), async () => {
    if (!p.success) return { error: p.error.issues[0]!.message };
    await (await human()).validateHandoff(p.data.handoffId);
    return { ok: "Transfert validé : le dossier est prêt pour le futur agent Client Onboarding. Rien n'a été créé ni déployé." };
  });
}
export async function withdrawHandoff(formData: FormData): Promise<void> {
  const p = z.object({ opportunityId: uuid, handoffId: uuid }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.opportunityId), async () => {
    await (await human()).withdrawHandoff(p.data!.handoffId);
    return { ok: "Transfert retiré." };
  });
}

// ============================================================ humain : configuration (tarifs, remises, réglages) ============================================================

const PRICING = "/sales/pricing";
export async function saveItem(formData: FormData): Promise<void> {
  const p = z.object({
    code: z.string().regex(/^[a-z0-9_]{2,40}$/), label: text(120), kind: z.enum(PRICE_KINDS), billing: z.enum(["one_time", "monthly", "yearly"]), unit: text(30), includedPages: z.string().optional(),
    projectTypes: z.array(z.enum(PROJECT_TYPES)).optional(), minQty: z.coerce.number().int().min(1).max(1000), maxQty: z.coerce.number().int().min(1).max(1000), description: optText(500), active: z.string().optional(),
  }).safeParse({ ...Object.fromEntries(formData), projectTypes: formData.getAll("projectTypes").map(String) });
  if (!p.success) invalid(PRICING);
  await finish(PRICING, async () => {
    const d = p.data!;
    await (await human()).upsertPriceItem({ code: d.code, label: d.label, kind: d.kind, billing: d.billing, unit: d.unit, projectTypes: d.projectTypes ?? [], includedPages: d.includedPages?.trim() ? Number(d.includedPages) : null, minQty: d.minQty, maxQty: d.maxQty, description: d.description ?? null, active: d.active === "on" });
    return { ok: "Prestation enregistrée." };
  });
}
export async function savePrice(formData: FormData): Promise<void> {
  const p = z.object({ itemId: uuid, currency: z.string().length(3), amount: text(30) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid(PRICING);
  await finish(PRICING, async () => {
    const h = await human();
    const cur = (await h.currencies()).find((c) => c.code === p.data!.currency);
    await h.setPrice(p.data!.itemId, p.data!.currency, parseMoneyInput(p.data!.amount, cur ?? { minorUnits: 0 }));
    return { ok: "Tarif enregistré (ancien et nouveau montant consignés)." };
  });
}
export async function saveDiscount(formData: FormData): Promise<void> {
  const p = z.object({ code: z.string().regex(/^[a-z0-9_]{2,40}$/), label: text(120), percent: z.coerce.number().min(0.01).max(100), agentApplicable: z.string().optional(), active: z.string().optional() }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid(PRICING);
  await finish(PRICING, async () => {
    await (await human()).upsertDiscount({ code: p.data!.code, label: p.data!.label, percentBps: Math.round(p.data!.percent * 100), agentApplicable: p.data!.agentApplicable === "on", active: p.data!.active === "on" });
    return { ok: "Remise enregistrée." };
  });
}
export async function saveSettings(formData: FormData): Promise<void> {
  const p = z.object({
    defaultCurrency: z.string().length(3), defaultDepositPercent: z.coerce.number().min(50).max(100), quoteValidityDays: z.coerce.number().int().min(1).max(365), agentMaxDiscountPercent: z.coerce.number().min(0).max(100),
    defaultDeliveryDays: z.string().optional(), balanceTerms: text(1000), particularConditions: optText(2000), requireDistinctConfirmer: z.string().optional(),
  }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid(PRICING);
  await finish(PRICING, async () => {
    const d = p.data!;
    await (await human()).updateSettings({
      defaultCurrency: d.defaultCurrency, defaultDepositBps: Math.round(d.defaultDepositPercent * 100), quoteValidityDays: d.quoteValidityDays, agentMaxDiscountBps: Math.round(d.agentMaxDiscountPercent * 100),
      defaultDeliveryDays: d.defaultDeliveryDays?.trim() ? Number(d.defaultDeliveryDays) : null, balanceTerms: d.balanceTerms, particularConditions: d.particularConditions ?? null, requireDistinctConfirmer: d.requireDistinctConfirmer === "on",
    });
    return { ok: "Réglages enregistrés (le seuil minimal d'acompte de 50 % ne se réduit pas)." };
  });
}
export async function saveMethod(formData: FormData): Promise<void> {
  const p = z.object({ code: z.string().regex(/^[a-z0-9_]{2,40}$/), label: text(120), kind: z.enum(["bank_transfer", "mobile_money", "orange_money", "other"]), instructions: optText(1000), active: z.string().optional() }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid(PRICING);
  await finish(PRICING, async () => {
    await (await human()).upsertPaymentMethod({ code: p.data!.code, label: p.data!.label, kind: p.data!.kind, instructions: p.data!.instructions ?? null, active: p.data!.active === "on" });
    return { ok: "Moyen de paiement enregistré (aucun compte bancaire n'est stocké ici : indiquez seulement la marche à suivre)." };
  });
}
export async function saveCurrency(formData: FormData): Promise<void> {
  const p = z.object({ code: z.string().regex(/^[A-Z]{3}$/), name: text(60), symbol: text(8), minorUnits: z.coerce.number().int().min(0).max(3), active: z.string().optional() }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid(PRICING);
  await finish(PRICING, async () => {
    await (await human()).upsertCurrency({ code: p.data!.code, name: p.data!.name, symbol: p.data!.symbol, minorUnits: p.data!.minorUnits, active: p.data!.active === "on" });
    return { ok: "Devise enregistrée (aucun taux de change : chaque devise a ses propres tarifs)." };
  });
}
