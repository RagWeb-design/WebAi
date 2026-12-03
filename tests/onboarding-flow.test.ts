import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProcesVerbal } from "@/agents/client-onboarding/delivery";
import { errorOf, newTestDb, type TestDb } from "./helpers/db";
import { declareAndConfirm, declare } from "./helpers/sales";
import { approve, completeTasks, driveToLaunched, drainOnb, enqueueOnb, onbAgentRepo, onbHuman, openProject, prepare, provideInfo, readyDelivery, validatedSale } from "./helpers/onboarding";

let db: TestDb;
beforeAll(async () => { db = await newTestDb(); });
afterAll(async () => { await db.close(); });

describe("cycle de vie complet : de l'accord commercial à la livraison", () => {
  it("avance étape par étape ; chaque barrière tient ; la livraison exige le solde CONFIRMÉ", async () => {
    const f = await validatedSale(db);
    const repo = onbAgentRepo(db);
    const h = onbHuman(db);
    const id = await openProject(db, f);
    expect((await repo.project(id))!.status).toBe("collecting");

    // la collecte : l'agent ne vérifie rien ; il manque des informations indispensables
    expect(await errorOf(() => h.transition(id, "specification"))).toMatch(/Étape refusée.*manquante/);
    await provideInfo(db, id, { verify: true });
    await prepare(db, id, f.businessId);
    expect((await repo.project(id))!.status).toBe("specification");
    expect((await repo.specs(id)).map((s) => s.status)).toEqual(["draft"]);
    expect((await repo.tasks(id)).length).toBeGreaterThan(8);
    expect((await repo.techConfigs(id)).map((c) => c.kind).sort()).toEqual(["domain", "vercel"]);

    // aucun développement sans cahier validé ET approuvé par le client
    expect(await errorOf(() => h.transition(id, "development"))).toMatch(/cahier des charges/);
    const spec = (await repo.specs(id))[0]!;
    await h.validateSpec(id, spec.id);
    expect(await errorOf(() => h.transition(id, "development"))).toMatch(/n'est pas approuvée par le client/);
    await h.recordDecision(id, { kind: "spec", itemLabel: "Cahier des charges", versionRef: "v1", specVersionId: spec.id, decision: "approved", authorName: "Mariama Test", channel: "whatsapp", evidence: "Message du client : « D'accord pour le cahier » (fictif)" });
    await h.transition(id, "development");

    await completeTasks(db, id);
    await h.transition(id, "testing");
    await prepare(db, id, f.businessId);
    const draft = (await repo.reports(id))[0]!;
    expect(draft.results.length).toBe(13);          // sans fonction dynamique : 13 contrôles
    expect(await errorOf(() => h.transition(id, "client_validation"))).toMatch(/rapport de tests définitif/);
    for (const r of draft.results) await h.recordResult(id, r.id, { result: r.code === "https" ? "fail" : "pass", evidence: "Contrôle effectué (fictif)" });
    await h.finalizeReport(id, draft.id, {});
    expect(await errorOf(() => h.transition(id, "client_validation"))).toMatch(/problèmes bloquants/);
    // corrections : retour au développement, nouveau rapport
    await h.transition(id, "development");
    await h.transition(id, "testing");
    await prepare(db, id, f.businessId);
    const second = (await repo.reports(id)).find((r) => r.status === "draft")!;
    for (const r of second.results) await h.recordResult(id, r.id, { result: "pass", evidence: "Contrôle effectué (fictif)" });
    await h.finalizeReport(id, second.id, {});
    await h.transition(id, "client_validation");
    await prepare(db, id, f.businessId);
    expect(await repo.delivery(id)).not.toBeNull();

    // mise en production : validations du client + configurations prêtes
    expect(await errorOf(() => h.transition(id, "launch_ready"))).toMatch(/validation « preview »/);
    await approve(db, id, "preview"); await approve(db, id, "content");
    expect(await errorOf(() => h.transition(id, "launch_ready"))).toMatch(/Configuration « vercel » non prête/);
    for (const c of await repo.techConfigs(id)) await h.updateTech(id, c.kind, { status: "validated" });
    await h.transition(id, "launch_ready");
    expect(await errorOf(() => h.transition(id, "launched"))).toMatch(/Configurations? « (vercel|domain) » non prête/);
    for (const c of await repo.techConfigs(id)) {
      if (c.kind === "domain") await h.updateTech(id, c.kind, { status: "ready", accessMode: "client_operated", agencyRole: "viewer", accessExpiresOn: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10), ownershipStatus: "authorized", ownershipEvidence: "Autorisation écrite du propriétaire (fictif)" });
      else await h.updateTech(id, c.kind, { status: "ready", accessMode: "official_invitation", agencyRole: "collaborator", accessExpiresOn: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10) });
    }
    await h.transition(id, "launched");       // acompte de 50 % confirmé : la mise en production est permise, la livraison non

    // livraison : le solde déclaré ne suffit pas
    await readyDelivery(db, id);
    await approve(db, id, "final");
    const money = (await repo.money(id))!;
    expect(money.confirmed).toBe(money.depositRequired);
    const sign = async () => h.signDelivery(id, (await repo.delivery(id))!.id, { pv: buildProcesVerbal({ reference: "ONB", companyName: "x", projectType: "t", quoteNumber: "q", currency: "GNF", total: money.total, confirmedPaid: money.confirmed, specVersion: 1, reportNumber: 2, items: [], deliveredOn: "2026-12-03", clientSignatory: "Mariama Test", signedByRef: "h" }), clientSignatory: "Mariama Test", signatureEvidence: "Procès-verbal signé sur place (fictif)", deliveredOn: "2026-12-03" });
    expect(await errorOf(sign)).toMatch(/Solde n'est pas confirmé|solde/i);
    const dfProblems = await repo.deliveryProblems(id);
    expect(dfProblems.join(" ")).toMatch(/Le solde n'est pas confirmé par un humain/);
    // un paiement DÉCLARÉ n'est pas confirmé
    await declare(f, money.total - money.confirmed, { kind: "balance" });
    expect(await errorOf(sign)).toMatch(/solde/i);
    expect((await repo.project(id))!.status).toBe("launched");
    // confirmé par un humain : la livraison devient possible
    await f.human.confirmPayment(f.paymentId!, { confirmedAmount: money.total - money.confirmed, verificationMethod: "bank_statement" });
    expect(await repo.deliveryProblems(id)).toEqual([]);
    await sign();
    const done = (await repo.project(id))!;
    expect(done.status).toBe("delivered");
    expect(done.deliveredAt).not.toBeNull();
    expect((await repo.delivery(id))!.status).toBe("signed");
    // tout est figé après la livraison
    expect(await errorOf(() => h.transition(id, "launched"))).toMatch(/Transition interdite/);
    const events = (await repo.events(id)).map((e) => `${e.entity}/${e.action}`);
    expect(events).toContain("project/project_opened");
    expect(events.filter((e) => e === "projects/updated").length).toBeGreaterThan(8);
  });

  it("le développement n'est jamais lancé par l'agent ; l'agent n'avance que l'accueil et la collecte", async () => {
    const f = await validatedSale(db);
    const id = await openProject(db, f);
    await provideInfo(db, id, { verify: true });
    await prepare(db, id, f.businessId);
    for (const to of ["development", "testing", "launched", "delivered", "cancelled"]) {
      expect(await errorOf(() => onbAgentRepo(db).setStatus(id, to as never)), to).toMatch(/Transition interdite|row-level security|permission denied/i);
    }
  });

  it("un devis complet à 100 % avant l'accueil n'avance rien tout seul", async () => {
    const f = await validatedSale(db, { deposit: "full" });
    const id = await openProject(db, f);
    const repo = onbAgentRepo(db);
    expect((await repo.money(id))!.confirmed).toBe((await repo.project(id))!.total);
    await provideInfo(db, id, { verify: true });
    await prepare(db, id, f.businessId);
    expect((await repo.project(id))!.status).toBe("specification");
    await enqueueOnb(db, { action: "scan" });
    await drainOnb(db);
    expect((await repo.project(id))!.status).toBe("specification");
  });

  it("le pilote complet de test (driveToLaunched) atteint « mis en production »", async () => {
    const f = await validatedSale(db);
    const id = await driveToLaunched(db, f);
    expect((await onbAgentRepo(db).project(id))!.status).toBe("launched");
    await declareAndConfirm(f, (await onbAgentRepo(db).money(id))!.total - (await onbAgentRepo(db).money(id))!.confirmed, { kind: "balance" });
    await readyDelivery(db, id);
    await approve(db, id, "final");
    expect(await onbAgentRepo(db).deliveryProblems(id)).toEqual([]);
  });
});
