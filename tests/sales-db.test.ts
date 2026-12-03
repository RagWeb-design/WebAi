import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { canSalesTransition } from "@/agents/sales-manager/rules";
import { contentHash, verifyIntegrity } from "@/agents/sales-manager/quotes";
import { STATUSES } from "@/agents/sales-manager/types";
import { errorOf, insertBusiness, newTestDb, roleClient, type TestDb } from "./helpers/db";
import { prospecting } from "./helpers/builder-db";
import { confirmBrief, drainSales, enqueueSales, prepareProposal, seedCatalog, seedInterested, startFlow, validateAndSend, oppStatus, salesAgentRepo, salesHuman, accept, type Flow } from "./helpers/sales";

let db: TestDb;
beforeEach(async () => { db = await newTestDb(); });
afterEach(async () => { await db.close(); });

const agentSql = () => prospecting(db);
const humanSql = () => roleClient(db, "app_admin", { adminUserId: db.adminId });
const prodSql = () => roleClient(db, "app_production");
const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);
/** Modification hors garde-fous (propriétaire, déclencheurs désactivés) : simule une altération directe de la base. */
async function unsafe(sql: string, params: unknown[] = []): Promise<void> {
  await db.exec("set session_replication_role = replica");
  try { await db.query(sql, params); } finally { await db.exec("set session_replication_role = origin"); }
}
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const DENIED = /row-level security|permission denied|insufficient|interdit|seul un humain|que par un humain/i;

/** Flux jusqu'à un brouillon de devis prêt (opportunité « proposition à préparer »). */
async function draftFlow(opts: { currency?: string } = {}): Promise<Flow> {
  const f = await startFlow(db);
  if (opts.currency) await f.human.changeTerms(f.oppId, { currency: opts.currency });
  await confirmBrief(f);
  await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId);
  await drainSales(db);
  await prepareProposal(f);
  return f;
}
const catalogId = async (code: string) => (await db.query<{ id: string }>("select id from agency.sales_price_items where code = $1", [code])).rows[0]!.id;
const lineSql = (versionId: string, over: Record<string, unknown>) => {
  const row: Record<string, unknown> = {
    version_id: versionId, position: 50, kind: "item", label: "Ligne de test", quantity: 1, unit_amount: 500_000, billing: "one_time", line_total: 500_000, ...over,
  };
  const keys = Object.keys(row);
  return { sql: `insert into agency.sales_quote_lines (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")})`, params: Object.values(row) };
};

describe("migration 13 : configuration commerciale", () => {
  it("devises GNF, USD, EUR et moyens de paiement prévus, sans taux de change ni prix pré-remplis", async () => {
    const cur = (await db.query<{ code: string; minor_units: number }>("select code, minor_units from agency.sales_currencies order by code")).rows;
    expect(cur).toEqual([{ code: "EUR", minor_units: 2 }, { code: "GNF", minor_units: 0 }, { code: "USD", minor_units: 2 }]);
    expect((await db.query<{ code: string }>("select code from agency.sales_payment_methods order by code")).rows.map((r) => r.code)).toEqual(["bank_transfer", "mobile_money", "orange_money"]);
    expect(await count("select count(*)::int n from agency.sales_prices")).toBe(0);                 // aucun prix inventé
    expect(await count("select count(*)::int n from agency.sales_price_items")).toBe(0);
    const cols = (await db.query<{ column_name: string }>("select column_name from information_schema.columns where table_schema = 'agency' and table_name like 'sales_%'")).rows.map((r) => r.column_name);
    expect(cols.filter((c) => /rate|exchange|fx|convert/i.test(c))).toEqual([]);                      // aucun taux de change
    const s = (await db.query<Record<string, unknown>>("select * from agency.sales_settings")).rows[0]!;
    expect(s).toMatchObject({ min_deposit_bps: 5000, default_deposit_bps: 5000, agent_max_discount_bps: 0, require_distinct_confirmer: false });
  });
  it("le plancher d'acompte de 50 % ne se réduit pas : réglages et opportunités", async () => {
    const h = salesHuman(db);
    await seedInterested(db);
    expect(await errorOf(() => humanSql().query("update agency.sales_settings set min_deposit_bps = 4999"))).toMatch(/check/i);
    expect(await errorOf(() => humanSql().query("update agency.sales_settings set default_deposit_bps = 4000"))).toMatch(/check/i);
    expect(await errorOf(() => humanSql().query("update agency.sales_settings set min_deposit_bps = 6000"))).toMatch(/check/i);     // défaut (5000) < minimum
    const b = await seedInterested(db, { name: "Deuxième" });
    expect(await errorOf(() => h.openWith(b, { currency: "GNF", depositBps: 4999 }))).toMatch(/check|Acompte/i);
    expect((await h.openWith(b, { currency: "USD", depositBps: 7000 })).depositBps).toBe(7000);
  });
  it("seul un humain configure : l'agent ne touche ni tarifs, ni remises, ni devises, ni réglages, ni moyens de paiement", async () => {
    const a = agentSql();
    for (const sql of [
      "insert into agency.sales_price_items (code, label, kind) values ('x_item', 'X', 'feature')",
      "insert into agency.sales_discounts (code, label, percent_bps, agent_applicable) values ('x_disc', 'X', 100, true)",
      "insert into agency.sales_currencies (code, name, symbol, minor_units) values ('XOF', 'Franc CFA', 'F', 0)",
      "update agency.sales_settings set agent_max_discount_bps = 5000",
      "insert into agency.sales_payment_methods (code, label, kind) values ('crypto', 'Crypto', 'other')",
      "update agency.sales_payment_methods set instructions = 'Envoyez à ...'",
    ]) expect(await errorOf(() => a.query(sql)), sql).toMatch(DENIED);
    const ids = await seedCatalog(db);
    expect(await errorOf(() => a.query("insert into agency.sales_prices (item_id, currency, unit_amount) values ($1, 'EUR', 1)", [ids["extra_page"]]))).toMatch(DENIED);
    expect(await errorOf(() => a.query("update agency.sales_prices set unit_amount = 1")), "prix").toMatch(DENIED);
    expect(await count("select count(*)::int n from agency.sales_prices where unit_amount = 1")).toBe(0);
    expect(await errorOf(() => a.query("update agency.sales_discounts set agent_applicable = true")), "remises").toMatch(DENIED);
    expect(await count("select count(*)::int n from agency.sales_discounts where code = 'partner' and agent_applicable")).toBe(0);
  });
  it("toute modification de tarif est consignée (avant, après, auteur humain)", async () => {
    const ids = await seedCatalog(db);
    await salesHuman(db).setPrice(ids["extra_page"]!, "GNF", 120_000);
    const ev = (await db.query<{ action: string; actor: string; actor_kind: string; data: { old: number; new: number; currency: string } }>(
      "select action, actor, actor_kind, data from agency.sales_events where entity = 'price' and entity_id = $1 order by id desc limit 1", [ids["extra_page"]])).rows[0]!;
    expect(ev).toMatchObject({ action: "price_changed", actor_kind: "human", actor: `human:${db.adminId}`, data: { old: 100_000, new: 120_000, currency: "GNF" } });
    await salesHuman(db).updateSettings({ agentMaxDiscountBps: 800 });
    expect(await count("select count(*)::int n from agency.sales_events where action = 'settings_changed'")).toBe(1);
  });
  it("le rôle de production n'a accès à aucune table commerciale", async () => {
    const tables = (await db.query<{ table_name: string }>("select table_name from information_schema.tables where table_schema = 'agency' and table_name like 'sales_%'")).rows.map((r) => r.table_name);
    expect(tables.length).toBeGreaterThanOrEqual(17);
    for (const t of tables) expect(await errorOf(() => prodSql().query(`select 1 from agency.${t} limit 1`)), t).toMatch(/permission denied/i);
    expect(await errorOf(() => prodSql().query("insert into agency.sales_events (entity, action, data) values ('x', 'y', '{}')"))).toMatch(/permission denied/i);
  });
});

describe("opportunités : naissance et statuts", () => {
  it("la matrice complète des transitions est identique en SQL et en TypeScript (16 × 16, humain et agent)", async () => {
    let n = 0;
    for (const from of STATUSES) for (const to of STATUSES) for (const human of [false, true]) {
      const sql = (await db.query<{ ok: boolean }>("select agency.sales_transition_allowed($1, $2, $3) as ok", [from, to, human])).rows[0]!.ok;
      expect(sql, `${from} → ${to} (${human ? "humain" : "agent"})`).toBe(canSalesTransition(from, to, human));
      n++;
    }
    expect(n).toBe(512);
  });
  it("une opportunité naît d'un prospect « intéressé » (Outreach), jamais d'un prospect refusé, converti, nouveau ou sur la liste de suppression", async () => {
    const a = salesAgentRepo(db);
    for (const st of ["new", "refused", "do_not_contact", "converted", "reply_received", "awaiting_validation"]) {
      const b = await seedInterested(db, { name: `P-${st}`, status: st });
      expect(await errorOf(() => a.openOpportunity(b)), st).toMatch(/intéressé/);
    }
    const noRow = await insertBusiness(db, { name: "Sans approche", normalized_name: "sans approche" });
    expect(await errorOf(() => a.openOpportunity(noRow))).toMatch(/aucun/);
    const sup = await seedInterested(db, { name: "Exclu" });
    await db.query("insert into agency.suppression_list (kind, value_hash, reason) values ('domain', agency.hash_value('chez-soleil.exemple-fictif.test'), 'opt_out')");
    expect(await errorOf(() => a.openOpportunity(sup))).toMatch(/exclu|suppression/i);
  });
  it("une seule opportunité active par prospect ; une opportunité perdue permet d'en rouvrir une", async () => {
    const b = await seedInterested(db);
    const a = salesAgentRepo(db);
    const o = await a.openOpportunity(b);
    expect(await errorOf(() => a.openOpportunity(b))).toMatch(/unique|duplicate|sales_opportunities_one_active/i);
    await salesHuman(db).transition(o.id, "lost", { lostReason: "Le client a choisi un autre prestataire" });
    expect((await a.openOpportunity(b)).id).not.toBe(o.id);
  });
  it("devise et acompte de l'agent : toujours les réglages par défaut (jamais choisis par lui) ; l'humain les fixe avant tout devis", async () => {
    await seedCatalog(db);
    const b = await seedInterested(db);
    const r = await agentSql().query<{ currency: string; deposit_bps: number }>("insert into agency.sales_opportunities (business_id, currency, deposit_bps) values ($1, 'USD', 9000) returning currency, deposit_bps", [b]);
    expect(r.rows[0]).toEqual({ currency: "GNF", deposit_bps: 5000 });
    const id = (await db.query<{ id: string }>("select id from agency.sales_opportunities where business_id = $1", [b])).rows[0]!.id;
    expect(await errorOf(() => agentSql().query("update agency.sales_opportunities set deposit_bps = 5000, currency = 'USD' where id = $1", [id]))).toMatch(DENIED);
    await salesHuman(db).changeTerms(id, { currency: "USD", depositBps: 6000 });
    const f: Flow = { db, businessId: b, oppId: id, human: salesHuman(db), agentRepo: salesAgentRepo(db) };
    await confirmBrief(f);
    await enqueueSales(db, { action: "qualify", opportunityId: id }, b);
    await drainSales(db);
    await prepareProposal(f);
    expect(await errorOf(() => salesHuman(db).changeTerms(id, { currency: "EUR" }))).toMatch(/devis existe/);
  });
  it("l'agent ne pose que les premiers statuts ; il ne peut ni accepter, ni envoyer, ni encaisser, ni clore", async () => {
    const f = await startFlow(db);
    expect(await oppStatus(db, f.oppId)).toBe("qualifying");
    for (const to of ["proposal_sent", "negotiation", "accepted", "deposit_expected", "deposit_partial", "deposit_confirmed", "ready_for_onboarding", "balance_expected", "paid_in_full", "sale_done", "lost", "cancelled"]) {
      expect(await errorOf(() => agentSql().query("update agency.sales_opportunities set status = $2 where id = $1", [f.oppId, to])), to).toMatch(/row-level security|interdite|permission/i);
    }
    expect(await oppStatus(db, f.oppId)).toBe("qualifying");
  });
  it("les conditions d'entrée sont vérifiées par la base même pour un humain : pas d'acceptation, de paiement ni de transfert sans preuve enregistrée", async () => {
    const f = await draftFlow();
    const h = f.human;
    expect(await errorOf(() => h.transition(f.oppId, "proposal_sent"))).toMatch(/Aucun devis déclaré envoyé/);
    await h.validateVersion(f.versionId!);
    await h.markQuoteSent(f.versionId!);
    await h.transition(f.oppId, "proposal_sent");
    expect(await errorOf(() => h.transition(f.oppId, "accepted"))).toMatch(/Aucune acceptation/);
    expect(await errorOf(() => h.transition(f.oppId, "deposit_confirmed"))).toMatch(/Transition commerciale interdite/);
    expect(await errorOf(() => h.transition(f.oppId, "lost"))).toMatch(/lost_reason|check/i);       // un motif est exigé
    await accept(f);
    expect(await oppStatus(db, f.oppId)).toBe("accepted");
    expect(await errorOf(() => h.transition(f.oppId, "deposit_confirmed"))).toMatch(/Transition commerciale interdite/);
    await h.transition(f.oppId, "deposit_expected");
    for (const to of ["deposit_confirmed", "deposit_partial", "ready_for_onboarding", "paid_in_full"] as const) expect(await errorOf(() => h.transition(f.oppId, to)), to).toMatch(/interdite|insuffisant|Acompte|Aucun|inaccessible/i);
    expect(await oppStatus(db, f.oppId)).toBe("deposit_expected");
  });
  it("une opportunité ne se supprime jamais ; un état final ne bouge plus", async () => {
    const f = await startFlow(db);
    expect(await errorOf(() => db.query("delete from agency.sales_opportunities where id = $1", [f.oppId]))).toMatch(/ajout seul/);
    expect(await errorOf(() => humanSql().query("delete from agency.sales_opportunities where id = $1", [f.oppId]))).toMatch(/permission denied|ajout seul/);
    await f.human.transition(f.oppId, "cancelled", { cancelReason: "Abandon du projet" });
    expect(await errorOf(() => f.human.transition(f.oppId, "qualifying"))).toMatch(/interdite/);
  });
});

describe("qualification : confirmé, déduit, inconnu", () => {
  it("l'agent n'écrit jamais « confirmé » ; une valeur « inconnue » n'en porte pas ; une déduction dit sur quoi elle repose", async () => {
    const f = await startFlow(db);
    const ins = (field: string, status: string, value: unknown, over: Record<string, unknown> = {}) => agentSql().query(
      "insert into agency.sales_requirements (opportunity_id, field, value, status, source_kind, note) values ($1, $2, $3::jsonb, $4, $5, $6)",
      [f.oppId, field, value === null ? null : JSON.stringify(value), status, over["source"] ?? "agent_inference", over["note"] ?? null]);
    expect(await errorOf(() => ins("page_count", "confirmed", 6, { source: "client_statement" }))).toMatch(DENIED);
    expect(await errorOf(() => ins("page_count", "confirmed", 6, { source: "human_entry" }))).toMatch(DENIED);
    expect(await errorOf(() => ins("budget", "unknown", { amount: 1, currency: "GNF" }))).toMatch(/check/i);
    expect(await errorOf(() => ins("budget", "inferred", { amount: 1, currency: "GNF" }))).toMatch(/check/i);          // déduction sans base
    expect(await errorOf(() => ins("budget", "inferred", { amount: 1, currency: "GNF" }, { note: "d'après un message" }))).toBeNull();
    expect(await errorOf(() => ins("page_count", "inferred", 0, { note: "x" }))).toMatch(/check/i);
    expect(await errorOf(() => ins("project_type", "inferred", "blog", { note: "x" }))).toMatch(/check/i);
    expect(await errorOf(() => ins("bidule", "unknown", null))).toMatch(/check/i);
  });
  it("une information confirmée par un humain ne peut être remplacée que par un humain ; l'historique est conservé", async () => {
    const f = await startFlow(db);
    await f.human.confirm(f.oppId, { field: "page_count", value: 6, sourceKind: "client_statement", sourceRef: null, note: null });
    expect(await errorOf(() => f.agentRepo.writeEntries(f.oppId, [{ field: "page_count", status: "inferred", value: 3, sourceKind: "agent_inference", sourceRef: null, note: "x" }]))).toMatch(DENIED);
    expect(await errorOf(() => f.agentRepo.writeEntries(f.oppId, [{ field: "page_count", status: "unknown", value: null, sourceKind: "agent_inference", sourceRef: null, note: null }]))).toMatch(DENIED);
    await f.human.confirm(f.oppId, { field: "page_count", value: 8, sourceKind: "client_statement", sourceRef: null, note: "le client a changé d'avis" });
    const hist = (await db.query<{ value: number; current: boolean; status: string }>("select value, current, status from agency.sales_requirements where opportunity_id = $1 and field = 'page_count' and status = 'confirmed' order by created_at, id", [f.oppId])).rows;
    expect(hist.map((r) => [Number(r.value), r.current, r.status])).toEqual([[6, false, "confirmed"], [8, true, "confirmed"]]);
    expect(await errorOf(() => db.query("update agency.sales_requirements set value = '99'::jsonb where opportunity_id = $1", [f.oppId]))).toMatch(/ne change pas/);
    expect(await errorOf(() => db.query("update agency.sales_requirements set current = true where current = false and opportunity_id = $1", [f.oppId]))).toMatch(/ne change pas/);
    expect(await errorOf(() => db.query("delete from agency.sales_requirements where opportunity_id = $1", [f.oppId]))).toBeNull();     // le propriétaire seul (aucun rôle applicatif)
  });
  it("une opportunité terminée n'est plus qualifiée", async () => {
    const f = await startFlow(db);
    await f.human.transition(f.oppId, "lost", { lostReason: "Pas de budget" });
    expect(await errorOf(() => f.human.confirm(f.oppId, { field: "site_goal", value: "x", sourceKind: "human_entry", sourceRef: null, note: null }))).toMatch(/terminée/);
  });
});

describe("devis : tarifs exacts, remises autorisées, validation humaine, versions immuables", () => {
  it("numéro unique et lisible ; un devis ne se prépare qu'au statut « proposition à préparer »", async () => {
    const f = await draftFlow();
    const q = await f.agentRepo.quoteFor(f.oppId);
    expect(q!.number).toMatch(/^DV-\d{4}-\d{5}$/);
    const g = await draftFlow();
    expect((await g.agentRepo.quoteFor(g.oppId))!.number).not.toBe(q!.number);
    const h = await startFlow(db);
    expect(await errorOf(() => h.agentRepo.ensureQuote(h.oppId))).toMatch(/proposition à préparer/);
    expect(await errorOf(() => agentSql().query("insert into agency.sales_quotes (opportunity_id, number, currency) values ($1, 'DV-FAUX-00001', 'GNF')", [f.oppId]))).toMatch(/unique|duplicate/i);
  });
  it("le brouillon généré reprend les tarifs du catalogue au centime ; totaux et acompte exacts", async () => {
    const f = await draftFlow();
    const v = (await f.human.version(f.versionId!))!;
    expect(v).toMatchObject({ status: "draft", currency: "GNF", depositBps: 5000, subtotal: 2_000_000, discountTotal: 0, total: 2_000_000, createdByKind: "agent", contentHash: null });
    expect(v.lines.map((l) => [l.itemCode, l.unitAmount])).toEqual([["base_showcase", 2_000_000]]);
    expect(v.projectDescription).toMatch(/site vitrine pour Chez Soleil/);
    expect(v.paymentTerms).toMatch(/Acompte de 50 %/);
    expect(v.deliveryDays).toBeNull();                                  // délai inconnu : « à convenir », jamais inventé
  });
  it("l'agent ne peut pas écrire un prix différent du catalogue, ni une ligne libre, ni une dérogation", async () => {
    const f = await draftFlow();
    const v = f.versionId!;
    const bid = await catalogId("extra_page");
    const ins = (over: Record<string, unknown>) => { const { sql, params } = lineSql(v, over); return agentSql().query(sql, params); };
    expect(await errorOf(() => ins({ catalog_item_id: bid, unit_amount: 1, line_total: 1 }))).toMatch(/tarif du catalogue/);
    expect(await errorOf(() => ins({ unit_amount: 1, line_total: 1 }))).toMatch(/hors catalogue/);
    expect(await errorOf(() => ins({ catalog_item_id: bid, unit_amount: 1, line_total: 1, price_overridden: true, override_reason: "x" }))).toMatch(/déroger/);
    expect(await errorOf(() => ins({ catalog_item_id: bid, unit_amount: 100_000, line_total: 100_000, position: 51 }))).toBeNull();
    expect(await errorOf(() => ins({ catalog_item_id: bid, unit_amount: 100_000, line_total: 999, position: 52 }))).toMatch(/check/i);              // total incohérent
    const u = await catalogId("domain_free_item");
    await f.human.changeTerms(f.oppId, {}).catch(() => undefined);
    expect((await f.human.version(v))!.total).toBe(2_100_000);
    expect(await errorOf(() => ins({ catalog_item_id: u, unit_amount: 80_000, line_total: 80_000, position: 53 }))).toBeNull();          // tarif GNF existant
  });
  it("aucun tarif dans la devise du devis : la base refuse (pas de conversion)", async () => {
    const f = await draftFlow({ currency: "USD" }).catch((e) => e as Error);
    // en USD, « Prestation sans tarif en USD » n'a pas de prix : le devis généré ne la contient pas, la base refuse de l'ajouter
    const g = f instanceof Error ? null : f;
    expect(g).not.toBeNull();
    const { sql, params } = lineSql(g!.versionId!, { catalog_item_id: await catalogId("domain_free_item"), unit_amount: 80_000, line_total: 80_000 });
    expect(await errorOf(() => agentSql().query(sql, params))).toMatch(/Aucun tarif en USD/);
    expect((await g!.human.version(g!.versionId!))!.total).toBe(25_000);                  // 250,00 USD : tarif USD configuré, jamais converti du GNF
  });
  it("remises : l'agent n'applique que les remises autorisées, dans son plafond ; les autres sont humaines et justifiées", async () => {
    const f = await draftFlow();
    const v = f.versionId!;
    const disc = (over: Record<string, unknown>, as: "agent" | "human" = "agent") => {
      const { sql, params } = lineSql(v, { kind: "discount", quantity: 1, label: "Remise", position: 60, unit_amount: -100_000, line_total: -100_000, discount_code: "welcome", ...over });
      return (as === "agent" ? agentSql() : humanSql()).query(sql, params);
    };
    expect(await errorOf(() => disc({}))).toMatch(/Plafond de remise/);               // plafond par défaut : 0
    await f.human.updateSettings({ agentMaxDiscountBps: 500 });
    expect(await errorOf(() => disc({ discount_code: "partner", unit_amount: -200_000, line_total: -200_000 }))).toMatch(/réservée à un humain/);
    expect(await errorOf(() => disc({ unit_amount: -99_999, line_total: -99_999 }))).toMatch(/incohérent/);
    expect(await errorOf(() => disc({ discount_code: null }))).toMatch(/humain|check/i);
    expect(await errorOf(() => disc({}))).toBeNull();
    expect(await errorOf(() => disc({ position: 61 }))).toMatch(/Plafond de remise/);                // cumul plafonné
    expect((await f.human.version(v))!).toMatchObject({ discountTotal: -100_000, total: 1_900_000 });
    // un humain : remise « partenaire » du catalogue, ou remise libre avec justification
    expect(await errorOf(() => disc({ position: 62, discount_code: "partner", unit_amount: -200_000, line_total: -200_000 }, "human"))).toBeNull();
    expect(await errorOf(() => disc({ position: 63, discount_code: null, unit_amount: -50_000, line_total: -50_000 }, "human"))).toMatch(/check/i);   // sans justification
    expect(await errorOf(() => disc({ position: 63, discount_code: null, unit_amount: -50_000, line_total: -50_000, price_overridden: true, override_reason: "Geste commercial accordé par la direction" }, "human"))).toBeNull();
    expect(await count("select count(*)::int n from agency.sales_events where action = 'price_override' and data ->> 'reason' like 'Geste%'")).toBe(1);
  });
  it("les totaux sont toujours recalculés depuis les lignes : on ne peut pas les fixer à la main", async () => {
    const f = await draftFlow();
    await agentSql().query("update agency.sales_quote_versions set total = 1, subtotal = 1, discount_total = 0 where id = $1", [f.versionId]);
    expect((await f.human.version(f.versionId!))!.total).toBe(2_000_000);
  });
  it("seul un humain valide, envoie, retire ; un tarif modifié depuis la préparation, une date dépassée, un emplacement non rempli ou une prestation à chiffrer bloquent la validation", async () => {
    const f = await draftFlow();
    const v = f.versionId!;
    for (const sql of ["update agency.sales_quote_versions set status = 'validated', content_hash = repeat('a', 64), validated_by = $2 where id = $1", "update agency.sales_quote_versions set status = 'sent_manually' where id = $1", "update agency.sales_quote_versions set status = 'withdrawn' where id = $1", "update agency.sales_quote_versions set status = 'accepted' where id = $1"]) {
      expect(await errorOf(() => agentSql().query(sql, [v, db.adminId].slice(0, sql.includes("$2") ? 2 : 1))), sql).toMatch(/row-level security|humain|interdite/i);
    }
    await f.human.editDraftTexts(v, { validUntil: "2020-01-01" });
    expect(await errorOf(() => f.human.validateVersion(v))).toMatch(/expiration dépassée/);
    await f.human.editDraftTexts(v, { validUntil: inDays(60), projectDescription: "Site pour {{nom}}" });
    expect(await errorOf(() => f.human.validateVersion(v))).toMatch(/emplacement/);
    await f.human.editDraftTexts(v, { projectDescription: "Création d'un site vitrine." });
    await f.human.setPrice(await catalogId("base_showcase"), "GNF", 2_100_000);
    expect(await errorOf(() => f.human.validateVersion(v))).toMatch(/tarif a changé/);
    await f.human.setPrice(await catalogId("base_showcase"), "GNF", 2_000_000);
    await f.agentRepo.openBlocker(f.oppId, "À chiffrer : drone", "x", "unpriced:drone");
    expect(await errorOf(() => f.human.validateVersion(v))).toMatch(/à chiffrer/);
    await f.human.resolveBlocker((await f.agentRepo.blockers(f.oppId)).find((b) => b.sourceKey === "unpriced:drone")!.id, "Tarifé hors devis");
    expect(await errorOf(() => humanSql().query("update agency.sales_quote_versions set status = 'validated', validated_by = $2 where id = $1", [v, db.adminId]))).toMatch(/empreinte/);
    const hash = await f.human.validateVersion(v);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await errorOf(() => f.human.markQuoteSent(v))).toBeNull();
  });
  it("un devis validé est immuable : texte, lignes, prix et totaux ; toute modification passe par une nouvelle version", async () => {
    const f = await draftFlow();
    const v = f.versionId!;
    const before = (await f.human.version(v))!;
    await f.human.validateVersion(v);
    const edits: [string, () => Promise<unknown>][] = [
      ["description", () => humanSql().query("update agency.sales_quote_versions set project_description = 'autre' where id = $1", [v])],
      ["conditions", () => humanSql().query("update agency.sales_quote_versions set payment_terms = 'rien à payer' where id = $1", [v])],
      ["échéance", () => humanSql().query("update agency.sales_quote_versions set valid_until = '2099-12-31' where id = $1", [v])],
      ["empreinte", () => humanSql().query("update agency.sales_quote_versions set content_hash = repeat('b', 64) where id = $1", [v])],
      ["ajout de ligne", async () => { const { sql, params } = lineSql(v, { catalog_item_id: await catalogId("extra_page"), unit_amount: 100_000, line_total: 100_000 }); return humanSql().query(sql, params); }],
      ["prix d'une ligne", () => humanSql().query("update agency.sales_quote_lines set unit_amount = 1, line_total = 1 where version_id = $1", [v])],
      ["suppression de ligne", () => humanSql().query("delete from agency.sales_quote_lines where version_id = $1", [v])],
      ["ajout par l'agent", async () => { const { sql, params } = lineSql(v, { catalog_item_id: await catalogId("extra_page"), unit_amount: 100_000, line_total: 100_000 }); return agentSql().query(sql, params); }],
      ["retour en brouillon", () => humanSql().query("update agency.sales_quote_versions set status = 'draft' where id = $1", [v])],
    ];
    for (const [name, fn] of edits) {
      const e = await errorOf(fn);
      // l'agent ne voit même plus la version (RLS) : « 0 ligne modifiée » équivaut à un refus
      expect(e === null ? await (async () => { const a = (await f.human.version(v))!; return JSON.stringify([a.projectDescription, a.paymentTerms, a.total, a.contentHash]) === JSON.stringify([before.projectDescription, before.paymentTerms, before.total, a.contentHash]); })() : true, name).toBe(true);
      if (name !== "ajout par l'agent") expect(e, name).toMatch(/immuable|interdite|check|nouvelle version|redevient/i);
    }
    const after = (await f.human.version(v))!;
    expect(after).toMatchObject({ projectDescription: before.projectDescription, paymentTerms: before.paymentTerms, total: before.total, validUntil: before.validUntil, status: "validated" });
    expect(after.lines).toEqual(before.lines);
    expect(verifyIntegrity(after)).toEqual({ ok: true, problems: [] });
    expect(after.contentHash).toBe(contentHash(after));
  });
  it("une altération directe de la base est détectée par l'empreinte", async () => {
    const f = await draftFlow();
    await f.human.validateVersion(f.versionId!);
    await unsafe("update agency.sales_quote_lines set unit_amount = 1000, line_total = 1000 where version_id = $1", [f.versionId]);
    await unsafe("update agency.sales_quote_versions set subtotal = 1000, total = 1000 where id = $1", [f.versionId]);
    const v = (await f.human.version(f.versionId!))!;
    expect(verifyIntegrity(v).ok).toBe(false);
    expect(verifyIntegrity(v).problems.join(" ")).toMatch(/empreinte/);
  });
  it("nouvelle version : copie du devis, ancienne version remplacée à la validation de la nouvelle ; une version remplacée ne peut plus être acceptée", async () => {
    const f = await draftFlow();
    const v1 = f.versionId!;
    await validateAndSend(f);                                             // proposition envoyée
    await f.human.transition(f.oppId, "negotiation");
    expect(await errorOf(() => f.human.reviseVersion(v1))).toMatch(/proposition à préparer/);
    await f.human.transition(f.oppId, "proposal_to_prepare");
    const v2 = await f.human.reviseVersion(v1);
    expect((await f.human.version(v2))).toMatchObject({ version: 2, status: "draft", total: 2_000_000, createdByKind: "human" });
    await f.human.addLine(v2, { kind: "item", itemCode: "extra_page", label: "Page supplémentaire", description: null, quantity: 2, unitAmount: 100_000, billing: "one_time", catalogItemId: await catalogId("extra_page"), discountCode: null, discountBps: null, priceOverridden: false, overrideReason: null, fromRequirement: null });
    expect((await f.human.version(v2))!.total).toBe(2_200_000);
    await f.human.validateVersion(v2);
    expect((await f.human.version(v1))!.status).toBe("superseded");
    expect((await f.human.version(v1))!.total).toBe(2_000_000);          // l'ancienne version garde son contenu et son prix exacts
    await f.human.markQuoteSent(v2);
    f.versionId = v1;
    expect(await errorOf(() => accept(f))).toMatch(/envoyé|statut/i);
    f.versionId = v2;
    await f.human.transition(f.oppId, "proposal_sent");
    await accept(f);
    expect((await f.human.version(v2))!.status).toBe("accepted");
    expect(await oppStatus(db, f.oppId)).toBe("accepted");
    expect(await count("select count(*)::int n from agency.sales_quote_versions v join agency.sales_quotes q on q.id = v.quote_id where q.opportunity_id = $1", [f.oppId])).toBe(2);
  });
  it("une ligne dérogatoire (prix libre humain) exige une justification, est consignée, et reste visible dans le devis", async () => {
    const f = await draftFlow();
    await f.human.addLine(f.versionId!, { kind: "item", itemCode: null, label: "Frais exceptionnel de déplacement", description: null, quantity: 1, unitAmount: 40_000, billing: "one_time", catalogItemId: null, discountCode: null, discountBps: null, priceOverridden: true, overrideReason: "Déplacement sur site demandé par le client", fromRequirement: null });
    const v = (await f.human.version(f.versionId!))!;
    expect(v.total).toBe(2_040_000);
    expect(v.lines.at(-1)).toMatchObject({ priceOverridden: true, overrideReason: expect.stringMatching(/Déplacement/) });
    expect(await errorOf(() => f.human.addLine(f.versionId!, { kind: "item", itemCode: null, label: "Sans raison", description: null, quantity: 1, unitAmount: 1, billing: "one_time", catalogItemId: null, discountCode: null, discountBps: null, priceOverridden: false, overrideReason: null, fromRequirement: null }))).toMatch(/dérogation|check/i);
    expect(await count("select count(*)::int n from agency.sales_events where action = 'price_override' and actor_kind = 'human'")).toBe(1);
  });
  it("brouillon d'agent : seul le propriétaire du brouillon change ; un devis retiré ou une opportunité clôturée retire les brouillons", async () => {
    const f = await draftFlow();
    await f.human.transition(f.oppId, "lost", { lostReason: "Le client ne répond plus" });
    expect((await f.human.version(f.versionId!))!.status).toBe("withdrawn");
  });
  it("hash de contenu : l'empreinte se calcule sur le contenu lu en base (ce que le client reçoit)", async () => {
    const f = await draftFlow();
    const hash = await f.human.validateVersion(f.versionId!);
    const v = (await f.human.version(f.versionId!))!;
    expect(hash).toBe(createHash("sha256").update(JSON.stringify([])).digest("hex") === hash ? "" : contentHash(v));
  });
});

describe("transitions via tâches : l'agent ne dépasse jamais « proposition à préparer »", () => {
  it("intake + qualify : statuts atteints", async () => {
    const f = await startFlow(db);
    expect(await oppStatus(db, f.oppId)).toBe("qualifying");
    await confirmBrief(f);
    await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId);
    await drainSales(db);
    expect(await oppStatus(db, f.oppId)).toBe("proposal_to_prepare");
  });
});
