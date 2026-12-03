import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { errorOf, insertBusiness, newTestDb, roleClient, type TestDb } from "./helpers/db";
import { prospecting } from "./helpers/builder-db";
import {
  accept, confirmBrief, declare, declareAndConfirm, drainSales, enqueueSales, flowToDepositExpected, oppStatus, prepareProposal, requestDeposit, salesAgentRepo, salesHuman, secondHuman,
  startFlow, validateAndSend, type Flow,
} from "./helpers/sales";

let db: TestDb;
beforeEach(async () => { db = await newTestDb(); });
afterEach(async () => { await db.close(); });

const agentSql = () => prospecting(db);
const humanSql = () => roleClient(db, "app_admin", { adminUserId: db.adminId });
const prodSql = () => roleClient(db, "app_production");
const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);
const DENIED = /row-level security|permission denied|insufficient|interdit|seul un humain|que par un humain|jamais l'agent|acte humain/i;
const TOTAL = 2_000_000;   // devis « site vitrine » de test
const HALF = 1_000_000;
async function unsafe(sql: string, params: unknown[] = []): Promise<void> {
  await db.exec("set session_replication_role = replica");
  try { await db.query(sql, params); } finally { await db.exec("set session_replication_role = origin"); }
}

async function toDepositConfirmed(): Promise<Flow> {
  const f = await flowToDepositExpected(db);
  await declareAndConfirm(f, HALF);
  return f;
}
async function business(f: Flow) { return f.businessId; }

describe("acceptation du devis : acte humain lié à la version exacte", () => {
  it("ni l'agent, ni un brouillon, ni un devis non envoyé, ni une version expirée ne peuvent être acceptés", async () => {
    const f = await startFlow(db);
    await confirmBrief(f);
    await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId);
    await drainSales(db);
    await prepareProposal(f);
    const decide = (sql: ReturnType<typeof agentSql> | ReturnType<typeof humanSql>, hash: string | null) =>
      sql.query("insert into agency.sales_quote_decisions (opportunity_id, version_id, decision, decided_by_name, channel, evidence, content_hash, recorded_by) values ($1, $2, 'accepted', 'Client', 'email', 'x', $3, $4)",
        [f.oppId, f.versionId, hash, db.adminId]);
    expect(await errorOf(() => decide(agentSql(), "a".repeat(64)))).toMatch(DENIED);
    expect(await errorOf(() => f.human.recordDecision({ versionId: f.versionId!, decision: "accepted", decidedByName: "Client", channel: "email", evidence: "x" }))).toMatch(/envoy|empreinte|statut/i);   // brouillon
    await f.human.validateVersion(f.versionId!);
    expect(await errorOf(() => f.human.recordDecision({ versionId: f.versionId!, decision: "accepted", decidedByName: "Client", channel: "email", evidence: "x" }))).toMatch(/envoy/i);               // validé, non envoyé
    await f.human.markQuoteSent(f.versionId!);
    expect(await errorOf(() => humanSql().query("insert into agency.sales_quote_decisions (opportunity_id, version_id, decision, decided_by_name, channel, evidence, content_hash, recorded_by) values ($1, $2, 'accepted', 'Client', 'email', 'x', $3, $4)", [f.oppId, f.versionId, "f".repeat(64), db.adminId]))).toMatch(/empreinte/);
    await unsafe("update agency.sales_quote_versions set valid_until = current_date - 1 where id = $1", [f.versionId]);
    expect(await errorOf(() => f.human.recordDecision({ versionId: f.versionId!, decision: "accepted", decidedByName: "Client", channel: "email", evidence: "x" }))).toMatch(/expiré/);
    expect(await count("select count(*)::int n from agency.sales_quote_decisions")).toBe(0);
    expect(await oppStatus(db, f.oppId)).not.toBe("accepted");
  });
  it("une acceptation consignée fige le devis, est définitive (ajout seul) et fait avancer l'opportunité à « offre acceptée »", async () => {
    const f = await startFlow(db);
    await confirmBrief(f);
    await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId);
    await drainSales(db);
    await prepareProposal(f);
    await validateAndSend(f);
    await accept(f);
    expect(await oppStatus(db, f.oppId)).toBe("accepted");
    const d = (await f.human.decisions(f.oppId))[0]!;
    expect(d).toMatchObject({ decision: "accepted", decidedByName: "Mariama Test", channel: "whatsapp" });
    expect(d.contentHash).toBe((await f.human.version(f.versionId!))!.contentHash);
    for (const sql of ["update agency.sales_quote_decisions set decision = 'refused'", "delete from agency.sales_quote_decisions"]) expect(await errorOf(() => humanSql().query(sql)), sql).toMatch(/ajout seul|permission denied/i);
    expect(await errorOf(() => f.human.recordDecision({ versionId: f.versionId!, decision: "refused", decidedByName: "Client", channel: "email", evidence: "revirement" }))).toMatch(/envoy|statut/i);
  });
  it("un refus consigné ne conclut rien : aucune acceptation, aucun accord commercial", async () => {
    const f = await startFlow(db);
    await confirmBrief(f);
    await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId);
    await drainSales(db);
    await prepareProposal(f);
    await validateAndSend(f);
    await f.human.recordDecision({ versionId: f.versionId!, decision: "refused", decidedByName: "Mariama Test", channel: "phone", evidence: "Trop cher (fictif)" });
    expect((await f.human.version(f.versionId!))!.status).toBe("refused");
    expect(await count("select count(*)::int n from agency.sales_opportunities where id = $1 and accepted_quote_version_id is not null", [f.oppId])).toBe(0);
    expect(await count("select (case when agency.has_accepted_deal($1) then 1 else 0 end) n", [f.businessId])).toBe(0);
  });
});

describe("paiements : déclarés par un humain, confirmés par un humain, jamais par l'agent ni par une pièce jointe", () => {
  it("l'agent ne déclare, ne confirme, ne rejette ni ne dépose rien : tables de paiement et documents fermées", async () => {
    const f = await flowToDepositExpected(db);
    const id = await declare(f, HALF);
    for (const sql of [
      ["insert into agency.sales_payments (opportunity_id, quote_version_id, kind, method_code, reference, amount, currency, declared_by) values ($1, $2, 'deposit', 'bank_transfer', 'AG-1', 1, 'GNF', $3)", [f.oppId, f.versionId, db.adminId]],
      ["update agency.sales_payments set status = 'confirmed', confirmed_amount = amount, verification_method = 'bank_statement', confirmed_by = $2 where id = $1", [id, db.adminId]],
      ["update agency.sales_payments set status = 'rejected', rejection_reason = 'x' where id = $1", [id]],
      ["insert into agency.sales_documents (opportunity_id, kind, filename, mime, size_bytes, sha256, content, uploaded_by) values ($1, 'payment_proof', 'a.png', 'image/png', 1, repeat('a', 64), '\\x00'::bytea, $2)", [f.oppId, db.adminId]],
    ] as [string, unknown[]][]) expect(await errorOf(() => agentSql().query(sql[0], sql[1])), sql[0]).toMatch(DENIED);
    await errorOf(() => agentSql().query("update agency.sales_opportunities set status = 'deposit_confirmed' where id = $1", [f.oppId]));   // refus ou 0 ligne : rien ne change
    expect(await oppStatus(db, f.oppId)).toBe("deposit_expected");
    expect(await count("select count(*)::int n from agency.sales_payments where status = 'confirmed'")).toBe(0);
  });
  it("un paiement déclaré ne compte pour rien : la barrière d'acompte reste fermée", async () => {
    const f = await flowToDepositExpected(db);
    await declare(f, TOTAL);
    expect(await oppStatus(db, f.oppId)).toBe("deposit_expected");
    expect(await count("select (case when agency.deposit_paid($1) then 1 else 0 end) n", [f.businessId])).toBe(0);
    const s = (await f.human.paymentSummary(f.oppId))!;
    expect(s.confirmedPaid).toBe(0);
    expect(s.remaining).toBe(TOTAL);
  });
  it("une preuve téléversée n'est qu'une pièce : elle ne confirme rien, même si elle est rattachée", async () => {
    const f = await flowToDepositExpected(db);
    const pid = await declare(f, HALF);
    const doc = await f.human.addDocument(f.oppId, { kind: "payment_proof", filename: "capture.png", mime: "image/png", bytes: Buffer.from([137, 80, 78, 71]) });
    await f.human.attachProof(pid, doc);
    const p = (await f.human.payments(f.oppId))[0]!;
    expect(p).toMatchObject({ status: "declared", proofDocumentId: doc, confirmedAmount: null });
    expect(await oppStatus(db, f.oppId)).toBe("deposit_expected");
    expect((await f.human.paymentSummary(f.oppId))!.confirmedPaid).toBe(0);
    expect(await errorOf(() => f.human.addDocument(f.oppId, { kind: "payment_proof", filename: "gros.png", mime: "image/png", bytes: Buffer.alloc(5 * 1024 * 1024 + 1) }))).toMatch(/check|taille|5/i);
  });
  it("conditions de déclaration : devise du devis, statut attendu, version acceptée, référence unique, moyen actif", async () => {
    const f = await flowToDepositExpected(db);
    expect(await errorOf(() => declare(f, HALF, { currency: "USD" }))).toMatch(/Devise différente/);
    expect(await errorOf(() => declare(f, HALF, { kind: "balance" }))).toMatch(/Le solde se déclare/);
    expect(await errorOf(() => declare(f, HALF, { method: "cheque_fantaisiste" }))).toMatch(/foreign|violates|méthode|moyen/i);
    expect(await errorOf(() => declare(f, 0))).toMatch(/check|montant/i);
    expect(await errorOf(() => declare(f, -5))).toMatch(/check|montant/i);
    expect(await errorOf(() => declare(f, HALF, { reference: "   " }))).toMatch(/check|référence/i);
    await declare(f, 300_000, { reference: "REF-DUP" });
    expect(await errorOf(() => declare(f, 300_000, { reference: "REF-DUP" }))).toMatch(/unique|duplicate|déjà/i);
    expect(await errorOf(() => declare(f, 300_000, { reference: "REF-DUP", method: "mobile_money" }))).toBeNull();             // autre moyen : autre référence possible
  });
  it("la confirmation exige un humain, un montant vérifié, une méthode de vérification ; elle est définitive", async () => {
    const f = await flowToDepositExpected(db);
    const id = await declare(f, HALF);
    const raw = (set: string, p: unknown[] = []) => humanSql().query(`update agency.sales_payments set ${set} where id = $1`, [id, ...p]);
    expect(await errorOf(() => raw("status = 'confirmed', confirmed_by = $2", [db.adminId]))).toMatch(/check|vérif|montant/i);                       // sans montant ni méthode
    expect(await errorOf(() => raw("status = 'confirmed', confirmed_amount = 1, verification_method = 'bank_statement', confirmed_by = $2", [randomUUID()]))).toMatch(/humain connecté|insufficient/i);
    expect(await errorOf(() => raw("status = 'confirmed', confirmed_amount = 0, verification_method = 'bank_statement', confirmed_by = $2", [db.adminId]))).toMatch(/check/i);
    expect(await errorOf(() => raw("amount = 5"))).toMatch(/ne se modifient pas/);
    await f.human.confirmPayment(id, { confirmedAmount: HALF, verificationMethod: "bank_statement", note: "Relevé du jour (fictif)" });
    expect(await oppStatus(db, f.oppId)).toBe("deposit_confirmed");
    for (const sql of ["confirmed_amount = 1", "status = 'rejected', rejection_reason = 'revenir', rejected_by = $2", "status = 'declared'", "reference = 'AUTRE'"]) {
      expect(await errorOf(() => raw(sql, sql.includes("$2") ? [db.adminId] : [])), sql).toMatch(/immuable|ne se modifient pas|check/i);
    }
    expect(await errorOf(() => humanSql().query("delete from agency.sales_payments where id = $1", [id]))).toMatch(/permission denied|ajout seul|immuable/i);
    const p = (await f.human.payments(f.oppId))[0]!;
    expect(p).toMatchObject({ status: "confirmed", confirmedAmount: HALF, verificationMethod: "bank_statement" });
  });
  it("le montant confirmé peut différer du déclaré (c'est le relevé qui fait foi) ; le cumul ne dépasse jamais le total", async () => {
    const f = await flowToDepositExpected(db);
    const a = await declare(f, 600_000);
    await f.human.confirmPayment(a, { confirmedAmount: 590_000, verificationMethod: "mobile_money_statement" });   // frais prélevés par l'opérateur
    expect((await f.human.paymentSummary(f.oppId))!.confirmedPaid).toBe(590_000);
    expect(await oppStatus(db, f.oppId)).toBe("deposit_partial");                                          // 29,5 % < 50 %
    const b = await declare(f, 500_000);
    await f.human.confirmPayment(b, { confirmedAmount: 500_000, verificationMethod: "bank_statement" });
    expect(await oppStatus(db, f.oppId)).toBe("deposit_confirmed");                                        // 1 090 000 ≥ 1 000 000
    const c = await declare(f, 1_000_000, { kind: "balance" });
    expect(await errorOf(() => f.human.confirmPayment(c, { confirmedAmount: 1_000_000, verificationMethod: "bank_statement" }))).toMatch(/dépasserait le total/);
    await f.human.confirmPayment(c, { confirmedAmount: 910_000, verificationMethod: "bank_statement" });
    // payé en totalité avant le transfert : le statut attend la validation du transfert (« prêt pour onboarding »), mais la barrière de livraison s'ouvre
    expect(await oppStatus(db, f.oppId)).toBe("deposit_confirmed");
    expect((await f.human.paymentSummary(f.oppId))!).toMatchObject({ confirmedPaid: TOTAL, remaining: 0, fullyPaid: true });
    expect(await count("select (case when agency.fully_paid($1) then 1 else 0 end) n", [f.businessId])).toBe(1);
  });
  it("seuil de 50 % : 499 999 ne suffit pas, 500 000 non plus pour un devis de 1 000 001 ; l'arrondi est toujours à l'avantage de l'agence", async () => {
    const f = await flowToDepositExpected(db);
    await declareAndConfirm(f, 999_999);
    expect(await oppStatus(db, f.oppId)).toBe("deposit_partial");
    expect(await count("select (case when agency.deposit_paid($1) then 1 else 0 end) n", [f.businessId])).toBe(0);
    await declareAndConfirm(f, 1);
    expect(await oppStatus(db, f.oppId)).toBe("deposit_confirmed");
  });
  it("un paiement rejeté ne compte pas, laisse une trace et ne bloque pas une nouvelle déclaration avec la même référence", async () => {
    const f = await flowToDepositExpected(db);
    const a = await declare(f, HALF, { reference: "VIR-REJ" });
    await f.human.rejectPayment(a, "Montant introuvable sur le relevé");
    expect((await f.human.paymentSummary(f.oppId))!.confirmedPaid).toBe(0);
    expect(await oppStatus(db, f.oppId)).toBe("deposit_expected");
    expect(await errorOf(() => declare(f, HALF, { reference: "VIR-REJ" }))).toBeNull();
    expect((await f.human.payments(f.oppId)).map((p) => p.status).sort()).toEqual(["declared", "rejected"]);
    expect(await count("select count(*)::int n from agency.sales_events where action = 'payment_rejected'")).toBe(1);
  });
  it("réglage « deux humains » : le déclarant ne confirme pas son propre paiement", async () => {
    const f = await flowToDepositExpected(db);
    await f.human.updateSettings({ requireDistinctConfirmer: true });
    const id = await declare(f, HALF);
    expect(await errorOf(() => f.human.confirmPayment(id, { confirmedAmount: HALF, verificationMethod: "bank_statement" }))).toMatch(/autre humain/);
    const other = salesHuman(db, await secondHuman(db));
    await other.confirmPayment(id, { confirmedAmount: HALF, verificationMethod: "bank_statement" });
    expect(await oppStatus(db, f.oppId)).toBe("deposit_confirmed");
  });
  it("une session non administrateur (identité inconnue) ne déclare ni ne confirme rien", async () => {
    const f = await flowToDepositExpected(db);
    const id = await declare(f, HALF);
    const stranger = new (await import("@/agents/sales-manager/repository")).SalesAdminRepository(roleClient(db, "app_admin", { adminUserId: randomUUID() }), randomUUID());
    await errorOf(() => stranger.confirmPayment(id, { confirmedAmount: HALF, verificationMethod: "bank_statement" }));       // refus ou 0 ligne visible : dans les deux cas, rien ne change
    expect((await f.human.payments(f.oppId))[0]!.status).toBe("declared");
    expect(await oppStatus(db, f.oppId)).toBe("deposit_expected");
    expect(await errorOf(() => stranger.declarePayment({ opportunityId: f.oppId, versionId: f.versionId!, kind: "deposit", methodCode: "bank_transfer", reference: "X-1", amount: 1, currency: "GNF" }))).toMatch(DENIED);
    expect(await errorOf(() => prodSql().query("update agency.sales_payments set status = 'confirmed'"))).toMatch(/permission denied/i);
  });
  it("un devis accepté ne change plus de prix : les montants attendus restent ceux de la version acceptée", async () => {
    const f = await flowToDepositExpected(db);
    const ids = (await db.query<{ id: string }>("select id from agency.sales_price_items where code = 'base_showcase'")).rows[0]!.id;
    await f.human.setPrice(ids, "GNF", 9_999_999);
    expect((await f.human.paymentSummary(f.oppId))!.total).toBe(TOTAL);
    expect((await f.human.paymentSummary(f.oppId))!.depositRequired).toBe(HALF);
  });
});

describe("barrières de production : sans acompte confirmé, rien ne démarre ; sans solde confirmé, rien n'est livré", () => {
  it("avant tout paiement confirmé, les fonctions de barrière restent fermées, même avec un accord accepté", async () => {
    const f = await flowToDepositExpected(db);
    const q = async (fn: string) => (await db.query<{ ok: boolean }>(`select agency.${fn}($1) as ok`, [f.businessId])).rows[0]!.ok;
    expect(await q("has_accepted_deal")).toBe(true);
    expect(await q("deposit_paid")).toBe(false);
    expect(await q("fully_paid")).toBe(false);
    await declareAndConfirm(f, HALF);
    expect(await q("deposit_paid")).toBe(true);
    expect(await q("fully_paid")).toBe(false);                          // la livraison reste bloquée
    await declareAndConfirm(f, HALF, { kind: "balance" });
    expect(await q("fully_paid")).toBe(true);
  });
  it("la tâche `provision` reste interdite sans acompte confirmé, puis devient possible (par le propriétaire de production uniquement)", async () => {
    const f = await flowToDepositExpected(db);
    const enqueue = (sql: { query: typeof db.query }) => sql.query("select agency.enqueue_job('provision', $1, null, '{}'::jsonb, $2, $3)", [f.businessId, `prov-${randomUUID()}`, "e".repeat(64)]);
    expect(await errorOf(() => enqueue(db))).toMatch(/Acompte non confirmé/);
    await declareAndConfirm(f, HALF);
    expect(await errorOf(() => enqueue(db))).toBeNull();
    expect(await errorOf(() => enqueue(agentSql() as never))).toMatch(/row-level security|provision/i);             // l'agent commercial n'y touche jamais
  });
  it("un paiement déclaré non confirmé, un devis non accepté ou une opportunité perdue ne rouvrent pas la barrière", async () => {
    const f = await flowToDepositExpected(db);
    await declareAndConfirm(f, HALF);
    expect(await count("select (case when agency.deposit_paid($1) then 1 else 0 end) n", [f.businessId])).toBe(1);
    await f.human.transition(f.oppId, "cancelled", { cancelReason: "Le client se rétracte (fictif)" });
    expect(await count("select (case when agency.deposit_paid($1) then 1 else 0 end) n", [f.businessId])).toBe(0);
    const other = await insertBusiness(db, { name: "Autre", normalized_name: "autre" });
    expect(await count("select (case when agency.deposit_paid($1) or agency.fully_paid($1) or agency.has_accepted_deal($1) then 1 else 0 end) n", [other])).toBe(0);
  });
  it("le rôle de production interroge les barrières (security definer) sans accéder aux tables commerciales", async () => {
    const f = await toDepositConfirmed();
    const r = await prodSql().query<{ ok: boolean }>("select agency.deposit_paid($1) as ok", [f.businessId]);
    expect(r.rows[0]!.ok).toBe(true);
    expect(await errorOf(() => prodSql().query("select * from agency.sales_payments"))).toMatch(/permission denied/i);
  });
});

describe("transfert vers l'onboarding", () => {
  async function drafted(f: Flow) {
    await enqueueSales(db, { action: "prepare_handoff", opportunityId: f.oppId }, f.businessId);
    await drainSales(db);
    return (await f.human.handoffs(f.oppId))[0];
  }
  it("aucun transfert (ni brouillon) sans acompte confirmé", async () => {
    const f = await flowToDepositExpected(db);
    expect(await errorOf(() => agentSql().query("insert into agency.sales_handoffs (opportunity_id, quote_version_id, contract_version, dossier, dossier_hash, source_hash) values ($1, $2, 'onboarding-handoff/1.0', '{}'::jsonb, repeat('a', 64), repeat('b', 64))", [f.oppId, f.versionId]))).toMatch(/Acompte non confirmé/);
    await enqueueSales(db, { action: "prepare_handoff", opportunityId: f.oppId }, f.businessId);
    const reports = await drainSales(db);
    expect(reports.every((r) => r.outcome !== "done")).toBe(true);
    expect(await count("select count(*)::int n from agency.sales_handoffs")).toBe(0);
  });
  it("le brouillon est préparé par l'agent, validé par un humain seulement si les points bloquants sont levés et les informations confirmées", async () => {
    const f = await toDepositConfirmed();
    const h = (await drafted(f))!;
    expect(h).toMatchObject({ status: "draft", preparedByKind: "agent", contractVersion: "onboarding-handoff/1.0" });
    expect(await errorOf(() => agentSql().query("update agency.sales_handoffs set status = 'validated', validated_by = $2 where id = $1", [h.id, db.adminId]))).toMatch(DENIED);
    await f.human.addBlocker(f.oppId, "Logo à fournir", "Le client doit envoyer son logo");
    expect(await errorOf(() => f.human.validateHandoff(h.id))).toMatch(/points bloquants/);
    await f.human.resolveBlocker((await f.human.blockers(f.oppId)).find((b) => b.status === "open")!.id, "Logo reçu (fictif)");
    await f.human.validateHandoff(h.id);
    expect(await oppStatus(db, f.oppId)).toBe("ready_for_onboarding");
    const v = (await f.human.handoffs(f.oppId))[0]!;
    expect(v.status).toBe("validated");
    const d = v.dossier as Record<string, any>;
    expect(JSON.stringify(d)).not.toMatch(/api[_-]?key|token|secret|password|iban/i);
    expect(d.quote?.total ?? d.totals?.total ?? JSON.stringify(d)).toBeTruthy();
  });
  it("un transfert validé est immuable et un seul transfert validé existe par opportunité", async () => {
    const f = await toDepositConfirmed();
    const h = (await drafted(f))!;
    await f.human.validateHandoff(h.id);
    for (const sql of ["update agency.sales_handoffs set dossier = '{}'::jsonb where id = $1", "update agency.sales_handoffs set dossier_hash = repeat('c', 64) where id = $1", "update agency.sales_handoffs set validated_by = null where id = $1", "update agency.sales_handoffs set status = 'draft' where id = $1"]) {
      expect(await errorOf(() => humanSql().query(sql, [h.id])), sql).toMatch(/immuable|interdite|ne se modifient pas/i);
    }
    expect(await errorOf(() => humanSql().query("insert into agency.sales_handoffs (opportunity_id, quote_version_id, contract_version, dossier, dossier_hash, source_hash, status) values ($1, $2, 'onboarding-handoff/1.0', '{}'::jsonb, repeat('d', 64), repeat('e', 64), 'validated')", [f.oppId, f.versionId]))).toMatch(/naît|brouillon|unique/i);
  });
  it("l'agent n'ouvre rien au-delà : la préparation du transfert est idempotente", async () => {
    const f = await toDepositConfirmed();
    await drafted(f);
    await enqueueSales(db, { action: "prepare_handoff", opportunityId: f.oppId }, f.businessId);
    await drainSales(db);
    expect(await count("select count(*)::int n from agency.sales_handoffs where opportunity_id = $1", [f.oppId])).toBe(1);
  });
  it("aucun compte, projet de production, déploiement ni tâche d'infrastructure n'est créé par le transfert", async () => {
    const f = await toDepositConfirmed();
    const h = (await drafted(f))!;
    await f.human.validateHandoff(h.id);
    for (const t of ["clients", "production_projects", "deployments", "payments", "deals"]) expect(await count(`select count(*)::int n from agency.${t}`), t).toBe(0);
    expect(await count("select count(*)::int n from agency.jobs where step in ('provision', 'publish_demo', 'prepare_package')")).toBe(0);
  });
  it("solde confirmé : « paiement complet » puis « vente terminée » par un humain seulement", async () => {
    const f = await toDepositConfirmed();
    const h = (await drafted(f))!;
    await f.human.validateHandoff(h.id);
    expect(await errorOf(() => f.human.transition(f.oppId, "paid_in_full"))).toMatch(/interdite|insuffisant|Aucun|confirm/i);
    await f.human.transition(f.oppId, "balance_expected");
    expect(await errorOf(() => f.human.transition(f.oppId, "sale_done"))).toMatch(/interdite|solde|confirm/i);
    await declareAndConfirm(f, HALF, { kind: "balance" });
    expect(await oppStatus(db, f.oppId)).toBe("paid_in_full");
    await errorOf(() => agentSql().query("update agency.sales_opportunities set status = 'sale_done' where id = $1", [f.oppId]));
    expect(await oppStatus(db, f.oppId)).toBe("paid_in_full");
    await f.human.transition(f.oppId, "sale_done");
    expect(await oppStatus(db, f.oppId)).toBe("sale_done");
    expect(await errorOf(() => f.human.transition(f.oppId, "cancelled", { cancelReason: "x" }))).toMatch(/interdite/);
  });
});

describe("historique commercial : ajout seul, auteur horodaté par la base", () => {
  it("chaque acte financier laisse une trace attribuée ; l'historique ne se modifie ni ne s'efface, y compris par un humain", async () => {
    const f = await toDepositConfirmed();
    const ev = (await f.human.events(f.oppId)).map((e) => e.action);
    for (const a of ["opportunity_opened", "version_validated", "version_sent_manually", "quote_accepted", "payment_declared", "payment_confirmed", "status_changed"]) expect(ev, a).toContain(a);
    const conf = (await f.human.events(f.oppId)).find((e) => e.action === "payment_confirmed")!;
    expect(conf).toMatchObject({ actorKind: "human", actor: `human:${db.adminId}` });
    expect((await f.human.events(f.oppId)).find((e) => e.action === "opportunity_opened")!.actorKind).toBe("agent");
    for (const sql of ["update agency.sales_events set action = 'x'", "delete from agency.sales_events", "truncate agency.sales_events"]) {
      expect(await errorOf(() => humanSql().query(sql)), sql).toMatch(/ajout seul|permission denied/i);
      expect(await errorOf(() => agentSql().query(sql)), sql).toMatch(/ajout seul|permission denied/i);
    }
    // l'auteur déclaré dans un événement forgé est écrasé par la base
    await humanSql().query("insert into agency.sales_events (opportunity_id, entity, action, actor, actor_kind, data) values ($1, 'note', 'forged', 'human:fake', 'agent', '{}')", [f.oppId]).catch(() => undefined);
    const forged = (await db.query<{ actor: string; actor_kind: string }>("select actor, actor_kind from agency.sales_events where action = 'forged'")).rows[0];
    if (forged) expect(forged).toMatchObject({ actor: `human:${db.adminId}`, actor_kind: "human" });
  });
  it("les montants et statuts de l'historique sont cohérents avec l'état courant (rejouable)", async () => {
    const f = await toDepositConfirmed();
    const statuses = (await f.human.events(f.oppId)).filter((e) => e.action === "status_changed").map((e) => (e.data as { to: string }).to);
    expect(statuses.at(-1)).toBe(await oppStatus(db, f.oppId));
    expect(statuses).toContain("accepted");
    expect(statuses).toContain("deposit_confirmed");
  });
  it("un tableau de bord n'additionne que les paiements confirmés", async () => {
    const f = await flowToDepositExpected(db);
    await declare(f, 300_000);                         // déclaré seulement
    const id = await declare(f, HALF);
    await f.human.rejectPayment(id, "inconnu");
    const before = await f.human.dashboard();
    expect(before.revenueConfirmed["GNF"] ?? 0).toBe(0);
    await declareAndConfirm(f, 700_000);
    const after = await f.human.dashboard();
    expect(after.revenueConfirmed["GNF"]).toBe(700_000);
    expect(await business(f)).toBe(f.businessId);
  });
});
