"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { ClientOnboardingAgent } from "@/agents/client-onboarding/agent";
import { buildProcesVerbal } from "@/agents/client-onboarding/delivery";
import { OnboardingAdminRepository } from "@/agents/client-onboarding/repository";
import {
  ACCESS_MODES, AGENCY_ROLES, DOC_KINDS, INFO_KEYS, OWNERSHIP, PROJECT_STATUSES, TASK_STATUSES, TEST_RESULTS, TECH_KINDS, type ProjectStatus,
} from "@/agents/client-onboarding/types";
import { changeRequestSchema, checkUpload, clientDecisionSchema, infoUpdateSchema, notApplicableSchema, taskSchema } from "@/agents/client-onboarding/validation";
import { summarize } from "@/agents/client-onboarding/testing";
import { hashInput } from "@/core/jobs";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { processNextJob } from "@/runners/worker";

/**
 * Actions du tableau de bord Client Onboarding.
 *  - PRÉPARER (accueil, collecte, cahier en brouillon, plan, brouillons de configuration, liste de contrôles, dossier de livraison) : l'agent (`app_prospecting`).
 *  - TOUS les actes engageants (vérifier une information, valider le cahier, enregistrer une décision du client, passer une étape, confirmer un test,
 *    signer la livraison…) : rôle `app_admin` avec l'identité de l'humain déclaré. La base refuse tout autre chemin.
 * Aucun paiement n'est confirmé d'ici (cela se fait dans « Ventes »), aucun compte n'est créé, aucun site n'est déployé, aucun appel externe.
 */

const uuid = z.string().uuid();
type Outcome = { ok: string } | { error: string };

async function finish(target: string, run: () => Promise<Outcome>): Promise<never> {
  let out: Outcome;
  try { out = await run(); } catch (e) { out = { error: e instanceof Error ? e.message : "Erreur inattendue." }; }
  return redirect(`${target}?${new URLSearchParams(out).toString()}`);
}
async function human(): Promise<OnboardingAdminRepository> {
  const { db, adminUserId } = await getAppDb();
  return new OnboardingAdminRepository(asRole(db, "app_admin", { adminUserId }), adminUserId);
}
const back = (id: string) => `/onboarding/${id}`;
const invalid = (target = "/onboarding") => redirect(`${target}?error=Demande%20invalide.`);
const optText = (max: number) => z.string().trim().max(max).optional().transform((v) => (v === "" || v === undefined ? undefined : v));
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const yes = z.literal("yes");

// ============================================================ agent : préparer ============================================================

async function runAgent(payload: Record<string, unknown>, businessId: string | null): Promise<{ ok: boolean; message: string }> {
  const { db } = await getAppDb();
  const prospecting = asRole(db, "app_prospecting");
  const input = { ...payload, at: Date.now() };
  await prospecting.query("select agency.enqueue_job('prepare_package', $1::uuid, null, $2::jsonb, $3, $4)", [businessId, JSON.stringify(payload), `onb-manual-${hashInput(input)}`, hashInput(input)]);
  const agent = new ClientOnboardingAgent({ db: prospecting });
  for (let i = 0; i < 20; i++) { // la tâche d'accueil enchaîne les préparations ; borné
    const r = await processNextJob({ db: prospecting, handlers: { prepare_package: agent }, allowedSteps: ["prepare_package"], workerId: "dev-onboarding" });
    if (!r) return { ok: i > 0, message: i > 0 ? "" : "Aucune tâche à traiter." };
    if (r.outcome !== "done") {
      const err = (await prospecting.query<{ last_error: string | null }>("select last_error from agency.jobs where id = $1", [r.jobId])).rows[0]?.last_error;
      return { ok: false, message: err ?? r.error ?? "La préparation n'a pas abouti." };
    }
  }
  return { ok: true, message: "" };
}

export async function intake(): Promise<void> {
  await finish("/onboarding", async () => {
    const r = await runAgent({ action: "intake" }, null);
    return r.ok ? { ok: "Dossiers commerciaux validés examinés : un projet est ouvert pour chaque dossier admissible, les refus sont consignés avec leurs motifs." } : { error: r.message };
  });
}
export async function scan(): Promise<void> {
  await finish("/onboarding", async () => {
    const r = await runAgent({ action: "scan" }, null);
    return r.ok ? { ok: "Projets actifs revérifiés (contrat commercial, retards)." } : { error: r.message };
  });
}
const projForm = z.object({ projectId: uuid, businessId: uuid });
export async function prepare(formData: FormData): Promise<void> {
  const p = projForm.safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => {
    const r = await runAgent({ action: "prepare", projectId: p.data!.projectId }, p.data!.businessId);
    return r.ok ? { ok: "Préparation mise à jour (rien n'est validé sans vous)." } : { error: r.message };
  });
}
export async function classify(formData: FormData): Promise<void> {
  const p = projForm.safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => {
    const r = await runAgent({ action: "classify", projectId: p.data!.projectId }, p.data!.businessId);
    return r.ok ? { ok: "Demandes classées : celles hors périmètre sont transmises au Sales Manager (aucun prix)." } : { error: r.message };
  });
}

// ============================================================ humain : projet ============================================================

export async function transition(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, to: z.enum(PROJECT_STATUSES), confirm: yes.optional() }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => {
    if (p.data!.confirm !== "yes") return { error: "Cochez la confirmation." };
    await (await human()).transition(p.data!.projectId, p.data!.to as ProjectStatus);
    return { ok: "Étape mise à jour." };
  });
}
export async function cancelProject(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, reason: text(5, 500), confirm: yes }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => { await (await human()).cancel(p.data!.projectId, p.data!.reason); return { ok: "Projet annulé." }; });
}
export async function clearBlock(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, confirm: yes }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => { await (await human()).clearBlock(p.data!.projectId); return { ok: "Blocage levé : le contrat commercial sera revérifié à la prochaine préparation." }; });
}
export async function setManager(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, name: text(2, 120) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => { await (await human()).setManager(p.data!.projectId, p.data!.name); return { ok: "Responsable du projet enregistré." }; });
}
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export async function setDates(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, launchOn: dateStr.optional().or(z.literal("")), deliveryOn: dateStr.optional().or(z.literal("")) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => {
    await (await human()).setDates(p.data!.projectId, { launchOn: p.data!.launchOn || null, deliveryOn: p.data!.deliveryOn || null });
    return { ok: "Échéances enregistrées." };
  });
}
export async function setNeedsDatabase(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, value: z.enum(["true", "false"]) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => { await (await human()).setNeedsDatabase(p.data!.projectId, p.data!.value === "true"); return { ok: "Besoin de base de données enregistré (le plan et la configuration seront recalculés à la prochaine préparation)." }; });
}

// ============================================================ humain : informations et documents ============================================================

export async function setInfo(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  const v = infoUpdateSchema.safeParse(Object.fromEntries(formData));
  if (!v.success) invalid(back(p.data!.projectId));
  await finish(back(p.data!.projectId), async () => {
    await (await human()).setInfo(p.data!.projectId, v.data!.key, { value: v.data!.value, sourceKind: v.data!.sourceKind, sourceRef: v.data!.sourceRef, note: v.data!.note ?? null });
    return { ok: "Information consignée avec sa source : à vérifier." };
  });
}
export async function verifyInfo(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, key: z.enum(INFO_KEYS), confirm: yes }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => { await (await human()).verifyInfo(p.data!.projectId, p.data!.key); return { ok: "Information vérifiée." }; });
}
export async function markNotApplicable(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  const v = notApplicableSchema.safeParse(Object.fromEntries(formData));
  if (!v.success) invalid(back(p.data!.projectId));
  await finish(back(p.data!.projectId), async () => { await (await human()).markNotApplicable(p.data!.projectId, v.data!.key, v.data!.reason); return { ok: "Marquée « non applicable » (motif consigné)." }; });
}
export async function reopenInfo(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, key: z.enum(INFO_KEYS) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => { await (await human()).reopenInfo(p.data!.projectId, p.data!.key); return { ok: "Information rouverte : elle redevient « manquante »." }; });
}
export async function uploadDocument(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, kind: z.enum(DOC_KINDS), note: optText(500) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  const file = formData.get("file");
  await finish(back(p.data!.projectId), async () => {
    if (!(file instanceof File)) return { error: "Aucun fichier." };
    const problem = checkUpload({ name: file.name, type: file.type, size: file.size });
    if (problem) return { error: problem };
    await (await human()).uploadDocument(p.data!.projectId, { kind: p.data!.kind, filename: file.name, mime: file.type, content: Buffer.from(await file.arrayBuffer()), note: p.data!.note ?? null });
    return { ok: "Document enregistré (immuable, empreinte calculée). Il reste à le vérifier." };
  });
}
export async function setDocumentStatus(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, documentId: uuid, status: z.enum(["verified", "rejected"]) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => { await (await human()).setDocumentStatus(p.data!.projectId, p.data!.documentId, p.data!.status); return { ok: "Document mis à jour." }; });
}

// ============================================================ humain : cahier des charges et demandes ============================================================

export async function validateSpec(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, versionId: uuid, confirm: yes }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => { await (await human()).validateSpec(p.data!.projectId, p.data!.versionId); return { ok: "Cahier des charges validé par l'agence (la validation du client reste à enregistrer)." }; });
}
export async function rejectSpec(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, versionId: uuid, reason: text(5, 500) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => { await (await human()).rejectSpec(p.data!.projectId, p.data!.versionId, p.data!.reason); return { ok: "Version rejetée." }; });
}
export async function addChangeRequest(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  const v = changeRequestSchema.safeParse(Object.fromEntries(formData));
  if (!v.success) invalid(back(p.data!.projectId));
  await finish(back(p.data!.projectId), async () => { await (await human()).addChangeRequest(p.data!.projectId, v.data!); return { ok: "Demande consignée. Lancez « Classer les demandes » : une demande hors périmètre est transmise au Sales Manager." }; });
}
export async function classifyRequest(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, requestId: uuid, scope: z.enum(["in", "out"]), matchedRef: optText(200), reason: text(5, 500), confirm: yes }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => {
    const h = await human();
    if (p.data!.scope === "in") {
      if (!p.data!.matchedRef) return { error: "Indiquez la ligne du devis accepté qui couvre la demande." };
      await h.classifyInScope(p.data!.projectId, p.data!.requestId, p.data!.matchedRef, p.data!.reason);
    } else await h.classifyOutOfScope(p.data!.projectId, p.data!.requestId, p.data!.reason);
    return { ok: "Demande classée." };
  });
}
export async function closeRequest(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, requestId: uuid }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => { await (await human()).closeRequest(p.data!.projectId, p.data!.requestId); return { ok: "Demande clôturée." }; });
}

// ============================================================ humain : tâches ============================================================

export async function addTask(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  const raw = Object.fromEntries(formData);
  const v = taskSchema.safeParse({ ...raw, acceptance: String(raw["acceptance"] ?? "").split("\n").map((s) => s.trim()).filter(Boolean), dependsOn: formData.getAll("dependsOn").map(String).filter(Boolean), changeRequestId: raw["changeRequestId"] || undefined, dueOn: raw["dueOn"] || undefined });
  if (!v.success) invalid(back(p.data!.projectId));
  await finish(back(p.data!.projectId), async () => { await (await human()).addTask(p.data!.projectId, v.data!); return { ok: "Tâche ajoutée." }; });
}
export async function setTaskStatus(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, taskId: uuid, status: z.enum(TASK_STATUSES), blockedReason: optText(500) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => {
    if (p.data!.status === "blocked" && !p.data!.blockedReason) return { error: "Un motif de blocage est exigé." };
    await (await human()).setTaskStatus(p.data!.projectId, p.data!.taskId, p.data!.status, p.data!.blockedReason ?? null);
    return { ok: "Statut de la tâche mis à jour (dépendances vérifiées par la base)." };
  });
}
export async function updateTask(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, taskId: uuid, ownerName: optText(120), dueOn: dateStr.optional().or(z.literal("")) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => { await (await human()).updateTask(p.data!.projectId, p.data!.taskId, { ownerName: p.data!.ownerName ?? null, dueOn: p.data!.dueOn || null }); return { ok: "Tâche mise à jour." }; });
}

// ============================================================ humain : validations du client ============================================================

export async function recordValidation(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, confirm: yes }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  const raw = Object.fromEntries(formData);
  const v = clientDecisionSchema.safeParse({ ...raw, specVersionId: raw["specVersionId"] || undefined, occurredAt: raw["occurredAt"] || undefined });
  if (!v.success) invalid(back(p.data!.projectId));
  await finish(back(p.data!.projectId), async () => { await (await human()).recordDecision(p.data!.projectId, v.data!); return { ok: "Décision du client enregistrée avec sa preuve. Le silence n'est jamais une validation." }; });
}

// ============================================================ humain : configuration technique ============================================================

export async function updateTech(formData: FormData): Promise<void> {
  const p = z.object({
    projectId: uuid, kind: z.enum(TECH_KINDS), status: optText(30), accessMode: z.enum(ACCESS_MODES).optional(), agencyRole: z.enum(AGENCY_ROLES).optional(), accessExpiresOn: dateStr.optional().or(z.literal("")),
    ownershipStatus: z.enum(OWNERSHIP).optional(), ownershipEvidence: optText(500), externalRef: optText(200),
  }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => {
    const d = p.data!;
    await (await human()).updateTech(d.projectId, d.kind, { status: d.status, accessMode: d.accessMode, agencyRole: d.agencyRole, accessExpiresOn: d.accessExpiresOn || null, ownershipStatus: d.ownershipStatus ?? null, ownershipEvidence: d.ownershipEvidence ?? null, externalRef: d.externalRef ?? null });
    return { ok: "Configuration enregistrée. Aucun compte n'est créé, aucun accès n'est demandé d'ici." };
  });
}

// ============================================================ humain : tests ============================================================

export async function recordResult(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, resultId: uuid, result: z.enum(TEST_RESULTS), evidence: text(5, 1000) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => { await (await human()).recordResult(p.data!.projectId, p.data!.resultId, { result: p.data!.result, evidence: p.data!.evidence }); return { ok: "Résultat consigné." }; });
}
export async function finalizeReport(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, reportId: uuid, confirm: yes }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => {
    const h = await human();
    const report = (await h.reports(p.data!.projectId)).find((r) => r.id === p.data!.reportId);
    if (!report) return { error: "Rapport introuvable." };
    await h.finalizeReport(p.data!.projectId, p.data!.reportId, { ...summarize(report.results) });
    return { ok: "Rapport figé (il ne peut plus être modifié)." };
  });
}

// ============================================================ humain : livraison ============================================================

export async function setDeliveryItem(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, itemId: uuid, status: z.enum(["pending", "ready", "not_applicable"]), note: optText(500), documentId: uuid.optional().or(z.literal("")) }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => { await (await human()).setDeliveryItem(p.data!.projectId, p.data!.itemId, { status: p.data!.status, note: p.data!.note ?? null, documentId: p.data!.documentId || null }); return { ok: "Élément de livraison mis à jour." }; });
}
export async function signDelivery(formData: FormData): Promise<void> {
  const p = z.object({ projectId: uuid, clientSignatory: text(2, 120), signatureEvidence: text(10, 1000), deliveredOn: dateStr, confirm: yes }).safeParse(Object.fromEntries(formData));
  if (!p.success) invalid();
  await finish(back(p.data!.projectId), async () => {
    const { db, adminUserId } = await getAppDb();
    const h = new OnboardingAdminRepository(asRole(db, "app_admin", { adminUserId }), adminUserId);
    const project = await h.project(p.data!.projectId);
    const money = await h.money(p.data!.projectId);
    const delivery = await h.delivery(p.data!.projectId);
    if (!project || !money || !delivery) return { error: "Projet ou livraison introuvable." };
    const specs = await h.specs(project.id); const reports = await h.reports(project.id);
    const pv = buildProcesVerbal({
      reference: project.reference, companyName: project.companyName, projectType: project.projectType, quoteNumber: project.quoteVersionId, currency: project.currency, total: money.total, confirmedPaid: money.confirmed,
      specVersion: specs.filter((s) => s.status === "validated").at(-1)?.version ?? null, reportNumber: reports.filter((r) => r.status === "final").at(-1)?.number ?? null,
      items: delivery.items.map((i) => ({ code: i.code, label: i.label, status: i.status, note: i.note })), deliveredOn: p.data!.deliveredOn, clientSignatory: p.data!.clientSignatory, signedByRef: adminUserId,
    });
    // La base refuse tant que le solde n'est pas CONFIRMÉ par un humain, que la validation finale manque ou qu'un point bloquant subsiste.
    await h.signDelivery(project.id, delivery.id, { pv, clientSignatory: p.data!.clientSignatory, signatureEvidence: p.data!.signatureEvidence, deliveredOn: p.data!.deliveredOn });
    return { ok: "Procès-verbal signé : le projet est livré." };
  });
}
