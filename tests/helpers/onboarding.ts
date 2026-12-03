import { ClientOnboardingAgent } from "@/agents/client-onboarding/agent";
import { OnboardingAdminRepository, OnboardingRepository } from "@/agents/client-onboarding/repository";
import { hashInput } from "@/core/jobs";
import { processNextJob, type JobReport } from "@/runners/worker";
import { allowedSteps, prospecting } from "./builder-db";
import { roleClient, type TestDb } from "./db";
import { declareAndConfirm, enqueueSales, drainSales, flowToDepositExpected, type Flow } from "./sales";

/** Données FICTIVES : aucun client, aucun paiement réel. */
export const onbAgentRepo = (db: TestDb) => new OnboardingRepository(prospecting(db));
export const onbHuman = (db: TestDb, adminId: string = db.adminId) => new OnboardingAdminRepository(roleClient(db, "app_admin", { adminUserId: adminId }), adminId);
export const onbAgent = (db: TestDb) => new ClientOnboardingAgent({ db: prospecting(db) });

let n = 0;
export async function enqueueOnb(db: TestDb, payload: Record<string, unknown>, businessId: string | null = null, key?: string): Promise<void> {
  const k = key ?? `onb-${++n}-${hashInput(payload).slice(0, 8)}`;
  await db.query("select agency.enqueue_job('prepare_package', $1, null, $2::jsonb, $3, $4)", [businessId, JSON.stringify(payload), k, hashInput({ k })]);
}
export async function drainOnb(db: TestDb, agent: ClientOnboardingAgent = onbAgent(db), max = 30): Promise<JobReport[]> {
  const out: JobReport[] = [];
  for (let i = 0; i < max; i++) {
    const r = await processNextJob({ db: prospecting(db), handlers: { prepare_package: agent }, allowedSteps, workerId: "onb-test" });
    if (!r) break;
    out.push(r);
  }
  return out;
}

/** Vente fictive menée jusqu'au dossier de transfert VALIDÉ (acompte de 50 % confirmé par un humain). */
export async function validatedSale(db: TestDb, o: { sector?: string; features?: string[]; pageCount?: number; deposit?: "exact" | "full" } = {}): Promise<Flow & { handoffId: string }> {
  const f = await flowToDepositExpected(db, { ...(o.sector ? { sector: o.sector } : {}) });
  const v = await f.human.version(f.versionId!);
  const required = Math.ceil((v!.total * v!.depositBps) / 10000);
  await declareAndConfirm(f, o.deposit === "full" ? v!.total : required);
  await enqueueSales(db, { action: "prepare_handoff", opportunityId: f.oppId }, f.businessId);
  await drainSales(db);
  const h = (await f.human.handoffs(f.oppId))[0]!;
  await f.human.validateHandoff(h.id);
  return Object.assign(f, { handoffId: h.id });
}

/** Accueil par l'agent : un projet par dossier validé, puis préparation. */
export async function openProject(db: TestDb, f: { handoffId: string; businessId: string }): Promise<string> {
  await enqueueOnb(db, { action: "intake" });
  await drainOnb(db);
  const p = await onbAgentRepo(db).projectByHandoff(f.handoffId);
  if (!p) throw new Error("projet non ouvert");
  return p.id;
}
export { declareAndConfirm };

// ------------------------------------------------------------ progression par étapes (acteurs humains)

export const future = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** L'agent prépare (ou revérifie) un projet. */
export async function prepare(db: TestDb, projectId: string, businessId: string): Promise<JobReport[]> {
  await enqueueOnb(db, { action: "prepare", projectId }, businessId);
  return drainOnb(db);
}

/** Un humain consigne les informations fournies par le client (fictives) : tout devient « reçu, à vérifier », puis vérifié. */
export async function provideInfo(db: TestDb, projectId: string, o: { verify?: boolean } = {}): Promise<void> {
  const h = onbHuman(db);
  const src = { sourceKind: "client_statement", sourceRef: "Message WhatsApp du client (fictif)" };
  await h.setInfo(projectId, "company_presentation", { value: "Restaurant familial fondé en 2010 (fictif).", ...src });
  await h.setInfo(projectId, "products_services", { value: ["Plats du jour", "Traiteur"], ...src });
  await h.setInfo(projectId, "address", { value: "Quartier Test, Conakry (fictif)", ...src });
  await h.setInfo(projectId, "wanted_pages", { value: ["Accueil", "Menu", "Galerie", "À propos", "Contact"], ...src });
  await h.setInfo(projectId, "legal_mentions", { value: "Raison sociale fictive SARL", ...src });
  if (o.verify) for (const i of await onbAgentRepo(db).info(projectId)) if (i.status === "to_verify") await h.verifyInfo(projectId, i.key);
}

/** Cahier des charges validé par l'agence ET approuvé par le client. Retourne l'identifiant de la version. */
export async function approveSpec(db: TestDb, projectId: string): Promise<string> {
  const h = onbHuman(db);
  const spec = (await onbAgentRepo(db).specs(projectId)).find((s) => s.status === "draft");
  if (!spec) throw new Error("aucun brouillon de cahier des charges");
  await h.validateSpec(projectId, spec.id);
  await h.recordDecision(projectId, { kind: "spec", itemLabel: "Cahier des charges", versionRef: `v${spec.version} ${spec.contentHash.slice(0, 12)}`, specVersionId: spec.id, decision: "approved", authorName: "Mariama Test", channel: "whatsapp", evidence: "Message du client : « Cahier des charges approuvé » (fictif)" });
  return spec.id;
}

/** Toutes les tâches, dans l'ordre des dépendances. */
export async function completeTasks(db: TestDb, projectId: string): Promise<void> {
  const h = onbHuman(db);
  const repo = onbAgentRepo(db);
  for (let guard = 0; guard < 50; guard++) {
    const tasks = await repo.tasks(projectId);
    const open = tasks.filter((t) => !["done", "cancelled"].includes(t.status));
    if (open.length === 0) return;
    const ready = open.filter((t) => t.dependsOn.every((d) => tasks.find((x) => x.id === d)?.status === "done" || tasks.find((x) => x.id === d)?.status === "cancelled"));
    if (ready.length === 0) throw new Error("dépendances circulaires ?");
    for (const t of ready) await h.setTaskStatus(projectId, t.id, "done", null);
  }
}

/** Rapport de tests : tous les contrôles conformes (fictif), rapport définitif. */
export async function passReport(db: TestDb, projectId: string, o: { failBlocking?: string } = {}): Promise<string> {
  const h = onbHuman(db);
  const rep = (await onbAgentRepo(db).reports(projectId)).find((r) => r.status === "draft");
  if (!rep) throw new Error("aucun rapport brouillon");
  for (const r of rep.results) await h.recordResult(projectId, r.id, { result: o.failBlocking === r.code ? "fail" : "pass", evidence: `Contrôle « ${r.label} » effectué (fictif)` });
  await h.finalizeReport(projectId, rep.id, {});
  return rep.id;
}

export async function approve(db: TestDb, projectId: string, kind: "preview" | "content" | "final" | "mockup"): Promise<void> {
  await onbHuman(db).recordDecision(projectId, { kind, itemLabel: `Validation ${kind}`, versionRef: "version de test #1", decision: "approved", authorName: "Mariama Test", channel: "whatsapp", evidence: "Message du client : « C'est validé » (fictif)" });
}

/** Configurations techniques prêtes (contrats : aucune action externe). */
export async function readyTech(db: TestDb, projectId: string, to: "validated" | "ready"): Promise<void> {
  const h = onbHuman(db);
  for (const c of await onbAgentRepo(db).techConfigs(projectId)) {
    if (to === "validated") await h.updateTech(projectId, c.kind, { status: "validated" });
    else if (c.kind === "domain") await h.updateTech(projectId, c.kind, { status: "ready", accessMode: "client_operated", agencyRole: "viewer", accessExpiresOn: future(30), ownershipStatus: "verified", ownershipEvidence: "Enregistrement TXT vérifié par un humain (fictif)" });
    else await h.updateTech(projectId, c.kind, { status: "ready", accessMode: "official_invitation", agencyRole: "collaborator", accessExpiresOn: future(30) });
  }
}

/** De l'accueil au site mis en production (dernier jalon avant la livraison). */
export async function driveToLaunched(db: TestDb, f: { businessId: string; handoffId: string }): Promise<string> {
  const id = await openProject(db, f);
  const h = onbHuman(db);
  await provideInfo(db, id, { verify: true });
  await prepare(db, id, f.businessId);                         // → cahier des charges, plan, configurations
  await approveSpec(db, id);
  await h.transition(id, "development");
  await completeTasks(db, id);
  await h.transition(id, "testing");
  await prepare(db, id, f.businessId);                         // → rapport de tests (brouillon)
  await passReport(db, id);
  await h.transition(id, "client_validation");
  await prepare(db, id, f.businessId);                         // → dossier de livraison (brouillon)
  await approve(db, id, "preview");
  await approve(db, id, "content");
  await readyTech(db, id, "validated");
  await h.transition(id, "launch_ready");
  await readyTech(db, id, "ready");
  await h.transition(id, "launched");
  return id;
}

/** Dossier de livraison complet : documents joints, éléments prêts. */
export async function readyDelivery(db: TestDb, projectId: string): Promise<void> {
  const h = onbHuman(db);
  const d = (await onbAgentRepo(db).delivery(projectId))!;
  const doc = await h.uploadDocument(projectId, { kind: "documentation", filename: "documentation.pdf", mime: "application/pdf", content: Buffer.from("%PDF-1.4 fictif") });
  for (const it of d.items) {
    if (it.code === "backup_procedure") await h.setDeliveryItem(projectId, it.id, { status: "not_applicable", note: "Projet statique : aucune donnée à sauvegarder." });
    else if (["final_site", "domain_configured", "access_transfer"].includes(it.code)) await h.setDeliveryItem(projectId, it.id, { status: "ready", note: "Vérifié par le responsable du projet (fictif)." });
    else await h.setDeliveryItem(projectId, it.id, { status: "ready", documentId: doc });
  }
}
