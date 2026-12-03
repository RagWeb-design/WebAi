import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approvalHistory, approvalQueue } from "@/agents/agency-orchestrator/approvals";
import { ForbiddenError, RefusalError } from "@/agents/agency-orchestrator/admin";
import { errorOf, newTestDb, roleClient, type TestDb } from "./helpers/db";
import { addMember, bootstrapSuper, cmdRead, prospecting } from "./helpers/command";
import { agentFor, drain, enqueueDraft, seedProspect } from "./helpers/outreach";
import { confirmBrief, declare, declareAndConfirm, flowToDepositExpected, prepareProposal, startFlow } from "./helpers/sales";
import { enqueueSales, drainSales } from "./helpers/sales";
import { openProject, prepare, provideInfo } from "./helpers/onboarding";

let db: TestDb;
beforeAll(async () => { db = await newTestDb(); await bootstrapSuper(db); });
afterAll(async () => { await db.close(); });
const queue = (amounts = false) => approvalQueue(prospecting(db), { includeAmounts: amounts });
const ledger = async (type: string, id: string) => (await db.query<{ decision: string; executed: boolean; actor_role: string; decided_by: string }>("select decision, executed, actor_role, decided_by from agency.cmd_approval_decisions where object_type = $1 and object_id = $2 order by created_at, id", [type, id])).rows;

describe("Validations : devis lié à sa version exacte", () => {
  let versionId = "", oppId = "";
  it("un brouillon de devis apparaît dans la file avec son empreinte ; le montant n'est exposé qu'avec le droit financier", async () => {
    const f = await startFlow(db);
    await confirmBrief(f);
    await enqueueSales(db, { action: "qualify", opportunityId: f.oppId }, f.businessId); await drainSales(db);
    versionId = (await prepareProposal(f)).versionId; oppId = f.oppId;
    const it = (await queue()).find((x) => x.objectId === versionId)!;
    expect(it).toMatchObject({ type: "quote_version", actionable: true, agentId: "sales-manager", decision: null, staleDecision: false });
    expect(it.version).toMatch(/^[0-9a-f]{16,}/);
    expect(it.amount).toBeUndefined();
    expect((await queue(true)).find((x) => x.objectId === versionId)!.amount?.value).toBeGreaterThan(0);
  });
  it("seul le rôle concerné décide ; un observateur ou un chef de projet n'ont pas le droit commercial", async () => {
    const it = (await queue()).find((x) => x.objectId === versionId)!;
    for (const role of ["observer", "project_manager", "tech_manager"] as const) {
      const m = await addMember(db, role);
      await expect(m.decide({ type: "quote_version", objectId: versionId, version: it.version!, decision: "approved" })).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect((await db.query<{ status: string }>("select status from agency.sales_quote_versions where id = $1", [versionId])).rows[0]!.status).toBe("draft");
  });
  it("une décision sur une version périmée est refusée, motif consigné ; la bonne version est validée dans le module d'origine", async () => {
    const sm = await addMember(db, "sales_manager");
    await expect(sm.decide({ type: "quote_version", objectId: versionId, version: "0".repeat(64), decision: "approved" })).rejects.toThrow(/périmée/);
    expect((await db.query<{ status: string }>("select status from agency.sales_quote_versions where id = $1", [versionId])).rows[0]!.status).toBe("draft");
    expect((await db.query("select 1 from agency.cmd_events where kind = 'approval.refused' and entity_id = $1", [versionId])).rows.length).toBe(1);
    const it = (await queue()).find((x) => x.objectId === versionId)!;
    const res = await sm.decide({ type: "quote_version", objectId: versionId, version: it.version!, decision: "approved", reason: "Prix conformes au catalogue" });
    expect(res.executed).toBe(true);
    expect((await db.query<{ status: string }>("select status from agency.sales_quote_versions where id = $1", [versionId])).rows[0]!.status).toBe("validated");
    const l = await ledger("quote_version", versionId);
    expect(l).toHaveLength(1); expect(l[0]).toMatchObject({ decision: "approved", executed: true, actor_role: "sales_manager", decided_by: sm.userId });
    expect((await queue()).some((x) => x.objectId === versionId)).toBe(false);   // sorti de la file : traité
    const h = (await approvalHistory(prospecting(db), 20, versionId))[0]!;
    expect(h).toMatchObject({ decision: "approved", stillValid: true, role: "sales_manager" });
  });
  it("une version plus récente invalide l'approbation précédente (l'historique le montre, rien n'est effacé)", async () => {
    const sales = (await import("./helpers/sales")).salesHuman(db);
    const v2 = await sales.reviseVersion(versionId);
    expect((await approvalHistory(prospecting(db), 20, versionId))[0]!.stillValid).toBe(true);   // une révision en brouillon n'invalide rien tant qu'elle n'est pas validée
    await sales.validateVersion(v2);                                                              // la nouvelle version remplace l'ancienne
    const h = (await approvalHistory(prospecting(db), 20, versionId))[0]!;
    expect(h.stillValid).toBe(false);
    expect(h.invalidReason).toBeTruthy();
    expect(await ledger("quote_version", versionId)).toHaveLength(1);
  });
  it("suspension : valable pour la version suspendue seulement ; modifiée, la version redevient à décider ; la levée est exigée avant d'approuver la même version", async () => {
    const sm = await addMember(db, "sales_manager", "Seconde commerciale");
    const latest = (await db.query<{ id: string }>("select v.id from agency.sales_quote_versions v join agency.sales_quotes q on q.id = v.quote_id where q.opportunity_id = $1 and v.status = 'validated' order by v.version desc limit 1", [oppId])).rows[0]!.id;
    const draft = await (await import("./helpers/sales")).salesHuman(db).reviseVersion(latest);
    const cur = (await queue()).find((x) => x.objectId === draft)!;
    await sm.decide({ type: "quote_version", objectId: cur.objectId, version: cur.version!, decision: "suspended", reason: "En attente d'un accord interne" });
    let it = (await queue()).find((x) => x.objectId === cur.objectId)!;
    expect(it.decision?.decision).toBe("suspended");
    await expect(sm.decide({ type: "quote_version", objectId: cur.objectId, version: cur.version!, decision: "approved" })).rejects.toThrow(/suspendu|suspension/i);
    // modification du contenu : nouvelle version de l'objet → la suspension ne s'y applique plus
    await db.query("update agency.sales_quote_versions set project_description = project_description || ' (modifié)' where id = $1", [cur.objectId]);
    it = (await queue()).find((x) => x.objectId === cur.objectId)!;
    expect(it.version).not.toBe(cur.version);
    expect(it.decision).toBeNull(); expect(it.staleDecision).toBe(true);
    await expect(sm.decide({ type: "quote_version", objectId: cur.objectId, version: cur.version!, decision: "approved" })).rejects.toThrow(/périmée/);
  });
  it("le registre des décisions est en ajout seul et n'accepte jamais un paiement", async () => {
    const some = (await db.query<{ id: string }>("select id from agency.cmd_approval_decisions limit 1")).rows[0]!;
    expect(await errorOf(() => db.query("update agency.cmd_approval_decisions set decision = 'rejected' where id = $1", [some.id]))).toMatch(/ajout seul/);
    expect(await errorOf(() => db.query("delete from agency.cmd_approval_decisions where id = $1", [some.id]))).toMatch(/ajout seul/);
    expect(await errorOf(() => roleClient(db, "app_admin", { adminUserId: db.adminId }).query("insert into agency.cmd_approval_decisions (object_type, object_id, object_version, decision, decided_by, actor_role) values ('payment', $1, 'abcdef', 'approved', $2, 'x')", [randomUUID(), db.adminId]))).toMatch(/approvals\.decide|check|object_type/i);
    void oppId;
  });
});

describe("Validations : paiement, transfert, cahier des charges", () => {
  it("un paiement déclaré est listé en lecture seule (à confirmer DANS Ventes) ; ni le centre ni un agent ne le confirment", async () => {
    const f = await flowToDepositExpected(db);
    await declare(f, 100_000);
    const it = (await queue(true)).find((x) => x.type === "payment")!;
    expect(it).toMatchObject({ actionable: false, link: "/sales", version: null });
    expect(it.amount?.value).toBe(100_000);
    expect((await queue(false)).find((x) => x.type === "payment")!.amount).toBeUndefined();
    expect(await errorOf(() => prospecting(db).query("update agency.sales_payments set status = 'confirmed', confirmed_amount = amount where id = $1", [f.paymentId]))).toBeTruthy();
    const c = await cmdRead(db).counts();
    expect(c.paymentsConfirmed).toBe(0);
    expect(await cmdRead(db).finance()).toEqual({ revenue: [], deposits: [], remaining: expect.any(Array) });
  });
  it("chaîne complète : transfert approuvé par le commercial, cahier des charges approuvé par le chef de projet ; chacun avec son droit", async () => {
    const f = await flowToDepositExpected(db);
    const v = await f.human.version(f.versionId!);
    await declareAndConfirm(f, Math.ceil((v!.total * v!.depositBps) / 10000));
    await enqueueSales(db, { action: "prepare_handoff", opportunityId: f.oppId }, f.businessId); await drainSales(db);
    const hand = (await queue()).find((x) => x.type === "handoff" && x.businessId === f.businessId)!;
    const pm = await addMember(db, "project_manager"), sm = await addMember(db, "sales_manager");
    await expect(pm.decide({ type: "handoff", objectId: hand.objectId, version: hand.version!, decision: "approved" })).rejects.toBeInstanceOf(ForbiddenError);
    await sm.decide({ type: "handoff", objectId: hand.objectId, version: hand.version!, decision: "approved" });
    expect((await db.query<{ status: string }>("select status from agency.sales_handoffs where id = $1", [hand.objectId])).rows[0]!.status).toBe("validated");
    // le transfert validé ouvre le projet (agent Onboarding) et son cahier des charges brouillon
    const pid = await openProject(db, { handoffId: hand.objectId, businessId: f.businessId });
    await provideInfo(db, pid, { verify: true });
    await prepare(db, pid, f.businessId);
    const spec = (await queue()).find((x) => x.type === "spec_version" && x.businessId === f.businessId)!;
    expect(spec).toBeTruthy();
    await expect(sm.decide({ type: "spec_version", objectId: spec.objectId, version: spec.version!, decision: "approved" })).rejects.toBeInstanceOf(ForbiddenError);
    const r = await pm.decide({ type: "spec_version", objectId: spec.objectId, version: spec.version!, decision: "approved" });
    expect(r.executed).toBe(true);
    expect((await db.query<{ status: string }>("select status from agency.onb_spec_versions where id = $1", [spec.objectId])).rows[0]!.status).toBe("validated");
    // le paiement confirmé est désormais compté, et seulement lui
    const fin = await cmdRead(db).finance();
    expect(fin.revenue.length).toBe(1);
    expect(fin.revenue[0]!.amount).toBeGreaterThan(0);
  });
});

describe("Validations : messages Outreach", () => {
  it("un message préparé par l'agent attend une validation humaine ; l'approuver ne l'envoie pas ; une correction demandée le rejette avec motif", async () => {
    const b = await seedProspect(db, { name: "Resto Validation", status: "demo_created" });
    await enqueueDraft(db, b); await drain(db, agentFor(db));
    const items = (await queue()).filter((x) => x.type === "outreach_message" && x.businessId === b);
    expect(items.length).toBeGreaterThan(0);
    const a = items[0]!;
    const sm = await addMember(db, "sales_manager", "Commercial Outreach");
    await expect(sm.decide({ type: "outreach_message", objectId: a.objectId, version: a.version!, decision: "rejected" })).rejects.toThrow(/motif/i); // motif exigé par la base
    const done = await sm.decide({ type: "outreach_message", objectId: a.objectId, version: a.version!, decision: "approved", reason: "Message clair et conforme" });
    expect(done.executed).toBe(true);
    const status = async (id: string) => (await db.query<{ status: string }>("select status from agency.outreach_messages where id = $1", [id])).rows[0]!.status;
    expect(await status(a.objectId)).toBe("validated");   // validé dans le module d'origine…
    const sent = await db.query("select 1 from agency.outreach_communications where business_id = $1 and direction = 'outbound'", [b]);
    expect(sent.rows).toHaveLength(0);   // …mais rien n'est envoyé : jamais d'ici
    expect((await db.query("select 1 from agency.cmd_approval_decisions where object_id = $1 and decision = 'approved'", [a.objectId])).rows).toHaveLength(1);
    // la file est DÉRIVÉE du module : après la décision, le message traité et ses versions remplacées en disparaissent
    const rest = (await queue()).filter((x) => x.type === "outreach_message" && x.businessId === b);
    expect(rest.map((x) => x.objectId)).not.toContain(a.objectId);
    for (const x of rest) expect(await status(x.objectId)).toBe("pending_validation");
    expect(rest.length).toBeGreaterThan(0);
    const c = rest[0]!;
    const r = await sm.decide({ type: "outreach_message", objectId: c.objectId, version: c.version!, decision: "correction_requested", reason: "Ton trop familier" });
    expect(r.executed).toBe(true);
    expect(await status(c.objectId)).toBe("rejected");
  });
});
