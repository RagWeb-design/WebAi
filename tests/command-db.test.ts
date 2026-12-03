import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROLE_PERMISSIONS } from "@/agents/agency-orchestrator/policies";
import { PERMISSIONS, ROLES } from "@/agents/agency-orchestrator/types";
import { errorOf, newTestDb, roleClient, type TestDb } from "./helpers/db";
import { addMember, biz, bootstrapSuper, cmdAdmin, enqueueRaw, prospecting, runJob } from "./helpers/command";

let db: TestDb;
beforeAll(async () => { db = await newTestDb(); });
afterAll(async () => { await db.close(); });

describe("Command Center : structure de la base", () => {
  it("toutes les tables cmd_* ont la RLS active", async () => {
    const r = await db.query<{ t: string; rls: boolean }>("select c.relname t, c.relrowsecurity rls from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'agency' and c.relkind = 'r' and c.relname like 'cmd\\_%'");
    expect(r.rows.length).toBeGreaterThanOrEqual(11);
    expect(r.rows.filter((x) => !x.rls)).toEqual([]);
  });
  it("la matrice des droits SQL est identique à celle du code, rôle par rôle", async () => {
    const rows = (await db.query<{ role: string; permission: string }>("select role, permission from agency.cmd_role_permissions")).rows;
    for (const role of ROLES) {
      const sql = rows.filter((r) => r.role === role).map((r) => r.permission).sort();
      expect(sql, role).toEqual([...ROLE_PERMISSIONS[role]].sort());
    }
    expect(new Set(rows.map((r) => r.permission))).toEqual(new Set(PERMISSIONS));
  });
  it("aucun rôle autre que super administrateur ne gère l'équipe ; seuls les rôles prévus confirment un paiement", () => {
    expect(ROLES.filter((r) => ROLE_PERMISSIONS[r].includes("team.manage"))).toEqual(["super_admin"]);
    expect(ROLES.filter((r) => ROLE_PERMISSIONS[r].includes("finance.view")).sort()).toEqual(["admin", "sales_manager", "super_admin"]);
    expect(ROLES.filter((r) => ROLE_PERMISSIONS[r].includes("finance.confirm")).sort()).toEqual(["admin", "sales_manager", "super_admin"]);
    expect(ROLE_PERMISSIONS.observer.some((p) => /decide|manage|control|dispatch|confirm|export/.test(p))).toBe(false);
  });
});

describe("Command Center : membres et rôles", () => {
  it("amorçage : un agent ne peut pas s'inscrire ; l'humain déclaré ne s'inscrit que lui-même, et en super administrateur", async () => {
    const fresh = await newTestDb();
    try {
      expect(await errorOf(() => prospecting(fresh).query("insert into agency.cmd_members (user_id, display_name, role) values ($1, 'Agent', 'super_admin')", [fresh.adminId]))).toBeTruthy();
      const admin = roleClient(fresh, "app_admin", { adminUserId: fresh.adminId });
      expect(await errorOf(() => admin.query("insert into agency.cmd_members (user_id, display_name, role) values ($1, 'Moi', 'admin')", [fresh.adminId]))).toMatch(/Amorçage/);
      const other = randomUUID(); await fresh.query("insert into agency.admins (user_id) values ($1)", [other]);
      expect(await errorOf(() => admin.query("insert into agency.cmd_members (user_id, display_name, role) values ($1, 'Autre', 'super_admin')", [other]))).toMatch(/Amorçage/);
      await cmdAdmin(fresh).bootstrap("Fondateur");
      // le tableau n'est plus vide : un second humain déclaré ne peut plus s'amorcer
      expect(await errorOf(() => cmdAdmin(fresh, other).bootstrap("Intrus"))).toMatch(/team\.manage/);
    } finally { await fresh.close(); }
  });
  it("super administrateur amorcé ; les autres rôles n'ont pas accès à la gestion de l'équipe", async () => {
    const sup = await bootstrapSuper(db);
    expect((await sup.me()).role).toBe("super_admin");
    const obs = await addMember(db, "observer");
    await expect(obs.saveMember({ userId: randomUUID(), displayName: "Pirate", role: "super_admin", active: true })).rejects.toThrow(/team\.manage/);
    expect(await errorOf(() => roleClient(db, "app_admin", { adminUserId: obs.userId }).query("insert into agency.cmd_members (user_id, display_name, role) values ($1, 'Pirate', 'super_admin')", [obs.userId]))).toMatch(/team\.manage|déjà|duplicate/i);
  });
  it("le dernier super administrateur actif ne peut être ni rétrogradé ni désactivé ; aucun membre n'est supprimé", async () => {
    const sup = cmdAdmin(db);
    await expect(sup.saveMember({ userId: db.adminId, displayName: "Admin", role: "admin", active: true })).rejects.toThrow(/dernier super administrateur/);
    await expect(sup.saveMember({ userId: db.adminId, displayName: "Admin", role: "super_admin", active: false })).rejects.toThrow(/dernier super administrateur/);
    expect(await errorOf(() => roleClient(db, "app_admin", { adminUserId: db.adminId }).query("delete from agency.cmd_members where user_id = $1", [db.adminId]))).toBeTruthy();
  });
  it("un membre désactivé perd tous ses droits", async () => {
    const m = await addMember(db, "tech_manager");
    expect((await m.me()).role).toBe("tech_manager");
    await cmdAdmin(db).saveMember({ userId: m.userId, displayName: "Désactivé", role: "tech_manager", active: false });
    expect((await m.me()).role).toBeNull();
    await expect(m.relaunch(randomUUID(), "motif valable")).rejects.toThrow(/tasks\.control/);
  });
});

describe("Command Center : historiques en ajout seul, traces jamais supprimées", () => {
  it("cmd_events : insertion tracée avec l'auteur réel, aucune modification ni suppression, même par le propriétaire", async () => {
    await cmdAdmin(db).logEvent("test.event", "test", "x", null, { a: 1 });
    const e = (await db.query<{ id: number; actor: string; actor_kind: string }>("select id, actor, actor_kind from agency.cmd_events where kind = 'test.event'")).rows[0]!;
    expect(e.actor_kind).toBe("human");
    expect(e.actor).toContain(db.adminId);
    expect(await errorOf(() => db.query("update agency.cmd_events set kind = 'x' where id = $1", [e.id]))).toMatch(/ajout seul/);
    expect(await errorOf(() => db.query("delete from agency.cmd_events where id = $1", [e.id]))).toMatch(/ajout seul/);
  });
  it("un agent ne peut pas se faire passer pour un humain dans l'historique", async () => {
    await prospecting(db).query("insert into agency.cmd_events (kind, entity, actor, actor_kind) values ('t.agent', 'x', 'human:fake', 'human')");
    const e = (await db.query<{ actor_kind: string; actor: string }>("select actor_kind, actor from agency.cmd_events where kind = 't.agent'")).rows[0]!;
    expect(e.actor_kind).toBe("orchestrator");
    expect(e.actor).not.toBe("human:fake");
  });
});

describe("Command Center : tentatives d'exécution (cmd_job_runs) alimentées par la file existante", () => {
  it("une tâche réussie laisse une tentative terminée avec une durée ; une tâche en échec garde l'erreur", async () => {
    const b = await biz(db, "Durée SARL");
    const id1 = (await enqueueRaw(db, "audit", b))!;
    await runJob(db, id1, "done");
    const r1 = (await db.query<{ outcome: string; attempt: number; finished_at: string | null }>("select outcome, attempt, finished_at from agency.cmd_job_runs where job_id = $1", [id1])).rows;
    expect(r1).toHaveLength(1); expect(r1[0]!.outcome).toBe("done"); expect(r1[0]!.finished_at).not.toBeNull();
    const id2 = (await enqueueRaw(db, "research", b))!;
    await runJob(db, id2, "transient", "Délai réseau dépassé");
    await runJob(db, id2, "done");
    const r2 = (await db.query<{ outcome: string; attempt: number; error: string | null }>("select outcome, attempt, error from agency.cmd_job_runs where job_id = $1 order by attempt", [id2])).rows;
    expect(r2.map((r) => r.outcome)).toEqual(["retry", "done"]);
    expect(r2[0]!.error).toBe("Délai réseau dépassé");   // l'échec reste visible malgré le succès suivant
    expect(r2[1]!.error).toBeNull();
  });
  it("une tentative terminée est figée ; aucune suppression", async () => {
    const run = (await db.query<{ id: string }>("select id from agency.cmd_job_runs limit 1")).rows[0]!;
    expect(await errorOf(() => db.query("update agency.cmd_job_runs set outcome = 'done', error = null where id = $1", [run.id]))).toMatch(/figée/);
    expect(await errorOf(() => db.query("delete from agency.cmd_job_runs where id = $1", [run.id]))).toMatch(/jamais supprimées/);
  });
  it("une exécution interrompue (bail expiré) est tracée « expirée »", async () => {
    const b = await biz(db, "Bail SARL");
    const id = (await enqueueRaw(db, "audit", b))!;
    await prospecting(db).query("select * from agency.claim_job(array['audit'], 'w-crash', interval '1 millisecond')");
    await db.query("select pg_sleep(0.05)");
    const n = (await prospecting(db).query<{ n: number }>("select agency.requeue_expired_jobs() n")).rows[0]!.n;
    expect(n).toBeGreaterThanOrEqual(1);
    const r = (await db.query<{ outcome: string }>("select outcome from agency.cmd_job_runs where job_id = $1", [id])).rows;
    expect(r.map((x) => x.outcome)).toEqual(["expired"]);
  });
  it("un humain n'écrit jamais dans le journal des tentatives", async () => {
    expect(await errorOf(() => roleClient(db, "app_admin", { adminUserId: db.adminId }).query("insert into agency.cmd_job_runs (job_id, step, attempt) values ($1, 'audit', 1)", [randomUUID()]))).toBeTruthy();
  });
});
