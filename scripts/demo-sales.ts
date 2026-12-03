import { randomUUID } from "node:crypto";
import { SalesManagerAgent } from "@/agents/sales-manager/agent";
import { SalesAdminRepository } from "@/agents/sales-manager/repository";
import { OutreachRepository } from "@/agents/outreach/repository";
import { hashInput } from "@/core/jobs";
import { getDevDb } from "@/db/dev";
import { asRole } from "@/db/role-client";
import { processNextJob } from "@/runners/worker";

/**
 * Démonstration HORS LIGNE du Sales Manager : données entièrement FICTIVES (entreprises, tarifs, références de paiement), aucun trafic externe, aucun paiement réel,
 * aucun service payant, aucune infrastructure.
 *   npm run demo:sales
 * Met en scène quatre prospects « intéressés » à des étapes différentes :
 *   Chez Soleil : devis accepté, acompte de 50 % attendu, un paiement partiel confirmé    |  Boutique Wax Élégance : acompte confirmé, dossier de transfert préparé
 *   Cabinet Équilibre : qualification en cours (rien de confirmé)                          |  Hôtel Palmeraie : intéressé, aucune opportunité (à ouvrir par un humain)
 * Les validations, acceptations et confirmations sont des actes HUMAINS : posés ici avec l'humain déclaré de la base locale, uniquement pour la démonstration.
 * Les TARIFS ci-dessous sont des exemples fictifs de démonstration, pas des prix de l'agence. Réservé à la base locale : à lancer serveur Next arrêté. Résultat visible dans /sales.
 */
async function main(): Promise<void> {
  const { db, adminUserId } = await getDevDb();
  const prospecting = asRole(db, "app_prospecting");
  const human = new SalesAdminRepository(asRole(db, "app_admin", { adminUserId }), adminUserId);
  const agent = new SalesManagerAgent({ db: prospecting });
  const outreach = new OutreachRepository(prospecting);

  // --- catalogue fictif (un humain fixe les prix) ---
  const item = async (code: string, label: string, kind: string, prices: Record<string, number>, extra: Record<string, unknown> = {}) => {
    const id = await human.upsertPriceItem({ code, label, kind: kind as never, billing: "one_time", unit: "unité", projectTypes: [], includedPages: null, minQty: 1, maxQty: 100, description: null, active: true, ...extra } as never);
    for (const [cur, amount] of Object.entries(prices)) await human.setPrice(id, cur, amount);
  };
  await item("base_showcase", "Site vitrine (5 pages comprises) — tarif de démonstration", "base", { GNF: 2_000_000, USD: 25_000, EUR: 23_000 }, { projectTypes: ["showcase"], includedPages: 5 });
  await item("base_restaurant", "Site de restaurant (5 pages comprises) — tarif de démonstration", "base", { GNF: 2_500_000, USD: 30_000 }, { projectTypes: ["restaurant"], includedPages: 5 });
  await item("extra_page", "Page supplémentaire — tarif de démonstration", "extra_page", { GNF: 100_000, USD: 1_500 });
  await item("booking_form", "Formulaire de réservation — tarif de démonstration", "feature", { GNF: 500_000, USD: 6_000 }, { label: "Formulaire de réservation" });
  await human.upsertDiscount({ code: "welcome", label: "Remise de bienvenue (démonstration)", percentBps: 500, agentApplicable: false, active: true });

  // --- prospects fictifs « intéressés » (ce que produit l'Outreach) ---
  const make = async (name: string, sector: string, domain: string, n: number): Promise<string> => {
    const phone = `+22461100${String(2000 + n)}`;
    const id = (await db.query<{ id: string }>(
      `insert into agency.businesses (source, source_id, name, normalized_name, city, sector, sector_confidence, phone_e164, website_url, website_domain)
       values ('manual', $1, $2, lower($2), 'Conakry', $3, 0.8, $4, $5, $6) returning id`, [`demo-sales-${randomUUID()}`, name, sector, phone, `https://${domain}/`, domain])).rows[0]!.id;
    await db.query("insert into agency.contacts (business_id, channel, value) values ($1, 'whatsapp', $2)", [id, phone]);
    await outreach.ensureProspect(id);
    await db.exec("set session_replication_role = replica");
    try { await db.query("update agency.outreach_prospects set status = 'interested' where business_id = $1", [id]); } finally { await db.exec("set session_replication_role = origin"); }
    return id;
  };
  const exists = (await db.query<{ n: number }>("select count(*)::int n from agency.businesses where name = 'Chez Soleil'")).rows[0]!.n > 0;
  if (exists) { process.stdout.write("Données de démonstration déjà présentes : rien à faire.\n"); await db.close(); return; }
  const soleil = await make("Chez Soleil", "restaurant", "chez-soleil.exemple-fictif.test", 1);
  const wax = await make("Boutique Wax Élégance", "retail", "wax-elegance.exemple-fictif.test", 2);
  const cabinet = await make("Cabinet Équilibre", "services", "cabinet-equilibre.exemple-fictif.test", 3);

  const run = async (payload: Record<string, unknown>, businessId: string | null) => {
    await db.query("select agency.enqueue_job('follow_up', $1::uuid, null, $2::jsonb, $3, $4)", [businessId, JSON.stringify(payload), `demo-sales-${randomUUID()}`, hashInput(payload)]);
    const r = await processNextJob({ db: prospecting, handlers: { follow_up: agent }, allowedSteps: ["follow_up"], workerId: "demo" });
    process.stdout.write(`${JSON.stringify(payload).slice(0, 70)} : ${r?.outcome}\n`);
  };
  await run({ action: "intake" }, null);
  await make("Hôtel Palmeraie", "hotel", "hotel-palmeraie.exemple-fictif.test", 4);   // intéressé APRÈS l'accueil : reste sans opportunité
  const opp = async (b: string) => (await db.query<{ id: string }>("select id from agency.sales_opportunities where business_id = $1", [b])).rows[0]!.id;
  const brief = async (id: string, name: string, over: Record<string, unknown> = {}) => {
    const v: Record<string, unknown> = { company_name: name, contact_name: "Contact fictif", contact_channels: [{ channel: "whatsapp", value: "+224611002000" }], project_type: "showcase", site_goal: "Présenter l'activité et ses services", page_count: 7, languages: ["fr"], ...over };
    for (const [field, value] of Object.entries(v)) await human.confirm(id, { field: field as never, value, sourceKind: "client_statement", sourceRef: "échange fictif de démonstration", note: null });
  };
  const toSent = async (b: string, id: string) => {
    await run({ action: "qualify", opportunityId: id }, b);
    await run({ action: "prepare_proposal", opportunityId: id }, b);
    const v = (await db.query<{ id: string }>("select v.id from agency.sales_quote_versions v join agency.sales_quotes q on q.id = v.quote_id where q.opportunity_id = $1 order by v.version desc limit 1", [id])).rows[0]!.id;
    await human.validateVersion(v);
    await human.markQuoteSent(v);
    await human.transition(id, "proposal_sent");
    return v;
  };
  const accept = async (id: string, v: string) => {
    await human.recordDecision({ versionId: v, decision: "accepted", decidedByName: "Contact fictif", channel: "whatsapp", evidence: "Message du client : « C'est d'accord pour ce devis » (fictif)" });
    await human.transition(id, "deposit_expected");
  };

  // Chez Soleil : devis accepté, paiement partiel confirmé
  const o1 = await opp(soleil);
  await brief(o1, "Chez Soleil", { project_type: "restaurant", page_count: 7, features: ["Formulaire de réservation"] });
  const v1 = await toSent(soleil, o1);
  await accept(o1, v1);
  const p1 = await human.declarePayment({ opportunityId: o1, versionId: v1, kind: "deposit", methodCode: "mobile_money", reference: "DEMO-MM-0001", amount: 1_000_000, currency: "GNF", payerName: "Contact fictif" });
  await human.confirmPayment(p1, { confirmedAmount: 1_000_000, verificationMethod: "mobile_money_statement", note: "Démonstration : montant fictif" });
  await human.declarePayment({ opportunityId: o1, versionId: v1, kind: "deposit", methodCode: "bank_transfer", reference: "DEMO-VIR-0002", amount: 500_000, currency: "GNF" });

  // Boutique Wax Élégance : acompte confirmé, dossier préparé
  const o2 = await opp(wax);
  await brief(o2, "Boutique Wax Élégance", { project_type: "showcase", page_count: 5 });
  const v2 = await toSent(wax, o2);
  await accept(o2, v2);
  const p2 = await human.declarePayment({ opportunityId: o2, versionId: v2, kind: "deposit", methodCode: "bank_transfer", reference: "DEMO-VIR-0100", amount: 1_000_000, currency: "GNF" });
  await human.confirmPayment(p2, { confirmedAmount: 1_000_000, verificationMethod: "bank_statement", note: "Démonstration : montant fictif" });
  await run({ action: "prepare_handoff", opportunityId: o2 }, wax);

  // Cabinet Équilibre : qualification en cours
  void cabinet;
  process.stdout.write("Démonstration prête : ouvrez /sales (aucun envoi, aucun paiement réel, aucune infrastructure).\n");
  await db.close();
}
main().catch((e) => { process.stderr.write(`${(e as Error).stack ?? e}\n`); process.exit(1); });
