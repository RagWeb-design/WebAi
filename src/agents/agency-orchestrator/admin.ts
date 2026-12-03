import { createHash } from "node:crypto";
import { OnboardingAdminRepository } from "@/agents/client-onboarding/repository";
import { OutreachAdminRepository } from "@/agents/outreach/repository";
import type { SenderIdentity } from "@/agents/outreach/types";
import { SalesAdminRepository } from "@/agents/sales-manager/repository";
import { BuilderReviewRepository } from "@/agents/website-builder/repository";
import type { JobStep } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import { currentVersion } from "./approvals";
import { MANUAL_DISPATCH_STEPS, can, decideRight, dispatchRefusal, relaunchRefusal } from "./policies";
import { CommandCenterRepository, isUuid, type Member } from "./repository";
import type { Actor, ApprovalDecision, ApprovalType, Permission, Role, Severity } from "./types";

export class ForbiddenError extends Error { constructor(readonly permission: Permission | string, message?: string) { super(message ?? `Droit « ${permission} » requis.`); this.name = "ForbiddenError"; } }
export class RefusalError extends Error { constructor(message: string) { super(message); this.name = "RefusalError"; } }

const sha = (v: string): string => createHash("sha256").update(v).digest("hex").slice(0, 24);
type Row = Record<string, unknown>;

/**
 * Actes HUMAINS du centre de contrôle. À utiliser UNIQUEMENT avec le client du rôle `app_admin` et une identité d'humain DÉCLARÉE dans la base :
 * ce n'est pas une authentification (voir docs/AGENCY-COMMAND-CENTER.md). Chaque acte est contrôlé deux fois : ici (message clair) et dans la base (déclencheurs).
 * Rien n'est envoyé, payé, créé ou déployé d'ici ; aucun paiement n'est confirmé (cela reste dans Ventes).
 */
export class CommandCenterAdmin extends CommandCenterRepository {
  constructor(db: SqlClient, readonly userId: string, private readonly sender: SenderIdentity = { agencyName: null, senderName: null }) { super(db); }

  async me(): Promise<Actor & { bootstrapped: boolean }> {
    const members = await this.members();
    const m = members.find((x) => x.userId === this.userId && x.active) ?? null;
    return { userId: this.userId, role: m?.role ?? null, displayName: m?.displayName ?? null, bootstrapped: members.length > 0 };
  }
  async require(permission: Permission): Promise<Actor> {
    const me = await this.me();
    if (!can(me.role, permission)) {
      await this.logEvent("security.forbidden_attempt", "permission", permission, null, { permission, role: me.role });
      throw new ForbiddenError(permission);
    }
    return me;
  }
  async logEvent(kind: string, entity: string, entityId: string | null, businessId: string | null, data: Record<string, unknown> = {}): Promise<void> {
    await this.db.query("insert into agency.cmd_events (kind, entity, entity_id, business_id, data, actor, actor_kind) values ($1, $2, $3, $4, $5::jsonb, 'x', 'system')", [kind, entity, entityId, businessId, JSON.stringify(data)]);
  }

  // ------------------------------------------------------------ équipe
  /** Premier démarrage : l'humain déclaré devient super administrateur (la base n'accepte cet amorçage que si aucun membre n'existe). */
  async bootstrap(displayName: string): Promise<void> {
    await this.db.query("insert into agency.cmd_members (user_id, display_name, role) values ($1, $2, 'super_admin')", [this.userId, displayName]);
    await this.logEvent("team.bootstrap", "member", this.userId, null, {});
  }
  async declaredAdmins(): Promise<string[]> { return (await this.db.query<Row>("select user_id from agency.admins order by created_at")).rows.map((r) => String(r["user_id"])); }
  async saveMember(m: { userId: string; displayName: string; role: Role; active: boolean }): Promise<void> {
    await this.require("team.manage");
    await this.db.query(
      "insert into agency.cmd_members (user_id, display_name, role, active) values ($1, $2, $3, $4) on conflict (user_id) do update set display_name = excluded.display_name, role = excluded.role, active = excluded.active",
      [m.userId, m.displayName, m.role, m.active]);
    await this.logEvent("team.member_saved", "member", m.userId, null, { role: m.role, active: m.active });
  }

  // ------------------------------------------------------------ tâches
  async requestDispatch(i: { step: JobStep; businessId: string; priority: number; reason: string; afterDispatchId?: string | undefined }): Promise<{ id: string; duplicate: boolean }> {
    await this.require("tasks.dispatch");
    if (!MANUAL_DISPATCH_STEPS.includes(i.step)) throw new RefusalError("Étape non planifiable depuis le centre de contrôle : elle se lance depuis son module.");
    const biz = await this.businessStatus(i.businessId);
    const refusal = dispatchRefusal({ step: i.step, businessId: i.businessId, businessStatus: biz?.status ?? null, equivalentActive: await this.equivalentActive(i.step, i.businessId), hasPrerequisite: true });
    if (refusal) throw new RefusalError(refusal);
    const requestKey = `human:${this.userId}:${i.step}:${i.businessId}:${sha(i.reason)}:${new Date().toISOString().slice(0, 10)}`;
    const r = await this.db.query<{ id: string }>(
      `insert into agency.cmd_dispatches (step, business_id, payload, priority, after_dispatch_id, request_key, requested_by_kind, requested_by, reason, expires_at)
       values ($1, $2, '{}'::jsonb, $3, $4, $5, 'human', $6, $7, now() + interval '7 days') on conflict (request_key) do nothing returning id`,
      [i.step, i.businessId, i.priority, i.afterDispatchId ?? null, requestKey, this.userId, i.reason]);
    if (r.rows[0]) { await this.logEvent("dispatch.requested", "dispatch", r.rows[0].id, i.businessId, { step: i.step, priority: i.priority }); return { id: r.rows[0].id, duplicate: false }; }
    const existing = (await this.db.query<{ id: string }>("select id from agency.cmd_dispatches where request_key = $1", [requestKey])).rows[0]!;
    return { id: existing.id, duplicate: true };
  }
  async relaunch(jobId: string, reason: string): Promise<{ id: string }> {
    await this.require("tasks.control");
    if (!isUuid(jobId)) throw new RefusalError("Identifiant invalide.");
    const job = (await this.db.query<Row>("select step, status, error_class, business_id from agency.jobs where id = $1", [jobId])).rows[0];
    if (!job) throw new RefusalError("Tâche introuvable.");
    const biz = await this.businessStatus((job["business_id"] as string | null) ?? null);
    const prior = await this.relaunchCount(jobId);
    const refusal = relaunchRefusal({ step: job["step"] as JobStep, status: String(job["status"]), errorClass: (job["error_class"] as string | null) ?? null, businessStatus: biz?.status ?? null, businessId: (job["business_id"] as string | null) ?? null,
      priorRelaunches: prior, equivalentActive: await this.equivalentActive(job["step"] as JobStep, (job["business_id"] as string | null) ?? null) });
    if (refusal) throw new RefusalError(refusal);
    try {
      const r = await this.db.query<{ id: string }>(
        `insert into agency.cmd_dispatches (step, business_id, priority, request_key, requested_by_kind, requested_by, reason, relaunch_of_job, expires_at)
         values ($1, $2, 3, $3, 'human', $4, $5, $6, now() + interval '7 days') returning id`,
        [job["step"], job["business_id"], `relaunch:${jobId}:${prior + 1}`, this.userId, reason, jobId]);
      await this.logEvent("task.relaunch_requested", "job", jobId, (job["business_id"] as string | null) ?? null, { attempt: prior + 1 });
      return { id: r.rows[0]!.id };
    } catch (e) {
      if (/cmd_dispatches_key_idx|duplicate key/i.test((e as Error).message)) throw new RefusalError("Cette relance est déjà demandée.");
      throw e;
    }
  }
  async cancelDispatch(id: string): Promise<void> {
    await this.require("tasks.control");
    await this.db.query("update agency.cmd_dispatches set status = 'cancelled' where id = $1 and status = 'pending'", [id]);
    await this.logEvent("dispatch.cancelled", "dispatch", id, null, {});
  }
  async holdJob(jobId: string, reason: string): Promise<void> {
    await this.require("tasks.control");
    await this.db.transaction(async (tx) => {
      await tx.query("insert into agency.cmd_job_holds (job_id, reason, held_by) values ($1, $2, $3)", [jobId, reason, this.userId]);
      const r = await tx.query("update agency.jobs set available_at = 'infinity' where id = $1 and status = 'queued' returning id", [jobId]);
      if (r.rows.length === 0) throw new RefusalError("Seule une tâche en file peut être suspendue.");
      await tx.query("insert into agency.cmd_events (kind, entity, entity_id, data, actor, actor_kind) values ('task.suspended', 'job', $1, $2::jsonb, 'x', 'system')", [jobId, JSON.stringify({ reason })]);
    });
  }
  async releaseJob(jobId: string): Promise<void> {
    await this.require("tasks.control");
    await this.db.transaction(async (tx) => {
      await tx.query("update agency.cmd_job_holds set released_by = $2 where job_id = $1 and released_at is null", [jobId, this.userId]);
      const r = await tx.query("update agency.jobs set available_at = now() where id = $1 and status = 'queued' and available_at = 'infinity' returning id", [jobId]);
      if (r.rows.length === 0) throw new RefusalError("Cette tâche n'est pas suspendue.");
      await tx.query("insert into agency.cmd_events (kind, entity, entity_id, data, actor, actor_kind) values ('task.resumed', 'job', $1, '{}'::jsonb, 'x', 'system')", [jobId]);
    });
  }
  async cancelJob(jobId: string, reason: string): Promise<void> {
    await this.require("tasks.control");
    await this.db.transaction(async (tx) => {
      const r = await tx.query("update agency.jobs set status = 'cancelled' where id = $1 and status in ('queued', 'failed', 'needs_human') returning id", [jobId]);
      if (r.rows.length === 0) throw new RefusalError("Annulation possible seulement pour une tâche en file, échouée ou en attente d'un humain.");
      await tx.query("update agency.cmd_job_holds set released_by = $2 where job_id = $1 and released_at is null", [jobId, this.userId]);
      await tx.query("insert into agency.cmd_events (kind, entity, entity_id, data, actor, actor_kind) values ('task.cancelled', 'job', $1, $2::jsonb, 'x', 'system')", [jobId, JSON.stringify({ reason })]);
    });
  }

  // ------------------------------------------------------------ validations
  /** Décision humaine sur la version EXACTE affichée. Refusée si l'objet a changé depuis ; l'action du module d'origine et la consignation se font dans une seule transaction. */
  async decide(i: { type: ApprovalType; objectId: string; version: string; decision: ApprovalDecision; reason?: string | undefined }): Promise<{ executed: boolean; note: string }> {
    const me = await this.require(decideRight(i.type));
    if (i.decision !== "approved" && i.decision !== "released" && (i.reason?.trim().length ?? 0) < 5) throw new RefusalError("Un motif d'au moins 5 caractères est exigé pour cette décision.");
    try {
      return await this.db.transaction(async (tx) => {
        const cur = await currentVersion(tx, i.type, i.objectId);
        if (!cur) throw new RefusalError("Objet introuvable.");
        if (cur.token !== i.version) throw new RefusalError("L'objet a changé depuis l'affichage : rechargez la page, votre décision portait sur une version périmée.");
        const reason = i.reason?.trim() || null;
        let executed = false; let note = "Consignée dans le centre de contrôle (aucune action dans le module d'origine).";
        const must = (res: { ok: true } | { ok: false; reason: string }) => { if (!res.ok) throw new RefusalError(res.reason); };
        const sales = new SalesAdminRepository(tx, this.userId);
        const approve = i.decision === "approved", refuse = i.decision === "rejected", fix = i.decision === "correction_requested";
        if (approve || refuse || fix) {
          switch (i.type) {
            case "build_review": must(await new BuilderReviewRepository(tx, this.userId).review(i.objectId, approve ? "validated" : "needs_fix", reason)); executed = true; break;
            case "outreach_message": {
              const out = new OutreachAdminRepository(tx, this.userId, this.sender);
              must(approve ? await out.validateMessage(i.objectId, reason) : await out.rejectMessage(i.objectId, fix ? `Correction demandée : ${reason}` : reason)); executed = true; break;
            }
            case "quote_version":
              if (approve) { const hash = await sales.validateVersion(i.objectId); if (hash !== i.version) throw new RefusalError("Le devis a changé pendant la validation : rien n'a été validé."); executed = true; }
              break;
            case "handoff":
              if (approve) { await sales.validateHandoff(i.objectId); executed = true; } else if (refuse) { await sales.withdrawHandoff(i.objectId); executed = true; }
              break;
            case "spec_version": {
              const projectId = String((await tx.query<Row>("select project_id from agency.onb_spec_versions where id = $1", [i.objectId])).rows[0]?.["project_id"] ?? "");
              const onb = new OnboardingAdminRepository(tx, this.userId);
              if (approve) await onb.validateSpec(projectId, i.objectId); else await onb.rejectSpec(projectId, i.objectId, reason ?? "");
              executed = true; break;
            }
          }
          note = executed ? "Appliquée dans le module d'origine." : note;
        }
        await tx.query(
          "insert into agency.cmd_approval_decisions (object_type, object_id, object_version, decision, reason, decided_by, actor_role, executed, result_note) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
          [i.type, i.objectId, i.version, i.decision, reason, this.userId, me.role ?? "unknown", executed, note]);
        await tx.query("insert into agency.cmd_events (kind, entity, entity_id, business_id, data, actor, actor_kind) values ('approval.decided', $1, $2, $3, $4::jsonb, 'x', 'system')", [i.type, i.objectId, cur.businessId, JSON.stringify({ decision: i.decision, executed })]);
        return { executed, note };
      });
    } catch (e) {
      await this.logEvent("approval.refused", i.type, i.objectId, null, { decision: i.decision, reason: (e as Error).message.slice(0, 300) }).catch(() => undefined);
      throw e;
    }
  }

  // ------------------------------------------------------------ incidents
  async openIncident(i: { title: string; detail?: string | undefined; severity: Severity; step?: JobStep | undefined }): Promise<string> {
    await this.require("incidents.manage");
    const r = await this.db.query<{ id: string }>(
      "insert into agency.cmd_incidents (fingerprint, source, severity, title, detail, step, created_by_kind) values ($1, 'manual', $2, $3, $4, $5, 'human') returning id",
      [`manual:${sha(`${this.userId}:${i.title}:${Date.now()}`)}`, i.severity, i.title, i.detail ?? null, i.step ?? null]);
    return r.rows[0]!.id;
  }
  async acknowledge(id: string): Promise<void> { await this.require("incidents.manage"); await this.db.query("update agency.cmd_incidents set status = 'acknowledged' where id = $1", [id]); }
  async assign(id: string, assignee: string | null): Promise<void> { await this.require("incidents.manage"); await this.db.query("update agency.cmd_incidents set assigned_to = $2 where id = $1", [id, assignee]); }
  async resolve(id: string, note: string): Promise<void> { await this.require("incidents.manage"); await this.db.query("update agency.cmd_incidents set status = 'resolved', resolution_note = $2 where id = $1", [id, note]); }
  async reopen(id: string): Promise<void> { await this.require("incidents.manage"); await this.db.query("update agency.cmd_incidents set status = 'open' where id = $1", [id]); }
  async comment(id: string, body: string): Promise<void> { await this.require("incidents.manage"); await this.db.query("insert into agency.cmd_incident_log (incident_id, kind, body, actor) values ($1, 'comment', $2, 'x')", [id, body]); }

  // ------------------------------------------------------------ notifications
  async markRead(ids: string[] | "all"): Promise<void> {
    await this.require("notifications.view");
    const me = await this.me();
    const list = ids === "all" ? (await this.notifications(this.userId, me.role, 200)).filter((n) => !n.read).map((n) => n.id) : ids.filter(isUuid);
    for (const id of list) await this.db.query("insert into agency.cmd_notification_reads (notification_id, user_id) values ($1, $2) on conflict do nothing", [id, this.userId]);
  }
  async currentMember(): Promise<Member | null> { return this.member(this.userId); }
}
