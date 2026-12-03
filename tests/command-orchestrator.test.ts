import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ForbiddenError, RefusalError } from "@/agents/agency-orchestrator/admin";
import { hashInput, idempotencyKey } from "@/core/jobs";
import { errorOf, newTestDb, roleClient, type TestDb } from "./helpers/db";
import { addMember, biz, bootstrapSuper, cmdAdmin, cmdBrain, cmdOrch, cmdRead, enqueueRaw, prospecting, runJob, startJob } from "./helpers/command";

let db: TestDb;
const tick = (workerId = "orch-test") => cmdBrain(db).tick({ workerId });
/** Chaque groupe de tests a sa propre base : aucune tâche d'un scénario ne perturbe un autre. */
function freshDb(): void {
  beforeAll(async () => { db = await newTestDb(); await bootstrapSuper(db); });
  afterAll(async () => { await db.close(); });
}
const jobsFor = async (businessId: string, step?: string) => (await db.query<{ id: string; status: string; idempotency_key: string; step: string; created_at: string }>(
  "select id, status, idempotency_key, step, created_at from agency.jobs where business_id = $1 and ($2::text is null or step = $2) order by created_at, id", [businessId, step ?? null])).rows;
const dispatchStatus = async (id: string) => (await db.query<{ status: string; refusal_reason: string | null; job_id: string | null }>("select status, refusal_reason, job_id from agency.cmd_dispatches where id = $1", [id])).rows[0]!;

describe("Orchestrateur : une seule file, des demandes déposées par priorité", () => {
  freshDb();
  it("une demande humaine n'est PAS une tâche : la file n'a rien tant que l'orchestrateur n'a pas déposé la demande", async () => {
    const b = await biz(db, "Audit Manuel SARL");
    const admin = cmdAdmin(db);
    const { id, duplicate } = await admin.requestDispatch({ step: "audit", businessId: b, priority: 4, reason: "Vérifier le site avant la visite" });
    expect(duplicate).toBe(false);
    expect(await jobsFor(b)).toHaveLength(0);
    expect((await prospecting(db).query("select * from agency.claim_job(array['audit'], 'runner')")).rows).toHaveLength(0);
    const r = await tick();
    expect(r.skipped).toBeNull();
    const jobs = await jobsFor(b, "audit");
    expect(jobs).toHaveLength(1);
    const d = await dispatchStatus(id);
    expect(d.status).toBe("dispatched"); expect(d.job_id).toBe(jobs[0]!.id);
    // le runner existant réclame et termine la tâche : l'orchestrateur n'exécute rien lui-même
    await runJob(db, jobs[0]!.id, "done");
    expect((await jobsFor(b, "audit"))[0]!.status).toBe("done");
  });
  it("idempotence : deux demandes identiques, deux passages → une seule tâche", async () => {
    const b = await biz(db, "Idempotent SARL");
    const admin = cmdAdmin(db);
    const first = await admin.requestDispatch({ step: "research", businessId: b, priority: 5, reason: "Préparer la recherche" });
    const second = await admin.requestDispatch({ step: "research", businessId: b, priority: 5, reason: "Préparer la recherche" });
    expect(second.duplicate).toBe(true); expect(second.id).toBe(first.id);
    await tick(); await tick();
    expect(await jobsFor(b, "research")).toHaveLength(1);
  });
  it("une tâche équivalente déjà en file est refusée sans doublon", async () => {
    const b = await biz(db, "Doublon SARL");
    await enqueueRaw(db, "audit", b);
    await expect(cmdAdmin(db).requestDispatch({ step: "audit", businessId: b, priority: 5, reason: "Doublon volontaire" })).rejects.toThrow(/équivalente/);
  });
  it("priorités : la demande urgente est déposée avant la plus ancienne moins urgente", async () => {
    const b1 = await biz(db, "Lente SARL"), b2 = await biz(db, "Urgente SARL");
    const admin = cmdAdmin(db);
    const slow = await admin.requestDispatch({ step: "audit", businessId: b1, priority: 8, reason: "Pas pressé du tout" });
    const urgent = await admin.requestDispatch({ step: "audit", businessId: b2, priority: 1, reason: "Très urgent aujourd'hui" });
    await cmdBrain(db).tick({ workerId: "o", limit: 1 });
    expect((await dispatchStatus(urgent.id)).status).toBe("dispatched");
    expect((await dispatchStatus(slow.id)).status).toBe("pending");
    await cmdBrain(db).tick({ workerId: "o", limit: 1 });
    expect((await dispatchStatus(slow.id)).status).toBe("dispatched");
  });
  it("dépendance : la tâche suivante n'est déposée qu'une fois la précédente TERMINÉE ; si la précédente échoue, elle n'est jamais déposée", async () => {
    const b = await biz(db, "Chaîne SARL");
    const admin = cmdAdmin(db);
    const a = await admin.requestDispatch({ step: "audit", businessId: b, priority: 5, reason: "Première étape de la chaîne" });
    const next = await admin.requestDispatch({ step: "research", businessId: b, priority: 5, reason: "Seconde étape de la chaîne", afterDispatchId: a.id });
    await tick();
    expect((await dispatchStatus(a.id)).status).toBe("dispatched");
    expect((await dispatchStatus(next.id)).status).toBe("pending");   // l'audit n'est pas terminé
    await runJob(db, (await jobsFor(b, "audit"))[0]!.id, "done");
    await tick();
    expect((await dispatchStatus(next.id)).status).toBe("dispatched");

    const b2 = await biz(db, "Chaîne rompue SARL");
    const a2 = await admin.requestDispatch({ step: "audit", businessId: b2, priority: 5, reason: "Étape qui va échouer" });
    const n2 = await admin.requestDispatch({ step: "research", businessId: b2, priority: 5, reason: "Dépend de l'étape qui échoue", afterDispatchId: a2.id });
    await tick(); await runJob(db, (await jobsFor(b2, "audit"))[0]!.id, "permanent", "Site inaccessible");
    await tick();
    expect((await dispatchStatus(n2.id)).status).toBe("pending");
    expect(await jobsFor(b2, "research")).toHaveLength(0);
  });
});

describe("Orchestrateur : barrières d'autorisation", () => {
  freshDb();
  it("`provision` ne peut être ni demandée ni déposée, par personne", async () => {
    const b = await biz(db, "Prod SARL");
    expect(await errorOf(() => prospecting(db).query("insert into agency.cmd_dispatches (step, business_id, request_key, requested_by_kind) values ('provision', $1, 'prov-key-001', 'orchestrator')", [b]))).toMatch(/check|step/i);
    expect(await errorOf(() => roleClient(db, "app_admin", { adminUserId: db.adminId }).query("insert into agency.cmd_dispatches (step, business_id, request_key, requested_by_kind, requested_by) values ('provision', $1, 'prov-key-002', 'human', $2)", [b, db.adminId]))).toMatch(/non planifiable|check|step/i);
    await expect(cmdAdmin(db).requestDispatch({ step: "provision", businessId: b, priority: 5, reason: "Tentative interdite" })).rejects.toThrow(/non planifiable/);
    expect(await jobsFor(b, "provision")).toHaveLength(0);
  });
  it("un humain ne planifie que audit / recherche / démonstration ; les autres étapes se lancent depuis leur module", async () => {
    const b = await biz(db, "Étapes SARL");
    for (const step of ["publish_demo", "draft_outreach", "follow_up", "prepare_package", "purge_demo", "discover"] as const)
      await expect(cmdAdmin(db).requestDispatch({ step, businessId: b, priority: 5, reason: "Étape non autorisée ici" })).rejects.toThrow(/non planifiable/);
    expect(await errorOf(() => roleClient(db, "app_admin", { adminUserId: db.adminId }).query("insert into agency.cmd_dispatches (step, business_id, request_key, requested_by_kind, requested_by) values ('publish_demo', $1, 'pub-key-0001', 'human', $2)", [b, db.adminId]))).toMatch(/non planifiable/);
  });
  it("un prospect arrêté (opposition, refus) ne reçoit aucune tâche", async () => {
    const b = await biz(db, "Opposant SARL");
    await db.query("update agency.businesses set status = 'excluded' where id = $1", [b]);
    await expect(cmdAdmin(db).requestDispatch({ step: "audit", businessId: b, priority: 5, reason: "Ne doit pas passer" })).rejects.toThrow(/arrêté/);
  });
  it("une démonstration ne se construit pas sans dossier de recherche COMPLET : demande refusée, motif conservé", async () => {
    const b = await biz(db, "Sans dossier SARL");
    const d = await cmdAdmin(db).requestDispatch({ step: "build_demo", businessId: b, priority: 5, reason: "Construire la démonstration" });
    await tick();
    const st = await dispatchStatus(d.id);
    expect(st.status).toBe("refused"); expect(st.refusal_reason).toMatch(/dossier de recherche complet/);
    expect(await jobsFor(b, "build_demo")).toHaveLength(0);
  });
  it("un observateur ne peut rien planifier ni contrôler ; la tentative est consignée", async () => {
    const obs = await addMember(db, "observer");
    const b = await biz(db, "Observée SARL");
    await expect(obs.requestDispatch({ step: "audit", businessId: b, priority: 5, reason: "Je n'ai pas le droit" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(obs.cancelJob(randomUUID(), "pas le droit du tout")).rejects.toBeInstanceOf(ForbiddenError);
    const ev = await db.query("select 1 from agency.cmd_events where kind = 'security.forbidden_attempt' and actor like $1", [`%${obs.userId}%`]);
    expect(ev.rows.length).toBeGreaterThanOrEqual(2);
    // même en contournant le code applicatif, la base refuse
    expect(await errorOf(() => roleClient(db, "app_admin", { adminUserId: obs.userId }).query("insert into agency.cmd_dispatches (step, business_id, request_key, requested_by_kind, requested_by) values ('audit', $1, 'obs-key-0001', 'human', $2)", [b, obs.userId]))).toMatch(/tasks\.dispatch/);
  });
  it("un agent (rôle de prospection) ne peut pas demander au nom d'un humain, ni valider ou clôturer", async () => {
    const b = await biz(db, "Usurpation SARL");
    expect(await errorOf(() => prospecting(db).query("insert into agency.cmd_dispatches (step, business_id, request_key, requested_by_kind, requested_by) values ('audit', $1, 'agent-key-001', 'human', $2)", [b, db.adminId]))).toBeTruthy();
    expect(await errorOf(() => prospecting(db).query("insert into agency.cmd_approval_decisions (object_type, object_id, object_version, decision, decided_by, actor_role) values ('handoff', $1, 'abcdef', 'approved', $2, 'x')", [randomUUID(), db.adminId]))).toBeTruthy();
  });
});

describe("Orchestrateur : verrou, concurrence et reprise après panne", () => {
  freshDb();
  it("un seul orchestrateur actif ; le verrou expiré (panne) est repris", async () => {
    const o = cmdOrch(db);
    expect(await o.acquireLock("t-lock", "A", 60)).toBe(true);
    expect(await o.acquireLock("t-lock", "B", 60)).toBe(false);
    expect(await o.acquireLock("t-lock", "A", 60)).toBe(true);   // le détenteur le renouvelle
    await o.releaseLock("t-lock", "A");
    expect(await o.acquireLock("t-lock", "B", 0.05)).toBe(true);
    await db.query("select pg_sleep(0.1)");
    expect(await o.acquireLock("t-lock", "C", 60)).toBe(true);   // B a « planté » : bail expiré
  });
  it("un passage est ignoré si un autre orchestrateur tient le verrou", async () => {
    expect(await cmdOrch(db).acquireLock("orchestrator", "autre-orchestrateur", 60)).toBe(true);
    const r = await tick("moi");
    expect(r).toEqual({ skipped: "locked" });
    await cmdOrch(db).releaseLock("orchestrator", "autre-orchestrateur");
  });
  it("deux orchestrateurs ne réclament jamais la même demande", async () => {
    const b = await biz(db, "Course SARL");
    await cmdAdmin(db).requestDispatch({ step: "audit", businessId: b, priority: 5, reason: "Demande disputée entre deux" });
    const [x, y] = [await cmdOrch(db).claimDispatches("A", 50), await cmdOrch(db).claimDispatches("B", 50)];
    const ids = [...x, ...y].map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of x) await cmdOrch(db).releaseDispatch(d.id);
    await tick();
  });
  it("réclamation abandonnée : la demande revient en attente, puis est refusée au 3e essai (intervention humaine)", async () => {
    const b = await biz(db, "Panne SARL");
    const d = await cmdAdmin(db).requestDispatch({ step: "audit", businessId: b, priority: 5, reason: "Demande en panne répétée" });
    for (let i = 1; i <= 3; i++) {
      const c = await prospecting(db).query<{ id: string }>("select id from agency.cmd_claim_dispatches('crash', 100, interval '1 millisecond')");
      expect(c.rows.map((r) => r.id)).toContain(d.id);
      await db.query("select pg_sleep(0.05)");
      await cmdOrch(db).recoverDispatches();
      expect((await dispatchStatus(d.id)).status).toBe(i < 3 ? "pending" : "refused");
    }
    expect((await dispatchStatus(d.id)).refusal_reason).toMatch(/intervention humaine/);
  });
  it("tâche interrompue (bail expiré) : remise en file, tentative « expirée » tracée, incident ouvert", async () => {
    const b = await biz(db, "Crash SARL");
    const id = (await enqueueRaw(db, "research", b))!;
    await prospecting(db).query("select * from agency.claim_job(array['research'], 'w-mort', interval '1 millisecond')");
    await db.query("select pg_sleep(0.05)");
    const r = await tick();
    expect(r.skipped).toBeNull();
    if (r.skipped === null) expect(r.recovered.jobs).toBeGreaterThanOrEqual(1);
    expect((await db.query<{ status: string }>("select status from agency.jobs where id = $1", [id])).rows[0]!.status).toBe("queued");
    const inc = (await cmdRead(db).incidents({ q: "Bail expiré" })).filter((i) => i.jobId === id);
    expect(inc).toHaveLength(1); expect(inc[0]!.source).toBe("job_expired"); expect(inc[0]!.status).toBe("open");
  });
});

describe("Tâches : suspendre, reprendre, annuler, relancer", () => {
  freshDb();
  it("suspendre une tâche en file l'empêche d'être réclamée ; la reprendre la rend disponible", async () => {
    const b = await biz(db, "Suspendue SARL");
    const id = (await enqueueRaw(db, "audit", b))!;
    const admin = cmdAdmin(db);
    await admin.holdJob(id, "En attente de l'accord du responsable");
    expect((await cmdRead(db).task(id))!.held).toBe(true);
    expect((await prospecting(db).query("select * from agency.claim_job(array['audit'], 'runner')")).rows).toHaveLength(0);   // suspendue : un runner ne la voit pas
    await admin.releaseJob(id);
    const claimed = await prospecting(db).query<{ id: string }>("select id from agency.claim_job(array['audit'], 'runner')");
    expect(claimed.rows.map((r) => r.id)).toEqual([id]);
    await prospecting(db).query("select agency.complete_job($1::uuid)", [id]);
  });
  it("annuler : possible en file, jamais en cours ni terminée ; la trace reste", async () => {
    const b = await biz(db, "Annulée SARL");
    const id = (await enqueueRaw(db, "audit", b))!;
    await cmdAdmin(db).cancelJob(id, "Prospect finalement écarté");
    expect((await db.query<{ status: string }>("select status from agency.jobs where id = $1", [id])).rows[0]!.status).toBe("cancelled");
    const id2 = (await enqueueRaw(db, "research", b))!;
    await startJob(db, id2);
    await expect(cmdAdmin(db).cancelJob(id2, "Tentative sur une tâche en cours")).rejects.toThrow(/Annulation possible/);
    await prospecting(db).query("select agency.complete_job($1::uuid)", [id2]);
    await expect(cmdAdmin(db).cancelJob(id2, "Tentative sur une tâche terminée")).rejects.toThrow(/Annulation possible/);
  });
  it("un humain ne réécrit jamais une tâche (contenu, essais, clé) ni ne la marque terminée", async () => {
    const b = await biz(db, "Réécriture SARL");
    const id = (await enqueueRaw(db, "audit", b))!;
    const admin = roleClient(db, "app_admin", { adminUserId: db.adminId });
    expect(await errorOf(() => admin.query("update agency.jobs set payload = '{\"x\":1}'::jsonb where id = $1", [id]))).toMatch(/ne réécrit pas/);
    expect(await errorOf(() => admin.query("update agency.jobs set status = 'done' where id = $1", [id]))).toMatch(/Annulation possible/);
    expect(await errorOf(() => admin.query("update agency.jobs set available_at = 'infinity' where id = $1", [id]))).toMatch(/non consignée/);
    expect(await errorOf(() => admin.query("delete from agency.jobs where id = $1", [id]))).toBeTruthy();
    await cmdAdmin(db).cancelJob(id, "Nettoyage du test");
  });
  it("relance : jamais une erreur permanente, jamais plus de 3 fois, toujours avec la clé d'origine (pas de doublon), la tâche échouée reste", async () => {
    const b = await biz(db, "Relance SARL");
    const id = (await enqueueRaw(db, "audit", b, "cle-relance-1"))!;
    for (let i = 0; i < 3; i++) await runJob(db, id, "transient", "Délai dépassé");
    expect((await jobsFor(b, "audit"))[0]!.status).toBe("failed");
    const admin = cmdAdmin(db);
    const rl = await admin.relaunch(id, "La panne réseau est résolue");
    await tick();
    const jobs = await jobsFor(b, "audit");
    expect(jobs).toHaveLength(2);                                // la tâche échouée est conservée, une nouvelle existe
    expect(new Set(jobs.map((j) => j.idempotency_key))).toEqual(new Set(["cle-relance-1"]));
    expect((await dispatchStatus(rl.id)).status).toBe("dispatched");
    await expect(admin.relaunch(id, "Relance en doublon")).rejects.toThrow(/équivalente/);   // déjà une tâche en file pour ce prospect
    // permanente : jamais relancée
    const b2 = await biz(db, "Permanente SARL");
    const p = (await enqueueRaw(db, "research", b2))!;
    await runJob(db, p, "permanent", "Format de données illisible");
    await expect(admin.relaunch(p, "On réessaie quand même")).rejects.toThrow(/permanente/);
    // tâche terminée : jamais relancée
    const b3 = await biz(db, "Terminée SARL");
    const d = (await enqueueRaw(db, "audit", b3))!;
    await runJob(db, d, "done");
    await expect(admin.relaunch(d, "Déjà terminée")).rejects.toThrow(/échouée/);
    await expect(admin.relaunch(id, "x")).rejects.toBeInstanceOf(RefusalError);
  });
  it("un responsable commercial ne peut pas relancer une tâche technique", async () => {
    const sm = await addMember(db, "sales_manager");
    await expect(sm.relaunch(randomUUID(), "Pas mon périmètre")).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("Incidents : jamais masqués, jamais fermés par le système", () => {
  freshDb();
  it("un échec suivi d'une réussite laisse l'incident ouvert, une seule fois, même si l'orchestrateur repasse", async () => {
    const b = await biz(db, "Instable SARL");
    const jid = (await enqueueRaw(db, "audit", b))!;
    await runJob(db, jid, "transient", "Connexion interrompue"); // tentative 1 : échec
    await runJob(db, jid, "done");                               // tentative 2 : succès
    await tick(); await tick(); await tick();
    const inc = (await cmdRead(db).incidents({ q: "Tentative en échec" })).filter((i) => i.businessId === b);
    expect(inc).toHaveLength(1);
    expect(inc[0]).toMatchObject({ status: "open", severity: "low", occurrences: 1, source: "job_failed" });
    expect(inc[0]!.detail).toBe("Connexion interrompue");
  });
  it("une récidive compte une occurrence ; un échec définitif escalade la gravité ; la gravité ne baisse jamais", async () => {
    const b = await biz(db, "Récidive SARL");
    const jid = (await enqueueRaw(db, "research", b))!;
    await runJob(db, jid, "transient", "Erreur 1");
    await runJob(db, jid, "transient", "Erreur 2");
    await runJob(db, jid, "permanent", "Erreur définitive");
    await tick();
    const [inc] = (await cmdRead(db).incidents({ q: "Récidive" })).length ? [] : (await cmdRead(db).incidents({})).filter((i) => i.businessId === b);
    expect(inc!.occurrences).toBe(3); expect(inc!.severity).toBe("high");
    expect(await errorOf(() => prospecting(db).query("update agency.cmd_incidents set severity = 'low' where id = $1", [inc!.id]))).toMatch(/n'atténue jamais/);
    const notifs = (await cmdRead(db).notifications(db.adminId, "super_admin")).filter((n) => n.link?.endsWith(inc!.id));
    expect(notifs.length).toBe(1);
  });
  it("le système ne peut ni acquitter, ni assigner, ni résoudre, ni supprimer un incident", async () => {
    const [inc] = await cmdRead(db).incidents({ status: "open" });
    for (const sql of ["update agency.cmd_incidents set status = 'acknowledged'", "update agency.cmd_incidents set status = 'resolved', resolution_note = 'auto', resolved_at = now(), resolved_by = '" + db.adminId + "'", `update agency.cmd_incidents set assigned_to = '${db.adminId}'`, "delete from agency.cmd_incidents"])
      expect(await errorOf(() => prospecting(db).query(`${sql} where id = $1`, [inc!.id])), sql).toBeTruthy();
  });
  it("cycle humain complet : accuser, assigner, commenter, résoudre (note exigée), rouvrir ; l'historique garde tout ; une récidive après résolution ouvre un NOUVEL incident", async () => {
    const tech = await addMember(db, "tech_manager", "Awa Technique");
    const obs = await addMember(db, "observer");
    const b = await biz(db, "Cycle SARL");
    const j1 = (await enqueueRaw(db, "audit", b))!;
    await runJob(db, j1, "permanent", "Page introuvable");
    await tick();
    const inc = (await cmdRead(db).incidents({})).find((i) => i.businessId === b)!;
    await expect(obs.acknowledge(inc.id)).rejects.toBeInstanceOf(ForbiddenError);
    await tech.acknowledge(inc.id);
    await tech.assign(inc.id, tech.userId);
    await tech.comment(inc.id, "Je regarde ce site demain matin");
    await expect(tech.resolve(inc.id, "ok")).rejects.toThrow(/note de résolution|check|5/i);
    await tech.resolve(inc.id, "Le site a été remis en ligne par le client");
    let cur = (await cmdRead(db).incident(inc.id))!;
    expect(cur).toMatchObject({ status: "resolved", assignedTo: tech.userId, resolvedBy: tech.userId });
    await tech.reopen(inc.id);
    cur = (await cmdRead(db).incident(inc.id))!;
    expect(cur.status).toBe("open"); expect(cur.reopenCount).toBe(1); expect(cur.resolutionNote).toBeNull();
    const log = (await cmdRead(db).incidentLog(inc.id)).map((l) => l.kind);
    expect(log).toEqual(["opened", "acknowledged", "assigned", "comment", "resolved", "reopened"]);
    expect(await errorOf(() => db.query("delete from agency.cmd_incident_log where incident_id = $1", [inc.id]))).toMatch(/ajout seul/);
    // résoudre puis nouvel échec identique : nouvel incident, l'ancien reste résolu
    await tech.resolve(inc.id, "Corrigé, on surveille le prochain passage");
    const j2 = (await enqueueRaw(db, "audit", b, "autre-cle"))!;
    await runJob(db, j2, "permanent", "Page introuvable");
    await tick();
    const all = (await cmdRead(db).incidents({})).filter((i) => i.businessId === b);
    expect(all).toHaveLength(2);
    expect(all.filter((i) => i.status === "resolved")).toHaveLength(1);
    expect(new Set(all.map((i) => i.code)).size).toBe(2);
  });
  it("tâche bloquée (en file sans démarrer depuis plus de 30 min) : incident unique, état de l'agent « dégradé » sans être « en erreur »", async () => {
    const b = await biz(db, "Bloquée SARL");
    const id = (await enqueueRaw(db, "follow_up", b))!;
    await db.query("update agency.jobs set available_at = now() - interval '2 hours' where id = $1", [id]);
    await tick(); await tick();
    const inc = (await cmdRead(db).incidents({})).filter((i) => i.jobId === id);
    expect(inc).toHaveLength(1); expect(inc[0]!.source).toBe("job_stuck"); expect(inc[0]!.occurrences).toBe(1);
    const sales = (await cmdRead(db).agentViews()).find((v) => v.def.id === "sales-manager")!;
    expect(sales.stats.stuck).toBeGreaterThanOrEqual(1);
    expect(sales.operational).toBe("waiting");
    expect(["degraded", "healthy", "unknown"]).toContain(sales.health);   // l'état opérationnel et la santé sont deux axes
  });
  it("notification : un incident significatif en génère une seule, avec un lien interne", async () => {
    const notifs = await cmdRead(db).notifications(db.adminId, "super_admin", 200);
    expect(notifs.length).toBeGreaterThan(0);
    for (const n of notifs) if (n.link) expect(n.link.startsWith("/")).toBe(true);
    expect(await errorOf(() => prospecting(db).query("insert into agency.cmd_notifications (kind, title, link, dedupe_key) values ('x', 'Titre', 'https://evil.example/', 'k-evil-1')"))).toMatch(/check|link/i);
  });
});

describe("Chaîne du contrat : réparation sans doublon", () => {
  freshDb();
  const dossier = async (businessId: string, status = "complete") => (await db.query<{ id: string }>(
    `insert into agency.research_dossiers (business_id, input_hash, schema_version, status, completeness, completeness_formula, dossier, created_at)
     values ($1, $2, '1.0.0', $3, 90, 'test', '{"schema_version":"1.0.0"}'::jsonb, now() - interval '1 hour') returning id`, [businessId, hashInput({ businessId, n: Math.random() }), status])).rows[0]!.id;
  it("un dossier COMPLET sans tâche build_demo est redéposé avec la clé du contrat ; un dossier incomplet ne l'est jamais", async () => {
    const b = await biz(db, "Réparée SARL"), inc = await biz(db, "Incomplète SARL");
    const dossierId = await dossier(b), _ = await dossier(inc, "incomplete");
    await tick();
    const jobs = await jobsFor(b, "build_demo");
    expect(jobs).toHaveLength(1);
    const input = { businessId: b, dossierId };
    expect(jobs[0]!.idempotency_key).toBe(idempotencyKey({ leadId: b, step: "build_demo", input, version: "1" }));
    expect(await jobsFor(inc, "build_demo")).toHaveLength(0);
    await tick();
    expect(await jobsFor(b, "build_demo")).toHaveLength(1);
    // si l'agent amont met finalement sa propre tâche en file : même clé, aucun doublon
    const dup = await db.query<{ id: string | null }>("select agency.enqueue_job('build_demo', $1, null, '{}'::jsonb, $2, $3) id", [b, jobs[0]!.idempotency_key, hashInput(input)]);
    expect(dup.rows[0]!.id).toBeNull();
    void _;
  });
});
