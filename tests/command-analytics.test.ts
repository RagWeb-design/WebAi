import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analytics, reportRows, toCsv, type AnalyticsReport, type Metric } from "@/agents/agency-orchestrator/analytics";
import { errorOf, newTestDb, type TestDb } from "./helpers/db";
import { biz, bootstrapSuper, cmdRead, enqueueRaw, prospecting, runJob, startJob } from "./helpers/command";
import { seedProspect } from "./helpers/outreach";
import { declare, declareAndConfirm, flowToDepositExpected } from "./helpers/sales";

let db: TestDb;
beforeAll(async () => { db = await newTestDb(); await bootstrapSuper(db); });
afterAll(async () => { await db.close(); });
const m = (list: Metric[], key: string) => list.find((x) => x.key === key)!.value;

describe("Tableau de bord : indicateurs exacts, calculés sur les données réelles", () => {
  it("base vide : tous les compteurs à zéro, aucune statistique inventée", async () => {
    const c = await cmdRead(db).counts();
    expect(Object.values(c).every((v) => v === 0)).toBe(true);
    expect(await cmdRead(db).finance()).toEqual({ revenue: [], deposits: [], remaining: [] });
    const views = await cmdRead(db).agentViews();
    expect(views).toHaveLength(8);
    for (const v of views) { expect(v.stats.total).toEqual({ done: 0, failed: 0, attempts: 0 }); expect(v.successRate).toBeNull(); expect(v.stats.avgDurationMs).toBeNull(); expect(v.health).toBe("unknown"); expect(v.operational).toBe("available"); }
  });
  it("les compteurs reflètent exactement ce qui existe ; les audits multiples d'un prospect ne gonflent pas « prospects analysés »", async () => {
    const a = await seedProspect(db, { name: "Prospect A" });
    await seedProspect(db, { name: "Prospect B", withAudit: false });
    await db.query(`insert into agency.audits (business_id, url, tech, problems, obsolescence_score, rubric_version, classification, commercial_priority, overall_score, category_scores, confidence)
      values ($1, 'https://a.exemple-fictif.test/', '{}'::jsonb, '[]'::jsonb, 40, 'test', 'GOOD', 'low', 70, '{}'::jsonb, 'high')`, [a]);
    const c = await cmdRead(db).counts();
    expect(c).toMatchObject({ prospects: 2, analysed: 1, audits: 2, researchDone: 0, demosCreated: 0, messages: 0, opportunities: 0, projectsOpen: 0, incidentsOpen: 0 });
  });
  it("un paiement déclaré n'est PAS du chiffre d'affaires ; seul le paiement confirmé par un humain l'est, par devise", async () => {
    const f = await flowToDepositExpected(db);
    await declare(f, 50_000);                                   // déclaré, jamais confirmé
    let fin = await cmdRead(db).finance();
    expect(fin.revenue).toEqual([]); expect(fin.deposits).toEqual([]);
    const v = (await f.human.version(f.versionId!))!;
    const need = Math.ceil((v.total * v.depositBps) / 10000);
    await declareAndConfirm(f, need);
    fin = await cmdRead(db).finance();
    expect(fin.revenue).toEqual([{ currency: "GNF", amount: need }]);
    expect(fin.deposits).toEqual([{ currency: "GNF", amount: need }]);
    expect(fin.remaining).toEqual([{ currency: "GNF", amount: v.total - need }]);
    const c = await cmdRead(db).counts();
    expect(c).toMatchObject({ paymentsConfirmed: 1, depositsConfirmed: 1, quotes: 1, quotesAccepted: 1, won: 1 });
  });
  it("le système (agents, orchestrateur) ne peut écrire aucun paiement ni en confirmer un", async () => {
    expect(await errorOf(() => prospecting(db).query("update agency.sales_payments set status = 'confirmed', confirmed_amount = amount, confirmed_by = $1", [db.adminId]))).toBeTruthy();
    expect(await errorOf(() => prospecting(db).query("insert into agency.sales_payments (opportunity_id, quote_version_id, kind, method_code, reference, amount, currency, expected_amount, declared_by, status) select opportunity_id, quote_version_id, kind, method_code, 'REF-XXX', 1, currency, 1, declared_by, 'confirmed' from agency.sales_payments limit 1"))).toBeTruthy();
  });
});

describe("Registre des agents : états réels, deux axes indépendants", () => {
  it("opérationnel et santé se calculent séparément à partir des tâches et des tentatives", async () => {
    const view = async () => (await cmdRead(db).agentViews()).find((v) => v.def.id === "business-research")!;
    const b = await biz(db, "Santé SARL");
    const j = (await enqueueRaw(db, "research", b))!;
    expect((await view()).operational).toBe("waiting");
    await startJob(db, j);
    expect((await view()).operational).toBe("working");
    await prospecting(db).query("select agency.fail_job($1::uuid, 'transient', 'Erreur 1', make_interval(secs => 0))", [j]);
    await runJob(db, j, "transient", "Erreur 2");
    await runJob(db, j, "permanent", "Erreur 3");
    let v = await view();
    expect(v.health).toBe("failing");               // trois échecs récents…
    expect(v.operational).toBe("available");        // …et pourtant l'agent n'a plus rien à faire : deux états différents
    expect(v.stats.lastError?.message).toBe("Erreur 3");
    expect(v.successRate).toBe(0);
    const j2 = (await enqueueRaw(db, "research", await biz(db, "Autre SARL")))!;
    await startJob(db, j2);
    v = await view();
    expect([v.operational, v.health]).toEqual(["working", "failing"]);
    await prospecting(db).query("select agency.complete_job($1::uuid)", [j2]);
    v = await view();
    expect(v.stats.total.done).toBe(1); expect(v.stats.total.failed).toBe(1); expect(v.successRate).toBe(0.5);
    expect(v.stats.avgDurationMs).not.toBeNull();
    expect(v.stats.avgDurationMs!).toBeGreaterThanOrEqual(0);
  });
  it("un agent sans lien avec les tâches n'est pas touché par celles d'un autre", async () => {
    const v = (await cmdRead(db).agentViews()).find((x) => x.def.id === "prospector")!;
    expect(v.stats.total.attempts).toBe(0);
  });
});

describe("Analyses : pas de double comptage, périodes, CSV", () => {
  let report: AnalyticsReport;
  it("comptages distincts : un prospect audité deux fois compte une fois, mais les audits restent comptés", async () => {
    report = await analytics(prospecting(db), { from: null, to: null }, { includeFinance: false });
    expect(m(report.production, "audited")).toBe(1);
    expect(m(report.production, "audit_rows")).toBe(2);
    expect(m(report.prospecting, "discovered")).toBe(report.sectors.reduce((s, x) => s + x.count, 0));   // la répartition par secteur se recoupe avec le total
    expect(m(report.prospecting, "with_site") + m(report.prospecting, "without_site")).toBe(m(report.prospecting, "discovered"));
  });
  it("les finances n'apparaissent qu'avec le droit, par devise, uniquement les paiements confirmés", async () => {
    expect(report.finance).toBeNull();
    const withFin = await analytics(prospecting(db), { from: null, to: null }, { includeFinance: true });
    expect(withFin.finance!.confirmedPayments).toBe(1);
    expect(withFin.finance!.revenue).toHaveLength(1);
    expect(reportRows(report).some((r) => r[0] === "Finances")).toBe(false);
    expect(reportRows(withFin).some((r) => r[0] === "Finances")).toBe(true);
  });
  it("conversion : opportunités acceptées sur opportunités de la période (cohorte), jamais au-delà de 100 %", async () => {
    const full = await analytics(prospecting(db), { from: null, to: null }, { includeFinance: false });
    const truth = (await db.query<{ total: number; accepted: number }>("select count(*)::int total, count(*) filter (where accepted_quote_version_id is not null and status not in ('lost', 'cancelled'))::int accepted from agency.sales_opportunities")).rows[0]!;
    expect(m(full.commercial, "opportunities")).toBe(truth.total);
    expect(truth.total).toBeGreaterThan(0);
    const pct = m(full.commercial, "conversion");
    expect(pct).toBeGreaterThanOrEqual(0); expect(pct).toBeLessThanOrEqual(100);
    expect(pct).toBe(Math.round((truth.accepted / truth.total) * 1000) / 10);   // calculé indépendamment, en SQL
  });
  it("filtre de période : une fenêtre dans le futur ou le passé lointain ne compte rien (flux), mais l'état courant reste", async () => {
    const future = await analytics(prospecting(db), { from: "2099-01-01", to: "2099-12-31" }, { includeFinance: true });
    expect(m(future.prospecting, "discovered")).toBe(0); expect(m(future.production, "audit_rows")).toBe(0);
    expect(future.finance!.confirmedPayments).toBe(0); expect(future.finance!.revenue).toEqual([]);
    const past = await analytics(prospecting(db), { from: "2000-01-01", to: "2000-12-31" }, { includeFinance: false });
    expect(m(past.prospecting, "discovered")).toBe(0);
    const today = new Date().toISOString().slice(0, 10);
    const now = await analytics(prospecting(db), { from: today, to: today }, { includeFinance: false });
    expect(m(now.prospecting, "discovered")).toBe(m(report.prospecting, "discovered"));    // bornes inclusives
  });
  it("l'export CSV reflète exactement le rapport, avec BOM et sans formule exécutable", async () => {
    await seedProspect(db, { name: "=CMD|' /C calc'!A0" });
    const r = await analytics(prospecting(db), { from: null, to: null }, { includeFinance: false });
    const csv = toCsv(reportRows(r));
    expect(csv.startsWith("﻿Section,Indicateur,Valeur,Unité,Devise\r\n")).toBe(true);
    expect(csv.split("\r\n").filter(Boolean)).toHaveLength(reportRows(r).length);
    expect(csv).not.toMatch(/(^|,)=CMD/);
  });
});
