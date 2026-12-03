import { validateDossier } from "@/agents/business-research/dossier";
import type { SqlClient } from "@/db/sql";
import { canOutreachTransition, statusAfterDrafting } from "./rules";
import { checkMessage, validationBlockers } from "./validation";
import {
  type AuditInput, type Channel, type CheckReport, type ContactInput, type DemoInput, type Draft, type DossierInput, type FactInput, type FindingInput, type Grounding, type Kind, type MessageStatus,
  type OutreachContext, type OutreachStatus, type PriorMessage, type SenderIdentity, type Variant,
} from "./types";

/**
 * Accès aux données de l'Outreach.
 *  - OutreachRepository (rôle `app_prospecting`, l'AGENT) : lire, préparer des brouillons « en attente de validation », les remplacer, proposer les relances, consigner
 *    l'audit. Il ne peut ni valider, ni rejeter, ni modifier un texte, ni déclarer un envoi, ni enregistrer une réponse, un refus ou une opposition.
 *  - OutreachAdminRepository (rôle `app_admin` + identité d'un humain déclaré) : tous les actes humains, chacun consigné.
 * Aucun envoi, aucun compte externe, aucun accès aux paiements, déploiements ni à la production.
 */

const iso = (v: unknown): string => new Date(v as string | number | Date).toISOString();
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const UUID = /^[0-9a-f-]{36}$/i;

export interface MessageRow {
  id: string;
  businessId: string;
  campaignId: string;
  channel: Channel;
  kind: Kind;
  variant: Variant;
  variantGroup: string;
  followupId: string | null;
  recipientKind: "contact" | "business_phone" | "none";
  recipientContactId: string | null;
  subject: string | null;
  body: string;
  status: MessageStatus;
  grounding: Record<string, unknown>;
  checks: CheckReport;
  generatorVersion: string;
  editedByHuman: boolean;
  reviewNote: string | null;
  validatedAt: string | null;
  rejectedAt: string | null;
  sentAt: string | null;
  sentNote: string | null;
  createdAt: string;
}

export interface FollowupRow {
  id: string;
  businessId: string;
  sequenceNo: number;
  dueAt: string;
  status: "scheduled" | "proposed" | "drafted" | "done" | "cancelled";
  messageId: string | null;
  cancelReason: string | null;
}

export interface AuditRow {
  id: string;
  actorKind: "human" | "agent" | "system";
  actorId: string | null;
  action: string;
  detail: Record<string, unknown>;
  messageId: string | null;
  createdAt: string;
}

export interface CommunicationRow {
  id: string;
  direction: "outbound" | "inbound";
  channel: Channel;
  summary: string;
  occurredAt: string;
  messageId: string | null;
}

export interface RevisionRow { revision: number; subject: string | null; body: string; authorKind: "agent" | "human"; authorId: string | null; createdAt: string }
export interface ValidationRow { decision: "validated" | "rejected"; decidedBy: string; decidedAt: string; note: string | null; bodyHash: string; messageId: string }

const mapMessage = (r: Record<string, unknown>): MessageRow => ({
  id: r["id"] as string, businessId: r["business_id"] as string, campaignId: r["campaign_id"] as string, channel: r["channel"] as Channel, kind: r["kind"] as Kind, variant: r["variant"] as Variant,
  variantGroup: r["variant_group"] as string, followupId: (r["followup_id"] as string | null) ?? null, recipientKind: r["recipient_kind"] as MessageRow["recipientKind"],
  recipientContactId: (r["recipient_contact_id"] as string | null) ?? null, subject: (r["subject"] as string | null) ?? null, body: r["body"] as string, status: r["status"] as MessageStatus,
  grounding: r["grounding"] as Record<string, unknown>, checks: r["checks"] as CheckReport, generatorVersion: r["generator_version"] as string, editedByHuman: r["edited_by_human"] as boolean,
  reviewNote: (r["review_note"] as string | null) ?? null, validatedAt: isoOrNull(r["validated_at"]), rejectedAt: isoOrNull(r["rejected_at"]), sentAt: isoOrNull(r["sent_at"]),
  sentNote: (r["sent_note"] as string | null) ?? null, createdAt: iso(r["created_at"]),
});

export class OutreachRepository {
  constructor(protected readonly db: SqlClient) {}

  /** Motif de blocage de la base (liste de suppression, exclusion, refus, opposition, relance sans premier envoi…) ou null. */
  async blockedReason(businessId: string, kind: Kind): Promise<string | null> {
    return (await this.db.query<{ r: string | null }>("select agency.outreach_contact_blocked($1::uuid, $2) as r", [businessId, kind])).rows[0]!.r;
  }

  async ensureProspect(businessId: string): Promise<{ status: OutreachStatus; campaignId: string }> {
    const camp = (await this.db.query<{ id: string }>("select id from agency.outreach_campaigns where status = 'active' order by created_at limit 1")).rows[0];
    if (!camp) throw new Error("Aucune campagne d'approche active.");
    await this.db.query("insert into agency.outreach_prospects (business_id, campaign_id) values ($1, $2) on conflict (business_id) do nothing", [businessId, camp.id]);
    const r = (await this.db.query<{ status: OutreachStatus; campaign_id: string }>("select status, campaign_id from agency.outreach_prospects where business_id = $1", [businessId])).rows[0]!;
    return { status: r.status, campaignId: r.campaign_id };
  }

  /** Rassemble ce que les agents précédents ont établi. Rien n'est complété : l'absent reste absent. */
  async loadContext(businessId: string, kind: Kind, sender: SenderIdentity): Promise<OutreachContext | null> {
    if (!UUID.test(businessId)) return null;
    const b = (await this.db.query<{ id: string; name: string; city: string | null; sector: string; status: string; website_url: string | null; website_domain: string | null; phone_e164: string | null; source: string }>(
      "select id, name, city, sector, status, website_url, website_domain, phone_e164, source from agency.businesses where id = $1", [businessId])).rows[0];
    if (!b) return null;
    const pr = (await this.db.query<{ status: OutreachStatus; campaign_id: string; max_followups: number; delays: number[] }>(
      `select p.status, p.campaign_id, c.max_followups, c.followup_delays_days as delays from agency.outreach_prospects p join agency.outreach_campaigns c on c.id = p.campaign_id where p.business_id = $1`, [businessId])).rows[0];
    const camp = pr ?? (await this.db.query<{ campaign_id: string; max_followups: number; delays: number[] }>("select id as campaign_id, max_followups, followup_delays_days as delays from agency.outreach_campaigns where status = 'active' order by created_at limit 1")).rows[0];
    if (!camp) return null;
    const contacts = (await this.db.query<{ id: string; channel: ContactInput["channel"]; value: string; is_public_professional: boolean; opted_out_at: unknown }>(
      "select id, channel, value, is_public_professional, opted_out_at from agency.contacts where business_id = $1 order by created_at, id", [businessId])).rows
      .map((c): ContactInput => ({ id: c.id, channel: c.channel, value: c.value, isPublicProfessional: c.is_public_professional, optedOut: c.opted_out_at !== null }));
    const prior = (await this.db.query<{ id: string; kind: Kind; channel: Channel; status: MessageStatus; sent_at: unknown }>(
      "select id, kind, channel, status, sent_at from agency.outreach_messages where business_id = $1 order by created_at, id", [businessId])).rows
      .map((m): PriorMessage => ({ id: m.id, kind: m.kind, channel: m.channel, status: m.status, sentAt: isoOrNull(m.sent_at) }));
    return {
      prospect: { id: b.id, name: b.name, city: b.city, sector: b.sector, status: b.status, websiteUrl: b.website_url, websiteDomain: b.website_domain, phoneE164: b.phone_e164, source: b.source },
      audit: await this.latestAudit(businessId), dossier: await this.latestDossier(businessId), demo: await this.demo(businessId), contacts,
      outreachStatus: pr?.status ?? "new", blockedReason: await this.blockedReason(businessId, kind), priorMessages: prior,
      followupsSent: prior.filter((m) => m.kind === "follow_up" && m.status === "sent_manually").length,
      campaign: { id: camp.campaign_id, maxFollowups: Number(camp.max_followups), delaysDays: camp.delays.map(Number), language: "fr" }, sender,
    };
  }

  private async latestAudit(businessId: string): Promise<AuditInput | null> {
    const a = (await this.db.query<{ id: string; classification: string; overall_score: number | null; problems: Partial<FindingInput>[]; tech: { snapshot?: unknown } }>(
      "select id, classification, overall_score, problems, tech from agency.audits where business_id = $1 and classification is not null order by fetched_at desc, id limit 1", [businessId])).rows[0];
    if (!a) return null;
    const findings = (a.problems ?? []).filter((p) => typeof p.id === "string" && typeof p.title === "string").map((p): FindingInput => ({
      id: p.id!, category: p.category ?? "", severity: (p.severity as FindingInput["severity"]) ?? "info", confidence: (p.confidence as FindingInput["confidence"]) ?? "low",
      title: p.title!, evidence: p.evidence ?? "", recommendation: p.recommendation ?? "",
    }));
    return { auditId: a.id, classification: a.classification, overallScore: a.overall_score, transportUnverified: a.tech?.snapshot !== undefined, findings };
  }

  private async latestDossier(businessId: string): Promise<DossierInput | null> {
    const r = (await this.db.query<{ id: string; dossier: unknown }>("select id, dossier from agency.research_dossiers where business_id = $1 order by created_at desc, id limit 1", [businessId])).rows[0];
    if (!r) return null;
    let d;
    try {
      d = validateDossier(r.dossier); // un dossier altéré ou d'une version inconnue n'est jamais consommé
    } catch {
      return null;
    }
    const official = new Set(d.sources.filter((s) => s.kind === "official_website").map((s) => s.ref));
    const facts = d.facts.map((f): FactInput => ({
      id: f.id, key: f.key, value: f.value, status: f.status, selfDeclared: f.selfDeclared, conflict: f.conflict, fromOfficialWebsite: f.evidence.some((e) => official.has(e.sourceRef)),
    }));
    return { dossierId: r.id, completeness: d.completeness.score, facts, conflictKeys: d.conflicts.map((c) => c.key) };
  }

  private async demo(businessId: string): Promise<DemoInput | null> {
    const b = (await this.db.query<{ id: string; version: number; review_status: string; latest: number; active: boolean }>(
      `select b.id, b.version, b.review_status,
              (select max(x.version) from agency.site_builds x where x.business_id = b.business_id) as latest,
              exists (select 1 from agency.demo_publications p join agency.demo_shares s on s.id = p.share_id
                       where p.site_build_id = b.id and p.channel = 'zip' and p.status = 'active' and p.expires_at > now() and s.status = 'authorized' and s.expires_at > now()) as active
         from agency.site_builds b where b.business_id = $1 order by b.version desc limit 1`, [businessId])).rows[0];
    if (!b) return null;
    return { buildId: b.id, version: b.version, validated: b.review_status === "validated" && b.version === Number(b.latest), exportActive: b.active };
  }

  async audit(e: { businessId: string | null; messageId?: string | null; followupId?: string | null; actor: "agent" | "system"; action: string; detail?: Record<string, unknown> }, db: SqlClient = this.db): Promise<void> {
    await db.query("insert into agency.outreach_audit (business_id, message_id, followup_id, actor_kind, action, detail) values ($1, $2, $3, $4, $5, $6::jsonb)", [e.businessId, e.messageId ?? null, e.followupId ?? null, e.actor, e.action, JSON.stringify(e.detail ?? {})]);
    await db.query("select agency.log_event($1, $2::uuid, $3::jsonb)", [`outreach.${e.action}`, e.businessId, JSON.stringify(e.detail ?? {})]);
  }

  /**
   * Enregistre les brouillons (idempotent : mêmes entrées = même empreinte = rien de nouveau), remplace les brouillons en attente d'un même objet, et met le prospect
   * « en attente de validation ». La base refuse tout brouillon pour un prospect exclu, désinscrit, refusé ou en opposition.
   */
  async saveDrafts(p: { businessId: string; campaignId: string; drafts: Draft[]; jobId: string | null; followupId: string | null }): Promise<{ created: string[]; existing: number; superseded: number }> {
    return this.db.transaction(async (tx) => {
      const created: string[] = [];
      let existing = 0, superseded = 0;
      const groups = new Map<string, string>();
      for (const d of p.drafts) {
        const gkey = `${d.kind}`;
        if (!groups.has(gkey)) groups.set(gkey, (await tx.query<{ g: string }>("select gen_random_uuid() as g")).rows[0]!.g);
        const ins = await tx.query<{ id: string }>(
          `insert into agency.outreach_messages (business_id, campaign_id, channel, kind, variant, variant_group, followup_id, recipient_kind, recipient_contact_id, subject, body, body_hash, language,
              grounding, checks, generator_version, source_hash, job_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, repeat('0', 64), 'fr', $12::jsonb, $13::jsonb, $14, $15, $16)
           on conflict (business_id, channel, kind, variant, source_hash) do nothing returning id`,
          [p.businessId, p.campaignId, d.channel, d.kind, d.variant, groups.get(gkey), p.followupId, d.recipient.kind, d.recipient.contactId, d.subject, d.body, JSON.stringify(d.grounding), JSON.stringify(d.checks), d.generatorVersion, d.sourceHash, p.jobId],
        );
        const id = ins.rows[0]?.id;
        if (!id) { existing++; continue; }
        created.push(id);
        const old = await tx.query<{ id: string }>(
          "update agency.outreach_messages set status = 'superseded' where business_id = $1 and channel = $2 and kind = $3 and variant = $4 and status = 'pending_validation' and id <> $5 returning id",
          [p.businessId, d.channel, d.kind, d.variant, id]);
        superseded += old.rows.length;
      }
      if (created.length > 0) {
        const cur = (await tx.query<{ status: OutreachStatus }>("select status from agency.outreach_prospects where business_id = $1", [p.businessId])).rows[0]?.status;
        const target = cur ? statusAfterDrafting(cur) : null;
        if (cur && target && canOutreachTransition(cur, target, "agent").ok) await tx.query("update agency.outreach_prospects set status = $2 where business_id = $1", [p.businessId, target]);
        if (p.followupId) await tx.query("update agency.outreach_followups set status = 'drafted', message_id = $2 where id = $1 and status in ('scheduled', 'proposed')", [p.followupId, created[0]]);
      }
      return { created, existing, superseded };
    });
  }

  async dueFollowups(now: Date, limit: number): Promise<{ id: string; businessId: string; sequenceNo: number }[]> {
    return (await this.db.query<{ id: string; business_id: string; sequence_no: number }>(
      `select f.id, f.business_id, f.sequence_no from agency.outreach_followups f
         join agency.outreach_prospects p on p.business_id = f.business_id
         join agency.outreach_campaigns c on c.id = f.campaign_id
        where f.status in ('scheduled', 'proposed') and f.due_at <= $1 and p.status in ('sent_manually', 'to_follow_up') and c.status = 'active'
        order by f.due_at, f.id limit $2`, [now.toISOString(), limit])).rows.map((r) => ({ id: r.id, businessId: r.business_id, sequenceNo: r.sequence_no }));
  }

  async proposeFollowup(id: string, businessId: string): Promise<void> {
    await this.db.query("update agency.outreach_followups set status = 'proposed' where id = $1 and status = 'scheduled'", [id]);
    const cur = (await this.db.query<{ status: OutreachStatus }>("select status from agency.outreach_prospects where business_id = $1", [businessId])).rows[0]?.status;
    if (cur === "sent_manually") await this.db.query("update agency.outreach_prospects set status = 'to_follow_up' where business_id = $1", [businessId]);
  }

  // ---------- lecture (tableau de bord) ----------
  async messages(businessId: string): Promise<MessageRow[]> {
    return (await this.db.query<Record<string, unknown>>("select * from agency.outreach_messages where business_id = $1 order by created_at desc, id", [businessId])).rows.map(mapMessage);
  }
  async message(id: string): Promise<MessageRow | null> {
    if (!UUID.test(id)) return null;
    const r = (await this.db.query<Record<string, unknown>>("select * from agency.outreach_messages where id = $1", [id])).rows[0];
    return r ? mapMessage(r) : null;
  }
  async followups(businessId: string): Promise<FollowupRow[]> {
    return (await this.db.query<Record<string, unknown>>("select * from agency.outreach_followups where business_id = $1 order by sequence_no", [businessId])).rows.map((r) => ({
      id: r["id"] as string, businessId: r["business_id"] as string, sequenceNo: Number(r["sequence_no"]), dueAt: iso(r["due_at"]), status: r["status"] as FollowupRow["status"], messageId: (r["message_id"] as string | null) ?? null, cancelReason: (r["cancel_reason"] as string | null) ?? null,
    }));
  }
  async auditLog(businessId: string): Promise<AuditRow[]> {
    return (await this.db.query<Record<string, unknown>>("select * from agency.outreach_audit where business_id = $1 order by created_at, id", [businessId])).rows.map((r) => ({
      id: r["id"] as string, actorKind: r["actor_kind"] as AuditRow["actorKind"], actorId: (r["actor_id"] as string | null) ?? null, action: r["action"] as string, detail: (r["detail"] as Record<string, unknown>) ?? {}, messageId: (r["message_id"] as string | null) ?? null, createdAt: iso(r["created_at"]),
    }));
  }
  async communications(businessId: string): Promise<CommunicationRow[]> {
    return (await this.db.query<Record<string, unknown>>("select * from agency.outreach_communications where business_id = $1 order by occurred_at, id", [businessId])).rows.map((r) => ({
      id: r["id"] as string, direction: r["direction"] as CommunicationRow["direction"], channel: r["channel"] as Channel, summary: r["summary"] as string, occurredAt: iso(r["occurred_at"]), messageId: (r["message_id"] as string | null) ?? null,
    }));
  }
  async revisions(messageId: string): Promise<RevisionRow[]> {
    return (await this.db.query<Record<string, unknown>>("select * from agency.outreach_message_revisions where message_id = $1 order by revision", [messageId])).rows.map((r) => ({
      revision: Number(r["revision"]), subject: (r["subject"] as string | null) ?? null, body: r["body"] as string, authorKind: r["author_kind"] as RevisionRow["authorKind"], authorId: (r["author_id"] as string | null) ?? null, createdAt: iso(r["created_at"]),
    }));
  }
  async validations(businessId: string): Promise<ValidationRow[]> {
    return (await this.db.query<Record<string, unknown>>("select v.* from agency.outreach_validations v join agency.outreach_messages m on m.id = v.message_id where m.business_id = $1 order by v.decided_at, v.id", [businessId])).rows.map((r) => ({
      decision: r["decision"] as ValidationRow["decision"], decidedBy: r["decided_by"] as string, decidedAt: iso(r["decided_at"]), note: (r["note"] as string | null) ?? null, bodyHash: (r["body_hash"] as string).trim(), messageId: r["message_id"] as string,
    }));
  }
}

export type AdminResult = { ok: true; id?: string } | { ok: false; reason: string };


/**
 * Actes HUMAINS : modifier un texte, valider, rejeter, déclarer « envoyé manuellement », enregistrer une réponse, décider d'un refus, d'une opposition ou d'une conversion,
 * annuler une relance, régler les délais. À utiliser UNIQUEMENT avec le client du rôle `app_admin` et une identité d'humain déclarée : la base refuse tout autre appelant.
 * « Envoyé manuellement » est la déclaration d'un humain qui a envoyé le message LUI-MÊME, hors de la plateforme : rien n'est envoyé d'ici.
 */
export class OutreachAdminRepository extends OutreachRepository {
  constructor(db: SqlClient, private readonly adminUserId: string, private readonly sender: SenderIdentity) {
    super(db);
  }

  private async humanAudit(db: SqlClient, e: { businessId: string; messageId?: string | null; followupId?: string | null; action: string; detail?: Record<string, unknown> }): Promise<void> {
    await db.query("insert into agency.outreach_audit (business_id, message_id, followup_id, actor_kind, actor_id, action, detail) values ($1, $2, $3, 'human', $4, $5, $6::jsonb)", [e.businessId, e.messageId ?? null, e.followupId ?? null, this.adminUserId, e.action, JSON.stringify(e.detail ?? {})]);
    await db.query("select agency.log_event($1, $2::uuid, $3::jsonb)", [`outreach.${e.action}`, e.businessId, JSON.stringify({ by: this.adminUserId, ...(e.detail ?? {}) })]);
  }

  private async setProspectStatus(tx: SqlClient, businessId: string, to: OutreachStatus): Promise<boolean> {
    await tx.query("insert into agency.outreach_prospects (business_id, campaign_id) select $1, id from agency.outreach_campaigns where status = 'active' order by created_at limit 1 on conflict (business_id) do nothing", [businessId]);
    const cur = (await tx.query<{ status: OutreachStatus }>("select status from agency.outreach_prospects where business_id = $1 for update", [businessId])).rows[0]?.status;
    if (!cur || !canOutreachTransition(cur, to, "human").ok) return false;
    await tx.query("update agency.outreach_prospects set status = $2 where business_id = $1", [businessId, to]);
    return true;
  }

  /** Modifie le texte : révision conservée, validation invalidée, règles revérifiées (un texte hors règles reste modifiable mais ne pourra pas être validé). */
  async editMessage(messageId: string, e: { subject: string | null; body: string }, note: string | null): Promise<AdminResult> {
    try {
      return await this.db.transaction(async (tx) => {
        const m = (await tx.query<Record<string, unknown>>("select * from agency.outreach_messages where id = $1 for update", [messageId])).rows[0];
        if (!m) return { ok: false as const, reason: "Message introuvable." };
        const row = mapMessage(m);
        if (row.status === "sent_manually" || row.status === "superseded") return { ok: false as const, reason: "Un message envoyé ou remplacé ne se modifie plus." };
        const body = e.body.replace(/\r\n/g, "\n").trim();
        const subject = row.channel === "email" ? (e.subject ?? "").trim() : null;
        if (body === "") return { ok: false as const, reason: "Le message est vide." };
        if (body === row.body && subject === row.subject) return { ok: false as const, reason: "Aucune modification." };
        const c = await new OutreachRepository(tx).loadContext(row.businessId, row.kind, this.sender);
        if (!c) return { ok: false as const, reason: "Prospect introuvable." };
        const report = checkMessage({ channel: row.channel, kind: row.kind, subject, body }, c, row.grounding as unknown as Grounding);
        await tx.query("update agency.outreach_messages set subject = $2, body = $3, checks = $4::jsonb, review_note = $5 where id = $1", [messageId, subject, body, JSON.stringify(report), note?.trim().slice(0, 1000) || null]);
        await this.setProspectStatus(tx, row.businessId, "awaiting_validation");
        await this.humanAudit(tx, { businessId: row.businessId, messageId, action: "message_edited", detail: { checksOk: report.ok, blocking: report.blocking.map((b) => b.code), placeholders: report.placeholders } });
        return { ok: true as const };
      });
    } catch (err) {
      return { ok: false, reason: (err as Error).message };
    }
  }

  /** Validation : seul un humain, sur un texte conforme aux règles et sans emplacement non renseigné, pour un prospect encore contactable. Les autres variantes du canal sont remplacées. */
  async validateMessage(messageId: string, note: string | null): Promise<AdminResult> {
    try {
      return await this.db.transaction(async (tx) => {
        const m = (await tx.query<Record<string, unknown>>("select * from agency.outreach_messages where id = $1 for update", [messageId])).rows[0];
        if (!m) return { ok: false as const, reason: "Message introuvable." };
        const row = mapMessage(m);
        if (row.status !== "pending_validation") return { ok: false as const, reason: "Seul un message en attente de validation peut être validé." };
        const c = await new OutreachRepository(tx).loadContext(row.businessId, row.kind, this.sender);
        if (!c) return { ok: false as const, reason: "Prospect introuvable." };
        if (c.blockedReason) return { ok: false as const, reason: `Validation impossible : ${c.blockedReason}.` };
        const report = checkMessage({ channel: row.channel, kind: row.kind, subject: row.subject, body: row.body }, c, row.grounding as unknown as Grounding);
        const blockers = validationBlockers(report);
        if (blockers.length > 0) return { ok: false as const, reason: `Validation impossible : ${blockers.join(" ; ")}` };
        await tx.query("update agency.outreach_messages set status = 'validated', validated_by = $2, checks = $3::jsonb, review_note = $4 where id = $1", [messageId, this.adminUserId, JSON.stringify(report), note?.trim().slice(0, 1000) || null]);
        await tx.query("update agency.outreach_messages set status = 'superseded' where business_id = $1 and channel = $2 and kind = $3 and id <> $4 and status in ('pending_validation', 'validated')", [row.businessId, row.channel, row.kind, messageId]);
        if (row.kind !== "refusal_reply") await this.setProspectStatus(tx, row.businessId, "validated");
        await this.humanAudit(tx, { businessId: row.businessId, messageId, action: "message_validated", detail: { channel: row.channel, kind: row.kind, variant: row.variant, warnings: report.warnings.map((w) => w.code) } });
        return { ok: true as const };
      });
    } catch (err) {
      return { ok: false, reason: (err as Error).message };
    }
  }

  async rejectMessage(messageId: string, reason: string | null): Promise<AdminResult> {
    try {
      return await this.db.transaction(async (tx) => {
        const m = (await tx.query<Record<string, unknown>>("select * from agency.outreach_messages where id = $1 for update", [messageId])).rows[0];
        if (!m) return { ok: false as const, reason: "Message introuvable." };
        const row = mapMessage(m);
        if (row.status !== "pending_validation" && row.status !== "validated") return { ok: false as const, reason: "Seul un message en attente ou validé peut être rejeté." };
        await tx.query("update agency.outreach_messages set status = 'rejected', rejected_by = $2, review_note = $3 where id = $1", [messageId, this.adminUserId, reason?.trim().slice(0, 1000) || null]);
        const open = Number((await tx.query<{ n: string }>("select count(*) n from agency.outreach_messages where business_id = $1 and status in ('pending_validation', 'validated')", [row.businessId])).rows[0]!.n);
        if (open === 0) await this.setProspectStatus(tx, row.businessId, "new");
        await this.humanAudit(tx, { businessId: row.businessId, messageId, action: "message_rejected", detail: { reason: reason?.trim().slice(0, 300) ?? null } });
        return { ok: true as const };
      });
    } catch (err) {
      return { ok: false, reason: (err as Error).message };
    }
  }

  /** Un humain déclare avoir ENVOYÉ lui-même le message validé (hors plateforme). Les relances suivantes se programment selon les délais de la campagne. */
  async markSent(messageId: string, note: string | null): Promise<AdminResult> {
    try {
      return await this.db.transaction(async (tx) => {
        const m = (await tx.query<Record<string, unknown>>("select * from agency.outreach_messages where id = $1 for update", [messageId])).rows[0];
        if (!m) return { ok: false as const, reason: "Message introuvable." };
        const row = mapMessage(m);
        if (row.status !== "validated") return { ok: false as const, reason: "Seul un message validé par un humain peut être déclaré envoyé." };
        await tx.query("update agency.outreach_messages set status = 'sent_manually', sent_by = $2, sent_at = now(), sent_note = $3 where id = $1", [messageId, this.adminUserId, note?.trim().slice(0, 1000) || null]);
        if (row.kind !== "refusal_reply") await this.setProspectStatus(tx, row.businessId, "sent_manually");
        await this.humanAudit(tx, { businessId: row.businessId, messageId, action: "message_marked_sent", detail: { channel: row.channel, kind: row.kind, note: note?.trim().slice(0, 300) ?? null } });
        return { ok: true as const };
      });
    } catch (err) {
      return { ok: false, reason: (err as Error).message };
    }
  }

  /** Enregistre une réponse reçue (saisie par l'humain) : arrête les relances en cours. */
  async logReply(businessId: string, channel: Channel, text: string): Promise<AdminResult> {
    const clean = text.trim().slice(0, 4000);
    if (clean === "") return { ok: false, reason: "Saisissez le texte de la réponse." };
    try {
      return await this.db.transaction(async (tx) => {
        if (!(await tx.query("select 1 from agency.businesses where id = $1", [businessId])).rows[0]) return { ok: false as const, reason: "Prospect introuvable." };
        await tx.query("insert into agency.outreach_communications (business_id, direction, channel, summary, recorded_by) values ($1, 'inbound', $2, $3, $4)", [businessId, channel, clean, this.adminUserId]);
        const moved = await this.setProspectStatus(tx, businessId, "reply_received");
        await this.humanAudit(tx, { businessId, action: "reply_logged", detail: { channel, statusChanged: moved } });
        return { ok: true as const };
      });
    } catch (err) {
      return { ok: false, reason: (err as Error).message };
    }
  }

  /** Décision humaine sur le prospect : intéressé, refus, ne plus contacter (exclusion définitive), converti, à relancer. */
  async decide(businessId: string, to: Extract<OutreachStatus, "interested" | "refused" | "do_not_contact" | "converted" | "to_follow_up" | "reply_received">, note: string | null): Promise<AdminResult> {
    try {
      return await this.db.transaction(async (tx) => {
        await tx.query("insert into agency.outreach_prospects (business_id, campaign_id) select $1, id from agency.outreach_campaigns where status = 'active' order by created_at limit 1 on conflict (business_id) do nothing", [businessId]);
        const cur = (await tx.query<{ status: OutreachStatus }>("select status from agency.outreach_prospects where business_id = $1 for update", [businessId])).rows[0]?.status;
        if (!cur) return { ok: false as const, reason: "Prospect introuvable." };
        const t = canOutreachTransition(cur, to, "human");
        if (!t.ok) return { ok: false as const, reason: t.reason ?? "Transition interdite." };
        await tx.query("update agency.outreach_prospects set status = $2 where business_id = $1", [businessId, to]);
        if (to === "do_not_contact") {
          // exclusion définitive : valeurs hachées conservées même si les données du prospect sont supprimées ; le prospect quitte le pipeline
          await tx.query(
            `insert into agency.suppression_list (kind, value_hash, reason)
             select 'place', agency.hash_value(source_id), 'opt_out' from agency.businesses where id = $1
             union select 'domain', agency.hash_value(website_domain), 'opt_out' from agency.businesses where id = $1 and website_domain is not null
             union select 'phone', agency.hash_value(phone_e164), 'opt_out' from agency.businesses where id = $1 and phone_e164 is not null
             union select 'phone', agency.hash_value(value), 'opt_out' from agency.contacts where business_id = $1 and channel in ('phone', 'whatsapp')
             union select 'email', agency.hash_value(value), 'opt_out' from agency.contacts where business_id = $1 and channel = 'email'
             on conflict (kind, value_hash) do nothing`, [businessId]);
          await tx.query("update agency.contacts set opted_out_at = now() where business_id = $1 and opted_out_at is null", [businessId]);
          const bs = (await tx.query<{ status: string }>("select status from agency.businesses where id = $1", [businessId])).rows[0]?.status;
          if (bs && bs !== "excluded") await tx.query("savepoint excl");
          if (bs && bs !== "excluded") {
            try {
              await tx.query("update agency.businesses set status = 'excluded' where id = $1", [businessId]);
              await tx.query("release savepoint excl");
            } catch {
              await tx.query("rollback to savepoint excl"); // transition de pipeline interdite depuis cet état : l'exclusion par liste de suppression suffit
            }
          }
        }
        await this.humanAudit(tx, { businessId, action: `status_${to}`, detail: { from: cur, note: note?.trim().slice(0, 300) ?? null } });
        return { ok: true as const };
      });
    } catch (err) {
      return { ok: false, reason: (err as Error).message };
    }
  }

  async cancelFollowup(followupId: string, reason: string | null): Promise<AdminResult> {
    try {
      return await this.db.transaction(async (tx) => {
        const f = (await tx.query<{ business_id: string; status: string }>("select business_id, status from agency.outreach_followups where id = $1 for update", [followupId])).rows[0];
        if (!f) return { ok: false as const, reason: "Relance introuvable." };
        if (!["scheduled", "proposed", "drafted"].includes(f.status)) return { ok: false as const, reason: "Cette relance n'est plus en cours." };
        await tx.query("update agency.outreach_followups set status = 'cancelled', cancel_reason = $2 where id = $1", [followupId, reason?.trim().slice(0, 1000) || "Annulée par un humain"]);
        await tx.query("update agency.outreach_messages set status = 'superseded' where followup_id = $1 and status in ('pending_validation', 'validated', 'rejected')", [followupId]);
        await this.humanAudit(tx, { businessId: f.business_id, followupId, action: "followup_cancelled", detail: { reason: reason?.trim().slice(0, 300) ?? null } });
        return { ok: true as const };
      });
    } catch (err) {
      return { ok: false, reason: (err as Error).message };
    }
  }

  /** Délais de relance configurables (jours) et nombre maximal de relances. */
  async updateCampaign(campaignId: string, o: { delaysDays: number[]; maxFollowups: number }): Promise<AdminResult> {
    if (o.delaysDays.length < 1 || o.delaysDays.length > 5 || o.delaysDays.some((d) => !Number.isInteger(d) || d < 1 || d > 90)) return { ok: false, reason: "Délais invalides (1 à 5 valeurs entières entre 1 et 90 jours)." };
    if (!Number.isInteger(o.maxFollowups) || o.maxFollowups < 0 || o.maxFollowups > 5) return { ok: false, reason: "Nombre maximal de relances invalide (0 à 5)." };
    try {
      return await this.db.transaction(async (tx) => {
        const r = await tx.query("update agency.outreach_campaigns set followup_delays_days = $2::int[], max_followups = $3 where id = $1 returning id", [campaignId, o.delaysDays, o.maxFollowups]);
        if (r.rows.length === 0) return { ok: false as const, reason: "Campagne introuvable." };
        await tx.query("insert into agency.outreach_audit (actor_kind, actor_id, action, detail) values ('human', $1, 'campaign_updated', $2::jsonb)", [this.adminUserId, JSON.stringify({ campaignId, ...o })]);
        return { ok: true as const };
      });
    } catch (err) {
      return { ok: false, reason: (err as Error).message };
    }
  }
}
