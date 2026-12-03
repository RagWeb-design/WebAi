import { randomUUID } from "node:crypto";
import { ClientOnboardingAgent } from "@/agents/client-onboarding/agent";
import { OnboardingAdminRepository, OnboardingRepository } from "@/agents/client-onboarding/repository";
import { SalesManagerAgent } from "@/agents/sales-manager/agent";
import { SalesAdminRepository } from "@/agents/sales-manager/repository";
import { OutreachRepository } from "@/agents/outreach/repository";
import { hashInput } from "@/core/jobs";
import { getDevDb } from "@/db/dev";
import { asRole } from "@/db/role-client";
import { processNextJob } from "@/runners/worker";

/**
 * Démonstration HORS LIGNE du Client Onboarding : données entièrement FICTIVES, aucun trafic externe, aucun paiement réel, aucun compte, aucun domaine, aucun déploiement.
 *   npm run demo:onboarding      (base locale uniquement ; à lancer serveur Next arrêté ; résultat visible dans /onboarding)
 * Trois clients fictifs à des étapes différentes :
 *   Restaurant Le Baobab : cahier validé, développement en cours (tâches en partie terminées), une demande hors périmètre transmise au Sales Manager
 *   Atelier Wax Kaloum   : collecte en cours (informations manquantes, rien d'inventé)
 *   Cabinet Équinoxe     : mis en production, solde NON confirmé : la livraison est bloquée
 * Les validations, vérifications et confirmations sont des actes HUMAINS : posés ici avec l'humain déclaré de la base locale, uniquement pour la démonstration.
 */
async function main(): Promise<void> {
  const { db, adminUserId } = await getDevDb();
  const prospecting = asRole(db, "app_prospecting");
  const sales = new SalesAdminRepository(asRole(db, "app_admin", { adminUserId }), adminUserId);
  const onb = new OnboardingAdminRepository(asRole(db, "app_admin", { adminUserId }), adminUserId);
  const agentRepo = new OnboardingRepository(prospecting);
  const salesAgent = new SalesManagerAgent({ db: prospecting });
  const onbAgent = new ClientOnboardingAgent({ db: prospecting });
  const outreach = new OutreachRepository(prospecting);

  if ((await db.query<{ n: number }>("select count(*)::int n from agency.businesses where name = 'Restaurant Le Baobab'")).rows[0]!.n > 0) {
    process.stdout.write("Données de démonstration déjà présentes : rien à faire.\n"); await db.close(); return;
  }
  const item = async (code: string, label: string, kind: string, prices: Record<string, number>, extra: Record<string, unknown> = {}) => {
    const id = await sales.upsertPriceItem({ code, label, kind: kind as never, billing: "one_time", unit: "unité", projectTypes: [], includedPages: null, minQty: 1, maxQty: 100, description: null, active: true, ...extra } as never);
    for (const [cur, amount] of Object.entries(prices)) await sales.setPrice(id, cur, amount);
  };
  await item("base_showcase", "Site vitrine (5 pages comprises) — tarif de démonstration", "base", { GNF: 2_000_000 }, { projectTypes: ["showcase"], includedPages: 5 });
  await item("base_restaurant", "Site de restaurant (5 pages comprises) — tarif de démonstration", "base", { GNF: 2_500_000 }, { projectTypes: ["restaurant"], includedPages: 5 });
  await item("extra_page", "Page supplémentaire — tarif de démonstration", "extra_page", { GNF: 100_000 });
  await item("booking_form", "Formulaire de réservation — tarif de démonstration", "feature", { GNF: 500_000 }, { label: "Formulaire de réservation" });

  const make = async (name: string, sector: string, domain: string, n: number): Promise<string> => {
    const phone = `+22461300${String(3000 + n)}`;
    const id = (await db.query<{ id: string }>(
      `insert into agency.businesses (source, source_id, name, normalized_name, city, sector, sector_confidence, phone_e164, website_url, website_domain)
       values ('manual', $1, $2, lower($2), 'Conakry', $3, 0.8, $4, $5, $6) returning id`, [`demo-onb-${randomUUID()}`, name, sector, phone, `https://${domain}/`, domain])).rows[0]!.id;
    await db.query("insert into agency.contacts (business_id, channel, value) values ($1, 'whatsapp', $2)", [id, phone]);
    await outreach.ensureProspect(id);
    await db.exec("set session_replication_role = replica");
    try { await db.query("update agency.outreach_prospects set status = 'interested' where business_id = $1", [id]); } finally { await db.exec("set session_replication_role = origin"); }
    return id;
  };
  const runSales = async (payload: Record<string, unknown>, businessId: string | null) => {
    await db.query("select agency.enqueue_job('follow_up', $1::uuid, null, $2::jsonb, $3, $4)", [businessId, JSON.stringify(payload), `demo-onb-s-${randomUUID()}`, hashInput(payload)]);
    await processNextJob({ db: prospecting, handlers: { follow_up: salesAgent }, allowedSteps: ["follow_up"], workerId: "demo" });
  };
  const runOnb = async (payload: Record<string, unknown>, businessId: string | null) => {
    await db.query("select agency.enqueue_job('prepare_package', $1::uuid, null, $2::jsonb, $3, $4)", [businessId, JSON.stringify(payload), `demo-onb-o-${randomUUID()}`, hashInput(payload)]);
    for (let i = 0; i < 20; i++) if (!(await processNextJob({ db: prospecting, handlers: { prepare_package: onbAgent }, allowedSteps: ["prepare_package"], workerId: "demo" }))) break;
  };

  const names = [["Restaurant Le Baobab", "restaurant", "le-baobab.exemple-fictif.test", "restaurant", 7], ["Atelier Wax Kaloum", "retail", "wax-kaloum.exemple-fictif.test", "showcase", 5], ["Cabinet Équinoxe", "services", "equinoxe.exemple-fictif.test", "showcase", 5]] as const;
  const sold: { business: string; opp: string; version: string; handoff: string }[] = [];
  for (const [i, [name, sector, domain, type, pages]] of names.entries()) {
    const business = await make(name, sector, domain, i + 1);
    await runSales({ action: "intake" }, null);
    const opp = (await db.query<{ id: string }>("select id from agency.sales_opportunities where business_id = $1", [business])).rows[0]!.id;
    const brief: Record<string, unknown> = { company_name: name, contact_name: "Contact fictif", contact_channels: [{ channel: "whatsapp", value: "+224613003000" }], project_type: type, site_goal: "Présenter l'activité et ses services", page_count: pages, languages: ["fr"] };
    if (type === "restaurant") brief["features"] = ["Formulaire de réservation"];
    for (const [field, value] of Object.entries(brief)) await sales.confirm(opp, { field: field as never, value, sourceKind: "client_statement", sourceRef: "échange fictif de démonstration", note: null });
    await runSales({ action: "qualify", opportunityId: opp }, business);
    await runSales({ action: "prepare_proposal", opportunityId: opp }, business);
    const version = (await db.query<{ id: string }>("select v.id from agency.sales_quote_versions v join agency.sales_quotes q on q.id = v.quote_id where q.opportunity_id = $1 order by v.version desc limit 1", [opp])).rows[0]!.id;
    await sales.validateVersion(version); await sales.markQuoteSent(version); await sales.transition(opp, "proposal_sent");
    await sales.recordDecision({ versionId: version, decision: "accepted", decidedByName: "Contact fictif", channel: "whatsapp", evidence: "Message du client : « C'est d'accord pour ce devis » (fictif)" });
    await sales.transition(opp, "deposit_expected");
    const v = (await sales.version(version))!;
    const required = Math.ceil((v.total * v.depositBps) / 10000);
    const pay = await sales.declarePayment({ opportunityId: opp, versionId: version, kind: "deposit", methodCode: "bank_transfer", reference: `DEMO-VIR-${i + 1}00`, amount: required, currency: "GNF" });
    await sales.confirmPayment(pay, { confirmedAmount: required, verificationMethod: "bank_statement", note: "Démonstration : montant fictif" });
    await runSales({ action: "prepare_handoff", opportunityId: opp }, business);
    const handoff = (await sales.handoffs(opp))[0]!;
    await sales.validateHandoff(handoff.id);
    sold.push({ business, opp, version, handoff: handoff.id });
  }

  await runOnb({ action: "intake" }, null);
  const project = async (i: number) => (await agentRepo.projectByHandoff(sold[i]!.handoff))!;
  const future = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
  const src = { sourceKind: "client_statement", sourceRef: "Message WhatsApp du client (fictif)" };

  // Restaurant Le Baobab : cahier validé, développement en cours, une demande hors périmètre
  const a = await project(0);
  await onb.setManager(a.id, "Responsable de démonstration");
  await onb.setInfo(a.id, "company_presentation", { value: "Restaurant familial (fictif).", ...src });
  await onb.setInfo(a.id, "products_services", { value: ["Plats du jour", "Traiteur"], ...src });
  await onb.setInfo(a.id, "address", { value: "Quartier Test, Conakry (fictif)", ...src });
  await onb.setInfo(a.id, "wanted_pages", { value: ["Accueil", "Menu", "Galerie", "À propos", "Contact"], ...src });
  await onb.setInfo(a.id, "legal_mentions", { value: "Raison sociale fictive SARL", ...src });
  await onb.setInfo(a.id, "booking_order_info", { value: "Réservations par téléphone et WhatsApp, 20 couverts maximum (fictif).", ...src });   // exigé : le formulaire de réservation est vendu
  for (const i of await agentRepo.info(a.id)) if (i.status === "to_verify") await onb.verifyInfo(a.id, i.key);
  await runOnb({ action: "prepare", projectId: a.id }, a.businessId);
  const spec = (await agentRepo.specs(a.id)).find((s) => s.status === "draft")!;
  await onb.validateSpec(a.id, spec.id);
  await onb.recordDecision(a.id, { kind: "spec", itemLabel: "Cahier des charges", versionRef: `v${spec.version} ${spec.contentHash.slice(0, 12)}`, specVersionId: spec.id, decision: "approved", authorName: "Contact fictif", channel: "whatsapp", evidence: "Message du client : « Cahier des charges approuvé » (fictif)" });
  await onb.transition(a.id, "development");
  const tasks = await agentRepo.tasks(a.id);
  for (const t of tasks.slice(0, 3)) await onb.setTaskStatus(a.id, t.id, "done", null);
  await onb.addChangeRequest(a.id, { description: "Nous voulons aussi une boutique en ligne avec paiement par Orange Money", requestedByName: "Contact fictif", channel: "whatsapp" });
  await runOnb({ action: "classify", projectId: a.id }, a.businessId);

  // Atelier Wax Kaloum : collecte en cours (rien d'inventé)
  const b = await project(1);
  await onb.setInfo(b.id, "company_presentation", { value: "Atelier de couture (fictif).", ...src });
  await runOnb({ action: "prepare", projectId: b.id }, b.businessId);

  // Cabinet Équinoxe : en production, solde non confirmé
  const c = await project(2);
  await onb.setInfo(c.id, "company_presentation", { value: "Cabinet de conseil (fictif).", ...src });
  await onb.setInfo(c.id, "products_services", { value: ["Conseil"], ...src });
  await onb.setInfo(c.id, "address", { value: "Kaloum, Conakry (fictif)", ...src });
  await onb.setInfo(c.id, "wanted_pages", { value: ["Accueil", "Services", "À propos", "Équipe", "Contact"], ...src });
  await onb.setInfo(c.id, "legal_mentions", { value: "Raison sociale fictive", ...src });
  for (const i of await agentRepo.info(c.id)) if (i.status === "to_verify") await onb.verifyInfo(c.id, i.key);
  await runOnb({ action: "prepare", projectId: c.id }, c.businessId);
  const cs = (await agentRepo.specs(c.id)).find((s) => s.status === "draft")!;
  await onb.validateSpec(c.id, cs.id);
  await onb.recordDecision(c.id, { kind: "spec", itemLabel: "Cahier des charges", versionRef: `v${cs.version}`, specVersionId: cs.id, decision: "approved", authorName: "Contact fictif", channel: "email", evidence: "E-mail du client : « Validé » (fictif)" });
  await onb.transition(c.id, "development");
  for (let g = 0; g < 50; g++) {
    const ts = await agentRepo.tasks(c.id); const open = ts.filter((t) => !["done", "cancelled"].includes(t.status));
    if (open.length === 0) break;
    for (const t of open.filter((x) => x.dependsOn.every((d) => ts.find((y) => y.id === d)?.status === "done"))) await onb.setTaskStatus(c.id, t.id, "done", null);
  }
  await onb.transition(c.id, "testing");
  await runOnb({ action: "prepare", projectId: c.id }, c.businessId);
  const rep = (await agentRepo.reports(c.id)).find((r) => r.status === "draft")!;
  for (const r of rep.results) await onb.recordResult(c.id, r.id, { result: "pass", evidence: `Contrôle « ${r.label} » effectué (fictif)` });
  await onb.finalizeReport(c.id, rep.id, {});
  await onb.transition(c.id, "client_validation");
  await runOnb({ action: "prepare", projectId: c.id }, c.businessId);
  for (const kind of ["preview", "content"] as const) await onb.recordDecision(c.id, { kind, itemLabel: `Validation ${kind}`, versionRef: "version de démonstration", decision: "approved", authorName: "Contact fictif", channel: "whatsapp", evidence: "Message du client : « C'est validé » (fictif)" });
  for (const t of await agentRepo.techConfigs(c.id)) await onb.updateTech(c.id, t.kind, { status: "validated" });
  await onb.transition(c.id, "launch_ready");
  for (const t of await agentRepo.techConfigs(c.id)) {
    if (t.kind === "domain") await onb.updateTech(c.id, t.kind, { status: "ready", accessMode: "client_operated", agencyRole: "viewer", accessExpiresOn: future(30), ownershipStatus: "verified", ownershipEvidence: "Enregistrement TXT vérifié par un humain (fictif)" });
    else await onb.updateTech(c.id, t.kind, { status: "ready", accessMode: "official_invitation", agencyRole: "collaborator", accessExpiresOn: future(30) });
  }
  await onb.transition(c.id, "launched");
  process.stdout.write("Démonstration prête : ouvrez /onboarding (aucun envoi, aucun paiement réel, aucun compte, aucun déploiement).\n");
  await db.close();
}
main().catch((e) => { process.stderr.write(`${(e as Error).stack ?? e}\n`); process.exit(1); });
