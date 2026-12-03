import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientOnboardingAgent } from "@/agents/client-onboarding/agent";
import { OnboardingRepository } from "@/agents/client-onboarding/repository";
import { getAgent } from "@/agents";
import { hashInput, stepsForZones } from "@/core/jobs";
import { buildProspectingHandlers } from "@/runners/handlers";
import { loadProspectingEnv } from "@/core/env";
import { processNextJob } from "@/runners/worker";
import { errorOf, newTestDb, type TestDb } from "./helpers/db";
import { allowedSteps, prospecting } from "./helpers/builder-db";
import { drainOnb, enqueueOnb, onbAgent, onbAgentRepo, onbHuman, openProject, prepare, provideInfo, validatedSale } from "./helpers/onboarding";

let db: TestDb;
beforeAll(async () => { db = await newTestDb(); });
afterAll(async () => { await db.close(); });
const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);

describe("accueil par l'agent", () => {
  it("ouvre exactement un projet par dossier validé, puis le prépare ; rejouer l'accueil ne duplique rien", async () => {
    const f = await validatedSale(db);
    await enqueueOnb(db, { action: "intake" });
    const first = await drainOnb(db);
    expect(first.map((r) => r.outcome)).toEqual(["done", "done"]);          // accueil, puis préparation chaînée
    const repo = onbAgentRepo(db);
    const p = (await repo.projectByHandoff(f.handoffId))!;
    expect(p).toMatchObject({ status: "collecting", createdByKind: "agent", currency: "GNF" });
    expect(p.reference).toMatch(/^ONB-\d{4}-\d{4}$/);
    const snapshot = async () => [await count("select count(*)::int n from agency.onb_projects"), await count("select count(*)::int n from agency.onb_info_items where project_id = $1", [p.id]),
      await count("select count(*)::int n from agency.onb_contacts where project_id = $1", [p.id]), await count("select count(*)::int n from agency.onb_events where project_id = $1", [p.id])];
    const before = await snapshot();
    for (let i = 0; i < 3; i++) { await enqueueOnb(db, { action: "intake" }); await drainOnb(db); }
    await prepare(db, p.id, f.businessId);
    await prepare(db, p.id, f.businessId);
    expect((await snapshot()).slice(0, 3)).toEqual(before.slice(0, 3));
    expect(await count("select count(*)::int n from agency.onb_projects where handoff_id = $1", [f.handoffId])).toBe(1);
  });
  it("une tâche d'accueil dupliquée (même clé) n'est exécutée qu'une fois", async () => {
    const f = await validatedSale(db);
    await enqueueOnb(db, { action: "intake" }, null, "onb-same-key");
    await enqueueOnb(db, { action: "intake" }, null, "onb-same-key");
    expect(await count("select count(*)::int n from agency.jobs where idempotency_key = 'onb-same-key'")).toBe(1);
    await drainOnb(db);
    expect(await onbAgentRepo(db).projectByHandoff(f.handoffId)).not.toBeNull();
  });
  it("un refus est consigné une fois, avec ses motifs, sans projet ; il ne bloque pas les autres dossiers", async () => {
    const bad = await validatedSale(db);
    await db.exec("set session_replication_role = replica");
    await db.query("update agency.sales_payments set status = 'declared', confirmed_amount = null, confirmed_by = null, confirmed_at = null, verification_method = null where opportunity_id = $1", [bad.oppId]);
    await db.exec("set session_replication_role = origin");
    const good = await validatedSale(db);
    for (let i = 0; i < 3; i++) { await enqueueOnb(db, { action: "intake" }); await drainOnb(db); }
    const repo = onbAgentRepo(db);
    expect(await repo.projectByHandoff(bad.handoffId)).toBeNull();
    expect(await repo.projectByHandoff(good.handoffId)).not.toBeNull();
    const refusals = (await repo.refusals()).filter((r) => (r.data["reasons"] as string[]).join(" ").includes("Acompte confirmé insuffisant : 0"));
    expect(refusals).toHaveLength(1);                                           // une fois, malgré trois passages
    expect(refusals[0]).toMatchObject({ actorKind: "agent", action: "intake_refused" });
  });
  it("beaucoup de dossiers refusés n'affament pas les nouveaux (les refus passent en fin de file)", async () => {
    for (let i = 0; i < 3; i++) {
      const b = await validatedSale(db);
      await db.exec("set session_replication_role = replica");
      await db.query("update agency.sales_handoffs set status = 'validated', dossier = jsonb_set(dossier, '{brief,siteGoal}', '\"\"'::jsonb) where id = $1", [b.handoffId]);
      await db.exec("set session_replication_role = origin");
    }
    const good = await validatedSale(db);
    await enqueueOnb(db, { action: "intake", limit: 1 });
    await drainOnb(db);
    await enqueueOnb(db, { action: "intake", limit: 1 });
    await drainOnb(db);
    await enqueueOnb(db, { action: "intake", limit: 1 });
    await drainOnb(db);
    await enqueueOnb(db, { action: "intake", limit: 1 });
    await drainOnb(db);
    expect(await onbAgentRepo(db).projectByHandoff(good.handoffId)).not.toBeNull();
  });
  it("une charge utile invalide ou un projet inconnu est une erreur définitive (jamais réessayée)", async () => {
    await enqueueOnb(db, { action: "n'importe quoi" });
    await enqueueOnb(db, { action: "prepare", projectId: "55555555-5555-4555-8555-555555555555" });
    await enqueueOnb(db, { action: "prepare", projectId: "pas-un-uuid" });
    const reports = await drainOnb(db);
    expect(reports.map((r) => r.outcome)).toEqual(["failed", "failed", "failed"]);
  });
  it("la tâche doit correspondre au client du projet (aucun mélange entre clients)", async () => {
    const a = await validatedSale(db); const b = await validatedSale(db);
    const idA = await openProject(db, a);
    await enqueueOnb(db, { action: "prepare", projectId: idA }, b.businessId);
    const [r] = await drainOnb(db);
    expect(r!.outcome).toBe("failed");
  });
});

describe("préparation : ce que l'agent écrit — et ce qu'il n'écrit pas", () => {
  it("ne vérifie aucune information, ne valide aucun cahier, ne démarre ni tâche ni développement", async () => {
    const f = await validatedSale(db);
    const id = await openProject(db, f);
    await provideInfo(db, id);                       // reçu, NON vérifié
    await prepare(db, id, f.businessId);
    const repo = onbAgentRepo(db);
    expect((await repo.info(id)).filter((i) => i.status === "verified")).toHaveLength(0);
    expect((await repo.project(id))!.status).toBe("specification");
    expect((await repo.specs(id)).every((s) => s.status === "draft" && s.createdByKind === "agent")).toBe(true);
    expect((await repo.tasks(id)).every((t) => t.status === "todo")).toBe(true);
    expect((await repo.techConfigs(id)).every((c) => c.status === "draft" && c.accessMode === "none" && c.externalRef === null)).toBe(true);
    expect(await count("select count(*)::int n from agency.onb_validations")).toBe(0);
  });
  it("plan et configurations créés une seule fois ; Supabase seulement si le projet exige une base", async () => {
    const f = await validatedSale(db);
    const id = await openProject(db, f);
    await provideInfo(db, id, { verify: true });
    await prepare(db, id, f.businessId);
    const repo = onbAgentRepo(db);
    const tasks = (await repo.tasks(id)).length;
    const ms = (await repo.milestones(id)).length;
    await prepare(db, id, f.businessId); await prepare(db, id, f.businessId);
    expect((await repo.tasks(id)).length).toBe(tasks);
    expect((await repo.milestones(id)).length).toBe(ms);
    expect((await repo.techConfigs(id)).map((c) => c.kind).sort()).toEqual(["domain", "vercel"]);
    expect((await repo.techConfigs(id)).some((c) => c.kind === "supabase")).toBe(false);
  });
  it("le contrat commercial est revérifié à chaque passage : s'il se dégrade, le projet est BLOQUÉ et un humain est appelé", async () => {
    const f = await validatedSale(db);
    const id = await openProject(db, f);
    await db.exec("set session_replication_role = replica");
    await db.query("update agency.sales_opportunities set accepted_quote_version_id = null where id = $1", [f.oppId]);
    await db.exec("set session_replication_role = origin");
    await enqueueOnb(db, { action: "prepare", projectId: id }, f.businessId);
    const [r] = await drainOnb(db);
    expect(r!.outcome).toBe("needs_human");
    const p = (await onbAgentRepo(db).project(id))!;
    expect(p.blockedReason).toMatch(/Contrat commercial invalide.*Aucun devis accepté/);
    // bloqué : plus aucune avancée, jusqu'à ce qu'un humain lève le blocage
    await provideInfo(db, id, { verify: true });
    expect(await errorOf(() => onbHuman(db).transition(id, "specification"))).toMatch(/bloqué|Étape refusée/);
    expect(await errorOf(() => prospecting(db).query("update agency.onb_projects set blocked_reason = null where id = $1", [id]))).toMatch(/Seul un humain lève ou modifie un blocage/);
    expect((await onbAgentRepo(db).project(id))!.blockedReason).not.toBeNull();
    await db.exec("set session_replication_role = replica");
    await db.query("update agency.sales_opportunities set accepted_quote_version_id = $2 where id = $1", [f.oppId, f.versionId]);
    await db.exec("set session_replication_role = origin");
    await onbHuman(db).clearBlock(id);
    await onbHuman(db).transition(id, "specification");
  });
});

describe("demandes de modification : hors périmètre → Sales Manager", () => {
  it("une demande hors périmètre est classée puis transmise au Sales Manager (note d'agent, aucun prix) ; une demande douteuse reste à qualifier", async () => {
    const f = await validatedSale(db);
    const id = await openProject(db, f);
    const h = onbHuman(db);
    const shop = await h.addChangeRequest(id, { description: "Nous voulons aussi une boutique en ligne avec paiement par Orange Money", requestedByName: "Mariama Test", channel: "whatsapp" });
    const vague = await h.addChangeRequest(id, { description: "Rendre le site plus joli", requestedByName: "Mariama Test", channel: "whatsapp" });
    const notesBefore = await count("select count(*)::int n from agency.sales_negotiation_notes where opportunity_id = $1", [f.oppId]);
    await enqueueOnb(db, { action: "classify", projectId: id }, f.businessId);
    await drainOnb(db);
    const crs = await onbAgentRepo(db).changeRequests(id);
    const a = crs.find((c) => c.id === shop)!; const b = crs.find((c) => c.id === vague)!;
    expect(a).toMatchObject({ status: "forwarded" });
    expect(a.salesNoteId).not.toBeNull();
    expect(a.classificationReason).toMatch(/Vente en ligne.*à chiffrer par le Sales Manager/);
    expect(b.status).toBe("open");                                              // l'agent ne conclut jamais « inclus »
    const note = (await db.query<{ kind: string; body: string; recorded_by: string | null; quote_version_id: string }>("select kind, body, recorded_by, quote_version_id from agency.sales_negotiation_notes where id = $1", [a.salesNoteId]))
      .rows[0]!;
    expect(note).toMatchObject({ kind: "agent_note", recorded_by: null, quote_version_id: f.versionId });
    expect(note.body).toMatch(/Demande hors périmètre à chiffrer/);
    expect(note.body).toMatch(/Aucun prix n'est proposé/);
    expect(note.body).not.toMatch(/\d[\d\s]*(GNF|USD|EUR)/);                     // aucun prix
    expect(await count("select count(*)::int n from agency.sales_negotiation_notes where opportunity_id = $1", [f.oppId])).toBe(notesBefore + 1);
    // rejouer ne retransmet rien
    await enqueueOnb(db, { action: "classify", projectId: id }, f.businessId); await drainOnb(db);
    expect(await count("select count(*)::int n from agency.sales_negotiation_notes where opportunity_id = $1", [f.oppId])).toBe(notesBefore + 1);
    // la transmission est visible côté Sales Manager et ne change ni le devis accepté ni les montants
    expect(await count("select count(*)::int n from agency.sales_opportunities where id = $1 and accepted_quote_version_id = $2", [f.oppId, f.versionId])).toBe(1);
  });
  it("l'agent ne conclut jamais « dans le périmètre » : seul un humain, avec la référence du service vendu", async () => {
    const f = await validatedSale(db);
    const id = await openProject(db, f);
    const cr = await onbHuman(db).addChangeRequest(id, { description: "Changer la couleur du bouton", requestedByName: "Mariama Test", channel: "email" });
    expect(await errorOf(() => prospecting(db).query("update agency.onb_change_requests set status = 'in_scope', matched_ref = 'x', classification_reason = 'x', decided_by = $2 where id = $1", [cr, db.adminId]))).toMatch(/Seul un humain conclut/);
    expect((await onbAgentRepo(db).changeRequests(id))[0]!.status).toBe("open");
    expect(await errorOf(() => prospecting(db).query("insert into agency.onb_change_requests (project_id, description, requested_by_name, channel) values ($1, 'x demande', 'Mariama Test', 'email')", [id]))).toMatch(/Seul un humain|permission|row-level/);
    expect(await errorOf(() => onbHuman(db).classifyInScope(id, cr, "", "motif"))).toMatch(/violates check/i);        // référence exigée
    await onbHuman(db).classifyInScope(id, cr, "Design : identité visuelle", "Ajustement du design vendu");
    expect((await onbAgentRepo(db).changeRequests(id))[0]).toMatchObject({ status: "in_scope", matchedRef: "Design : identité visuelle" });
  });
  it("rien n'est transmis pour un autre projet : la note d'une transmission porte sur l'opportunité DU projet", async () => {
    const a = await validatedSale(db); const b = await validatedSale(db);
    const idA = await openProject(db, a);
    const cr = await onbHuman(db).addChangeRequest(idA, { description: "Ajouter un blog", requestedByName: "Mariama Test", channel: "email" });
    await enqueueOnb(db, { action: "classify", projectId: idA }, a.businessId); await drainOnb(db);
    expect(await count("select count(*)::int n from agency.sales_negotiation_notes where opportunity_id = $1 and body like '%Ajouter un blog%'", [a.oppId])).toBe(1);
    expect(await count("select count(*)::int n from agency.sales_negotiation_notes where opportunity_id = $1 and body like '%Ajouter un blog%'", [b.oppId])).toBe(0);
    void cr;
  });
});

describe("reprise sur incident", () => {
  it("une préparation interrompue en cours de route est reprise sans doublon (chaque étape est idempotente)", async () => {
    const f = await validatedSale(db);
    const id = await openProject(db, f);
    await provideInfo(db, id, { verify: true });
    // 1re tentative : le dépôt échoue après quelques écritures (panne)
    class Flaky extends OnboardingRepository {
      writes = 0;
      override async createSpecDraft(...a: Parameters<OnboardingRepository["createSpecDraft"]>): ReturnType<OnboardingRepository["createSpecDraft"]> {
        const r = await super.createSpecDraft(...a); if (++this.writes === 1) throw new Error("panne simulée après le brouillon de cahier"); return r;
      }
    }
    const agent = new ClientOnboardingAgent({ db: prospecting(db) });
    (agent as unknown as { repo: OnboardingRepository }).repo = new Flaky(prospecting(db));
    await enqueueOnb(db, { action: "prepare", projectId: id }, f.businessId);
    const r1 = await processNextJob({ db: prospecting(db), handlers: { prepare_package: agent }, allowedSteps, workerId: "crash-1" });
    expect(r1!.outcome).toBe("retry");
    const repo = onbAgentRepo(db);
    expect((await repo.specs(id)).length).toBe(1);                              // le brouillon écrit avant la panne subsiste
    expect((await repo.tasks(id)).length).toBe(0);                              // le plan n'a pas été écrit
    // reprise (nouveau processus) : tâche rejouée par l'orchestrateur
    await db.query("update agency.jobs set available_at = now() - interval '1 second' where status = 'queued'");
    const r2 = await drainOnb(db);
    expect(r2.map((r) => r.outcome)).toEqual(["done"]);
    expect((await repo.specs(id)).length).toBe(1);                              // pas de second brouillon
    expect((await repo.tasks(id)).length).toBeGreaterThan(8);
    expect((await repo.techConfigs(id)).length).toBe(2);
    expect(await count("select count(*)::int n from agency.onb_info_items where project_id = $1", [id])).toBe(15);
  });
  it("un plan interrompu après quelques tâches n'est pas recréé en double : la reprise le détecte", async () => {
    const f = await validatedSale(db);
    const id = await openProject(db, f);
    await provideInfo(db, id, { verify: true });
    await prepare(db, id, f.businessId);
    const repo = onbAgentRepo(db);
    const n = (await repo.tasks(id)).length;
    await prepare(db, id, f.businessId);
    expect((await repo.tasks(id)).length).toBe(n);
    expect(new Set((await repo.tasks(id)).map((t) => t.code)).size).toBe(n);
  });
});

describe("maintenance (scan) et intégration à l'écosystème", () => {
  it("le scan ouvre les nouveaux dossiers, revérifie les projets actifs et signale les retards une seule fois par jour", async () => {
    const f = await validatedSale(db);
    const g = await validatedSale(db);
    const id = await openProject(db, f);
    await provideInfo(db, id, { verify: true }); await prepare(db, id, f.businessId);
    await db.exec("set session_replication_role = replica");
    await db.query("update agency.onb_tasks set due_on = current_date - 3 where id = (select id from agency.onb_tasks where project_id = $1 order by code limit 1)", [id]);
    await db.exec("set session_replication_role = origin");
    for (let i = 0; i < 2; i++) { await enqueueOnb(db, { action: "scan" }); await drainOnb(db); }
    expect(await onbAgentRepo(db).projectByHandoff(g.handoffId)).not.toBeNull();
    expect(await count("select count(*)::int n from agency.onb_events where project_id = $1 and action = 'task_overdue'", [id])).toBe(1);
  });
  it("l'agent 8 est déclaré en cours, consomme prepare_package dans la zone préparation et ne touche jamais provision", () => {
    const a = getAgent("client-onboarding");
    expect(a).toMatchObject({ status: "in_progress", autonomy: "A1", number: 8 });
    expect(a.consumes).toContain("prepare_package");
    expect(stepsForZones(["prospecting", "preparation"])).not.toContain("provision");
    expect(allowedSteps).toContain("prepare_package");
    expect(allowedSteps).not.toContain("provision");
  });
  it("le runner de prospection câble l'agent sur prepare_package, jamais sur provision", () => {
    const { handlers } = buildProspectingHandlers({ db: prospecting(db), env: loadProspectingEnv({}) });
    expect(handlers.prepare_package).toBeInstanceOf(ClientOnboardingAgent);
    expect((handlers as Record<string, unknown>)["provision"]).toBeUndefined();
  });
  it("la tâche provision reste interdite à ce runner et impossible sans acompte", async () => {
    const f = await validatedSale(db);
    expect(await errorOf(() => db.query("select agency.enqueue_job('provision', null, null, '{}'::jsonb, 'k-prov-1', $1)", [hashInput({ k: 1 })]))).toMatch(/Acompte non confirmé/);
    await db.query("select agency.enqueue_job('provision', $1, null, '{}'::jsonb, 'k-prov-2', $2)", [f.businessId, hashInput({ k: 2 })]);   // acompte confirmé : la tâche existe…
    expect(await count("select count(*)::int n from agency.jobs where step = 'provision'")).toBe(1);
    const claimed = await processNextJob({ db: prospecting(db), handlers: { prepare_package: onbAgent(db) }, allowedSteps, workerId: "p" });
    expect(claimed).toBeNull();                                                  // …mais le runner de prospection ne la voit ni ne la réclame
  });
});

describe("aucun appel externe, aucune infrastructure", () => {
  it("préparer un projet complet n'appelle aucune URL et ne crée aucune ressource externe", async () => {
    const calls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = ((...a: unknown[]) => { calls.push(String(a[0])); return Promise.reject(new Error("réseau interdit")); }) as typeof fetch;
    try {
      const f = await validatedSale(db);
      const id = await openProject(db, f);
      await provideInfo(db, id, { verify: true });
      await prepare(db, id, f.businessId);
      await onbHuman(db).addChangeRequest(id, { description: "Ajouter une application mobile", requestedByName: "Mariama Test", channel: "email" });
      await enqueueOnb(db, { action: "scan" }); await drainOnb(db);
    } finally { globalThis.fetch = realFetch; }
    expect(calls).toEqual([]);
    expect(await count("select count(*)::int n from agency.onb_tech_configs where external_ref is not null or status <> 'draft'")).toBe(0);
    expect(await count("select count(*)::int n from agency.production_projects")).toBe(0);
    expect(await count("select count(*)::int n from agency.clients")).toBe(0);
    expect(await count("select count(*)::int n from agency.deployments")).toBe(0);
    expect(await count("select count(*)::int n from agency.jobs where step = 'provision' and status <> 'queued'")).toBe(0);
  });
});
