import { randomUUID } from "node:crypto";
import { SalesManagerAgent } from "@/agents/sales-manager/agent";
import { SalesAdminRepository, SalesRepository } from "@/agents/sales-manager/repository";
import { hashInput } from "@/core/jobs";
import { processNextJob, type JobReport } from "@/runners/worker";
import { allowedSteps, prospecting } from "./builder-db";
import { insertBusiness, roleClient, type TestDb } from "./db";
import { forceStatus } from "./outreach";
import { OutreachRepository } from "@/agents/outreach/repository";

/** Données FICTIVES : aucune entreprise, aucun prix ni paiement réels. */
export const salesAgentRepo = (db: TestDb) => new SalesRepository(prospecting(db));
export const salesHuman = (db: TestDb, adminId: string = db.adminId) => new SalesAdminRepository(roleClient(db, "app_admin", { adminUserId: adminId }), adminId);
export const salesAgent = (db: TestDb) => new SalesManagerAgent({ db: prospecting(db) });

/** Un second humain déclaré (double contrôle). */
export async function secondHuman(db: TestDb): Promise<string> {
  const id = randomUUID();
  await db.query("insert into agency.admins (user_id) values ($1)", [id]);
  return id;
}

/** Prospect fictif au statut d'approche « intéressé » (ce que produit l'Outreach). */
export async function seedInterested(db: TestDb, over: { name?: string; sector?: string; status?: string } = {}): Promise<string> {
  const name = over.name ?? "Chez Soleil";
  const id = await insertBusiness(db, {
    name, normalized_name: name.toLowerCase(), city: "Conakry", sector: over.sector ?? "restaurant", sector_confidence: 0.8, source: "manual", phone_e164: "+224611001122",
    website_url: "https://chez-soleil.exemple-fictif.test/", website_domain: "chez-soleil.exemple-fictif.test",
  });
  await db.query("insert into agency.contacts (business_id, channel, value) values ($1, 'whatsapp', '+224611001122')", [id]);
  await db.query("insert into agency.contacts (business_id, channel, value) values ($1, 'email', $2)", [id, `contact-${randomUUID().slice(0, 6)}@exemple-fictif.test`]);
  await new OutreachRepository(prospecting(db)).ensureProspect(id);
  await forceStatus(db, id, over.status ?? "interested");
  return id;
}

/** Catalogue FICTIF, configuré par un humain (l'agent n'invente aucun prix). */
export async function seedCatalog(db: TestDb, opts: { agentMaxDiscountBps?: number } = {}): Promise<Record<string, string>> {
  const h = salesHuman(db);
  const ids: Record<string, string> = {};
  const item = async (code: string, label: string, kind: string, prices: Record<string, number>, extra: Record<string, unknown> = {}) => {
    ids[code] = await h.upsertPriceItem({
      code, label, kind: kind as never, billing: "one_time", unit: "unité", projectTypes: [], includedPages: null, minQty: 1, maxQty: 100, description: null, active: true, ...extra,
    } as never);
    for (const [cur, amount] of Object.entries(prices)) await h.setPrice(ids[code]!, cur, amount);
  };
  await item("base_showcase", "Site vitrine (5 pages comprises)", "base", { GNF: 2_000_000, USD: 25_000, EUR: 23_000 }, { projectTypes: ["showcase"], includedPages: 5 });
  await item("base_restaurant", "Site de restaurant (5 pages comprises)", "base", { GNF: 2_500_000, USD: 30_000 }, { projectTypes: ["restaurant"], includedPages: 5 });
  await item("extra_page", "Page supplémentaire", "extra_page", { GNF: 100_000, USD: 1_500 });
  await item("booking_form", "Formulaire de réservation", "feature", { GNF: 500_000, USD: 6_000 }, { label: "Formulaire de réservation" });
  await item("maintenance", "Maintenance mensuelle", "maintenance", { GNF: 150_000, USD: 2_000 }, { billing: "monthly" });
  await item("domain_free_item", "Prestation sans tarif en USD", "service", { GNF: 80_000 });
  await h.upsertDiscount({ code: "welcome", label: "Remise de bienvenue", percentBps: 500, agentApplicable: true, active: true });
  await h.upsertDiscount({ code: "partner", label: "Remise partenaire", percentBps: 1000, agentApplicable: false, active: true });
  if (opts.agentMaxDiscountBps !== undefined) await h.updateSettings({ agentMaxDiscountBps: opts.agentMaxDiscountBps });
  return ids;
}

let n = 0;
export async function enqueueSales(db: TestDb, payload: Record<string, unknown>, businessId: string | null = null, key?: string): Promise<void> {
  const k = key ?? `sales-${++n}-${hashInput(payload).slice(0, 8)}`;
  await db.query("select agency.enqueue_job('follow_up', $1, null, $2::jsonb, $3, $4)", [businessId, JSON.stringify(payload), k, hashInput({ k })]);
}
export async function drainSales(db: TestDb, agent: SalesManagerAgent = salesAgent(db), max = 10): Promise<JobReport[]> {
  const out: JobReport[] = [];
  for (let i = 0; i < max; i++) {
    const r = await processNextJob({ db: prospecting(db), handlers: { follow_up: agent }, allowedSteps, workerId: "sales-test" });
    if (!r) break;
    out.push(r);
  }
  return out;
}

export interface Flow {
  db: TestDb;
  businessId: string;
  oppId: string;
  human: SalesAdminRepository;
  agentRepo: SalesRepository;
  versionId?: string;
  paymentId?: string;
}
export const oppStatus = async (db: TestDb, oppId: string) => (await db.query<{ status: string }>("select status from agency.sales_opportunities where id = $1", [oppId])).rows[0]!.status;

/** Prospect intéressé → opportunité ouverte et qualifiée par l'agent (tâche `intake`). */
export async function startFlow(db: TestDb, o: { catalog?: boolean; sector?: string; name?: string } = {}): Promise<Flow> {
  if (o.catalog !== false) await seedCatalog(db);
  const businessId = await seedInterested(db, { sector: o.sector ?? "restaurant", name: o.name ?? `Chez Soleil ${randomUUID().slice(0, 4)}` });
  await enqueueSales(db, { action: "intake" });
  await drainSales(db);
  const opp = (await db.query<{ id: string }>("select id from agency.sales_opportunities where business_id = $1", [businessId])).rows[0]!.id;
  return { db, businessId, oppId: opp, human: salesHuman(db), agentRepo: salesAgentRepo(db) };
}

/** L'humain confirme le cahier des besoins (ce que le client a dit). */
export async function confirmBrief(f: Flow, over: Record<string, unknown> = {}): Promise<void> {
  const brief: Record<string, unknown> = {
    company_name: "Chez Soleil", contact_name: "Mariama Test", contact_channels: [{ channel: "whatsapp", value: "+224611001122" }], project_type: "showcase",
    site_goal: "Présenter le restaurant et son menu", page_count: 5, languages: ["fr"], ...over,
  };
  for (const [field, value] of Object.entries(brief)) if (value !== undefined) await f.human.confirm(f.oppId, { field: field as never, value, sourceKind: "client_statement", sourceRef: "échange du client (fictif)", note: null });
}

export async function prepareProposal(f: Flow, extra: Record<string, unknown> = {}): Promise<{ versionId: string; reports: JobReport[] }> {
  await enqueueSales(f.db, { action: "prepare_proposal", opportunityId: f.oppId, ...extra }, f.businessId);
  const reports = await drainSales(f.db);
  const v = (await f.db.query<{ id: string }>(
    "select v.id from agency.sales_quote_versions v join agency.sales_quotes q on q.id = v.quote_id where q.opportunity_id = $1 order by v.version desc limit 1", [f.oppId])).rows[0];
  f.versionId = v?.id;
  return { versionId: v?.id ?? "", reports };
}

export async function validateAndSend(f: Flow): Promise<void> {
  await f.human.validateVersion(f.versionId!);
  await f.human.markQuoteSent(f.versionId!);
  await f.human.transition(f.oppId, "proposal_sent");
}
export async function accept(f: Flow): Promise<void> {
  await f.human.recordDecision({ versionId: f.versionId!, decision: "accepted", decidedByName: "Mariama Test", channel: "whatsapp", evidence: "Message du client : « J'accepte le devis » (fictif)" });
}
export async function requestDeposit(f: Flow): Promise<void> {
  await f.human.transition(f.oppId, "deposit_expected");
}
let refN = 0;
export async function declare(f: Flow, amount: number, o: { kind?: "deposit" | "balance"; method?: string; reference?: string; currency?: string } = {}): Promise<string> {
  const id = await f.human.declarePayment({
    opportunityId: f.oppId, versionId: f.versionId!, kind: o.kind ?? "deposit", methodCode: o.method ?? "bank_transfer", reference: o.reference ?? `VIR-TEST-${++refN}`, amount, currency: o.currency ?? "GNF",
  });
  f.paymentId = id;
  return id;
}
export async function declareAndConfirm(f: Flow, amount: number, o: { kind?: "deposit" | "balance"; method?: string; reference?: string } = {}): Promise<string> {
  const id = await declare(f, amount, o);
  await f.human.confirmPayment(id, { confirmedAmount: amount, verificationMethod: "bank_statement" });
  return id;
}

/** Flux complet jusqu'à « acompte attendu » : prêt à déclarer des paiements. */
export async function flowToDepositExpected(db: TestDb, o: { sector?: string } = {}): Promise<Flow> {
  const f = await startFlow(db, o);
  await confirmBrief(f);
  await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId);
  await drainSales(db);
  const { versionId } = await prepareProposal(f);
  if (!versionId) throw new Error("devis non préparé");
  await validateAndSend(f);
  await accept(f);
  await requestDeposit(f);
  return f;
}
