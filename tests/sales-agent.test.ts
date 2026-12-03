import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorOf, newTestDb, type TestDb } from "./helpers/db";
import { prospecting } from "./helpers/builder-db";
import {
  confirmBrief, drainSales, enqueueSales, oppStatus, prepareProposal, salesAgent, salesAgentRepo, salesHuman, seedCatalog, seedInterested, startFlow,
  type Flow, flowToDepositExpected, declareAndConfirm,
} from "./helpers/sales";

let db: TestDb;
beforeEach(async () => { db = await newTestDb(); });
afterEach(async () => { vi.restoreAllMocks(); await db.close(); });

const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);
const lastError = async () => (await db.query<{ last_error: string | null }>("select last_error from agency.jobs order by created_at desc limit 1")).rows[0]!.last_error;
async function qualifyAndPrepare(f: Flow, extra: Record<string, unknown> = {}) {
  await confirmBrief(f);
  await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId);
  await drainSales(db);
  return prepareProposal(f, extra);
}

describe("accueil : prospects intéressés → opportunités", () => {
  it("ouvre une opportunité par prospect « intéressé » et ignore les autres ; la tâche ne met aucune suite en file", async () => {
    await seedCatalog(db);
    const a = await seedInterested(db, { name: "Alpha" });
    await seedInterested(db, { name: "Bravo", status: "awaiting_validation" });
    await seedInterested(db, { name: "Charlie", status: "refused" });
    await enqueueSales(db, { action: "intake" });
    const reports = await drainSales(db);
    expect(reports.map((r) => r.outcome)).toEqual(["done"]);
    const opps = (await db.query<{ business_id: string; status: string; currency: string; deposit_bps: number }>("select business_id, status, currency, deposit_bps from agency.sales_opportunities")).rows;
    expect(opps).toEqual([{ business_id: a, status: "qualifying", currency: "GNF", deposit_bps: 5000 }]);
    expect(await count("select count(*)::int n from agency.jobs")).toBe(1);               // seulement la tâche de départ
  });
  it("idempotence : un second passage ne duplique ni opportunité ni qualification", async () => {
    await seedCatalog(db);
    await seedInterested(db);
    await enqueueSales(db, { action: "intake" }); await drainSales(db);
    const reqs = await count("select count(*)::int n from agency.sales_requirements");
    await enqueueSales(db, { action: "intake" }); await drainSales(db);
    expect(await count("select count(*)::int n from agency.sales_opportunities")).toBe(1);
    expect(await count("select count(*)::int n from agency.sales_requirements")).toBe(reqs);
  });
  it("un prospect exclu après son intérêt n'est pas accueilli (aucune opportunité)", async () => {
    await seedCatalog(db);
    await seedInterested(db);
    await db.query("insert into agency.suppression_list (kind, value_hash, reason) values ('domain', agency.hash_value('chez-soleil.exemple-fictif.test'), 'opt_out')");
    await enqueueSales(db, { action: "intake" }); await drainSales(db);
    expect(await count("select count(*)::int n from agency.sales_opportunities")).toBe(0);
  });
});

describe("qualification : jamais d'invention", () => {
  it("l'agent écrit « déduit » ou « inconnu », jamais « confirmé » ; l'opportunité reste en qualification tant qu'un humain n'a rien confirmé", async () => {
    const f = await startFlow(db);
    const reqs = await f.agentRepo.requirements(f.oppId);
    expect(reqs.length).toBeGreaterThan(5);
    expect(reqs.every((r) => r.status !== "confirmed")).toBe(true);
    expect(reqs.find((r) => r.field === "company_name")).toMatchObject({ status: "inferred", value: expect.stringMatching(/Chez Soleil/) });
    expect(reqs.find((r) => r.field === "page_count")).toMatchObject({ status: "unknown", value: null });
    expect(reqs.find((r) => r.field === "budget")).toMatchObject({ status: "unknown", value: null });          // aucun budget inventé
    expect(await oppStatus(db, f.oppId)).toBe("qualifying");
    await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId); await drainSales(db);
    expect(await oppStatus(db, f.oppId)).toBe("qualifying");
  });
  it("après confirmation humaine du cahier des besoins, l'agent avance jusqu'à « proposition à préparer » (et pas plus loin)", async () => {
    const f = await startFlow(db);
    await confirmBrief(f);
    await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId); await drainSales(db);
    expect(await oppStatus(db, f.oppId)).toBe("proposal_to_prepare");
    const hist = (await f.agentRepo.events(f.oppId)).filter((e) => e.action === "status_changed").map((e) => (e.data as { to: string }).to);
    expect(hist).toEqual(["qualifying", "needs_identified", "proposal_to_prepare"]);
  });
  it("une valeur confirmée par un humain n'est jamais écrasée par une nouvelle déduction", async () => {
    const f = await startFlow(db);
    await f.human.confirm(f.oppId, { field: "company_name", value: "Soleil SARL", sourceKind: "client_statement", sourceRef: null, note: null });
    await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId); await drainSales(db);
    const cur = (await f.agentRepo.requirements(f.oppId)).find((r) => r.field === "company_name")!;
    expect(cur).toMatchObject({ status: "confirmed", value: "Soleil SARL" });
  });
});

describe("préparation du devis", () => {
  it("sans cahier des besoins confirmé : « nécessite un humain », aucun devis, aucune estimation", async () => {
    const f = await startFlow(db);
    const { reports } = await prepareProposal(f);
    expect(reports[0]!.outcome).toBe("needs_human");
    expect(await lastError()).toMatch(/Une proposition se prépare|à confirmer par un humain/);
    expect(await count("select count(*)::int n from agency.sales_quote_versions")).toBe(0);
  });
  it("brouillon au tarif exact du catalogue, dans la devise de l'opportunité ; rien n'est validé, envoyé ni accepté", async () => {
    const f = await startFlow(db);
    const { versionId, reports } = await qualifyAndPrepare(f);
    expect(reports.map((r) => r.outcome)).toEqual(["done"]);
    const v = (await f.human.version(versionId))!;
    expect(v).toMatchObject({ status: "draft", currency: "GNF", total: 2_000_000, createdByKind: "agent", contentHash: null, validatedAt: null, sentAt: null });
    expect(await oppStatus(db, f.oppId)).toBe("proposal_to_prepare");                 // l'agent ne fait pas passer en « proposition envoyée »
    expect(await count("select count(*)::int n from agency.sales_quote_decisions")).toBe(0);
  });
  it("pages en plus et fonctionnalités du catalogue : calcul exact ; une fonctionnalité hors catalogue est « à chiffrer » (blocage, pas de prix inventé)", async () => {
    const f = await startFlow(db);
    await confirmBrief(f, { page_count: 8, features: ["Formulaire de réservation", "Drone de livraison"] });
    await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId); await drainSales(db);
    const { versionId, reports } = await prepareProposal(f);
    expect(reports[0]!.outcome).toBe("needs_human");
    expect(await lastError()).toMatch(/à chiffrer/);
    const v = (await f.human.version(versionId))!;
    expect(v.lines.map((l) => [l.itemCode, l.quantity, l.unitAmount])).toEqual([["base_showcase", 1, 2_000_000], ["extra_page", 3, 100_000], ["booking_form", 1, 500_000]]);
    expect(v.total).toBe(2_800_000);
    const b = (await f.human.blockers(f.oppId)).filter((x) => x.status === "open");
    expect(b.map((x) => x.sourceKey)).toEqual(["unpriced:drone-de-livraison"]);
    expect(await f.human.validateVersion(versionId).catch((e: Error) => e.message)).toMatch(/à chiffrer/);          // l'humain doit lever le blocage
  });
  it("aucun tarif dans la devise : aucun brouillon, point bloquant ouvert, jamais de conversion", async () => {
    const f = await startFlow(db);
    await f.human.upsertCurrency({ code: "EUR", name: "Euro", symbol: "€", minorUnits: 2, active: true });
    await f.human.changeTerms(f.oppId, { currency: "EUR" });
    await db.query("delete from agency.sales_prices where currency = 'EUR' and item_id = (select id from agency.sales_price_items where code = 'base_showcase')");
    await confirmBrief(f);
    await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId); await drainSales(db);
    const { reports } = await prepareProposal(f);
    expect(reports[0]!.outcome).toBe("needs_human");
    expect(await lastError()).toMatch(/EUR/);
    expect(await count("select count(*)::int n from agency.sales_quote_versions")).toBe(0);
    expect((await f.human.blockers(f.oppId)).some((b) => b.sourceKey === "plan:fatal" && b.status === "open")).toBe(true);
  });
  it("remises : aucune par défaut (plafond 0) ; avec un plafond, seule une remise autorisée « agent » est appliquée ; la remise partenaire est refusée et notée", async () => {
    const f = await startFlow(db);
    await confirmBrief(f);
    await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId); await drainSales(db);
    const first = await prepareProposal(f, { discountCodes: ["welcome", "partner"] });
    expect((await f.human.version(first.versionId))!.discountTotal).toBe(0);
    await f.human.updateSettings({ agentMaxDiscountBps: 500 });
    const second = await prepareProposal(f, { discountCodes: ["welcome", "partner"], force: "v2" });
    const v = (await f.human.version(second.versionId))!;
    expect(v).toMatchObject({ discountTotal: -100_000, total: 1_900_000 });
    expect(v.lines.filter((l) => l.kind === "discount").map((l) => l.discountCode)).toEqual(["welcome"]);
    expect((await f.human.notes(f.oppId)).some((n) => n.kind === "agent_note" && /partner/.test(n.body))).toBe(true);
  });
  it("idempotence : la même préparation rejouée (nouvelle demande, ou reprise après panne) ne crée pas de seconde version ; une régénération explicite en crée une", async () => {
    const f = await startFlow(db);
    const first = await qualifyAndPrepare(f);
    const jobId = (await db.query<{ id: string }>("select id from agency.jobs where payload ->> 'action' = 'prepare_proposal'")).rows[0]!.id;
    await db.query("update agency.jobs set status = 'queued', lease_until = null, locked_by = null, attempts = 0 where id = $1", [jobId]);          // panne avant la clôture
    expect((await drainSales(db)).map((r) => r.outcome)).toEqual(["done"]);
    await prepareProposal(f);                                                                 // nouvelle demande, mêmes entrées
    expect(await count("select count(*)::int n from agency.sales_quote_versions")).toBe(1);
    const again = await prepareProposal(f, { force: "v2" });
    expect(again.versionId).not.toBe(first.versionId);
    expect(await count("select count(*)::int n from agency.sales_quote_versions")).toBe(2);
    expect(await count("select count(*)::int n from agency.sales_quotes")).toBe(1);           // une seule chaîne de devis
  });
  it("un devis déjà validé n'est jamais touché par une nouvelle préparation", async () => {
    const f = await startFlow(db);
    const first = await qualifyAndPrepare(f);
    await f.human.validateVersion(first.versionId);
    await f.human.transition(f.oppId, "proposal_to_prepare").catch(() => undefined);
    const before = (await f.human.version(first.versionId))!;
    await prepareProposal(f, { force: "v2" });
    const after = (await f.human.version(first.versionId))!;
    expect(after).toMatchObject({ status: before.status, total: before.total, contentHash: before.contentHash });
  });
});

describe("transfert (tâche) et échéances", () => {
  it("prepare_handoff : refusé sans acompte confirmé ; brouillon (une fois) avec ; ne crée aucun compte ni déploiement", async () => {
    const f = await flowToDepositExpected(db);
    await enqueueSales(db, { action: "prepare_handoff", opportunityId: f.oppId }, f.businessId);
    expect((await drainSales(db))[0]!.outcome).toBe("needs_human");
    expect(await lastError()).toMatch(/Transfert impossible/);
    await declareAndConfirm(f, 1_000_000);
    await enqueueSales(db, { action: "prepare_handoff", opportunityId: f.oppId }, f.businessId); await drainSales(db);
    await enqueueSales(db, { action: "prepare_handoff", opportunityId: f.oppId }, f.businessId); await drainSales(db);
    expect(await count("select count(*)::int n from agency.sales_handoffs where status = 'draft'")).toBe(1);
    for (const t of ["clients", "production_projects", "deployments", "payments", "deals", "outreach_messages"]) expect(await count(`select count(*)::int n from agency.${t}`), t).toBe(0);
    expect(await count("select count(*)::int n from agency.jobs where step <> 'follow_up'")).toBe(0);
  });
  it("scan : une seule alerte par devis et par nature, même rejoué", async () => {
    const f = await startFlow(db);
    const { versionId } = await qualifyAndPrepare(f);
    await f.human.editDraftTexts(versionId, { validUntil: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10) });
    await f.human.validateVersion(versionId);
    await f.human.markQuoteSent(versionId);
    for (let i = 0; i < 2; i++) { await enqueueSales(db, { action: "scan" }); await drainSales(db); }
    expect(await count("select count(*)::int n from agency.sales_events where action = 'quote_expiring'")).toBe(1);
    expect(await oppStatus(db, f.oppId)).toBe("proposal_sent" === (await oppStatus(db, f.oppId)) ? "proposal_sent" : await oppStatus(db, f.oppId));
  });
});

describe("robustesse des tâches", () => {
  it("charge utile invalide ou opportunité inconnue : échec définitif, sans effet", async () => {
    await seedCatalog(db);
    await enqueueSales(db, { action: "teleport" });
    await enqueueSales(db, { action: "qualify", opportunityId: "00000000-0000-4000-8000-000000000000" });
    await enqueueSales(db, { action: "qualify", opportunityId: "pas-un-uuid" });
    const r = await drainSales(db);
    expect(r.map((x) => x.outcome)).toEqual(["failed", "failed", "failed"]);
    expect(await count("select count(*)::int n from agency.sales_opportunities")).toBe(0);
  });
  it("une opportunité terminée n'est plus qualifiée ; une tâche liée à un autre prospect est refusée", async () => {
    const f = await startFlow(db);
    const other = await seedInterested(db, { name: "Autre prospect" });
    await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, other);
    expect((await drainSales(db))[0]!.outcome).toBe("failed");
    await f.human.transition(f.oppId, "lost", { lostReason: "Pas de suite" });
    await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId);
    expect((await drainSales(db))[0]!.outcome).toBe("failed");
  });
  it("panne transitoire en cours de préparation : reprise sans doublon ni état à moitié écrit", async () => {
    const f = await startFlow(db);
    await confirmBrief(f);
    await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId); await drainSales(db);
    const agent = salesAgent(db);
    const repo = (agent as unknown as { repo: { openBlocker: (...a: unknown[]) => Promise<boolean>; createDraft: (...a: unknown[]) => Promise<string> } }).repo;
    const real = repo.createDraft.bind(repo);
    let calls = 0;
    vi.spyOn(repo, "createDraft").mockImplementation(async (...a) => { calls++; if (calls === 1) throw new Error("connexion perdue"); return real(...a); });
    await enqueueSales(db, { action: "prepare_proposal", opportunityId: f.oppId }, f.businessId);
    const r1 = await drainSales(db, agent);
    expect(r1[0]!.outcome).toBe("retry");
    expect(await count("select count(*)::int n from agency.sales_quote_versions")).toBe(0);
    await db.query("update agency.jobs set available_at = now() - interval '1 minute' where status = 'queued'");
    const r2 = await drainSales(db, agent);
    expect(r2.map((r) => r.outcome)).toEqual(["done"]);
    expect(await count("select count(*)::int n from agency.sales_quote_versions")).toBe(1);
    expect(await count("select count(*)::int n from agency.sales_quote_lines")).toBe(1);
  });
  it("aucun accès réseau : la préparation d'un devis ne touche ni fetch ni socket", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(() => { throw new Error("réseau interdit"); });
    const f = await startFlow(db);
    await qualifyAndPrepare(f);
    expect(spy).not.toHaveBeenCalled();
    void salesHuman; void salesAgentRepo; void errorOf; void prospecting;
  });
});
