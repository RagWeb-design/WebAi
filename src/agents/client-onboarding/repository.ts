import { createHash } from "node:crypto";
import type { SqlClient } from "@/db/sql";
import type { EligibilityInput } from "./eligibility";
import type { MoneySnapshot } from "./deployment";
import type { PlannedItem } from "./intake";
import type {
  ChangeRequest, ContactRow, Delivery, DeliveryItem, DocKind, DocumentMeta, EventRow, InfoItem, Milestone, Phase, Priority, ProjectRow, ProjectStatus, SpecContent, SpecVersion,
  TaskRow, TaskStatus, TechConfig, TechKind, TestReport, TestResultRow, ValidationRow,
} from "./types";

/**
 * Accès aux données d'onboarding.
 *  - OnboardingRepository (rôle `app_prospecting`, l'AGENT) : lire ; ouvrir un projet (la base revérifie les conditions d'entrée) ; collecter (jamais « vérifié ») ; brouillons
 *    (cahier, plan, configurations, rapport, livraison) ; classer une demande « hors périmètre » et la transmettre au Sales Manager. Il ne valide rien et ne confirme aucun paiement.
 *  - OnboardingAdminRepository (rôle `app_admin` + identité d'un humain déclaré) : tous les actes humains, chacun consigné par la base.
 * Chaque lecture/écriture porte un identifiant de projet : aucune requête ne mélange deux clients.
 */

type Row = Record<string, unknown>;
const iso = (v: unknown): string => new Date(v as string | number | Date).toISOString();
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const dateOnly = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v).slice(0, 10));
const num = (v: unknown): number => Number(v);
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string): boolean => UUID.test(v);

const mapProject = (r: Row): ProjectRow => ({
  id: r["id"] as string, reference: r["reference"] as string, businessId: r["business_id"] as string, opportunityId: r["opportunity_id"] as string, handoffId: r["handoff_id"] as string,
  quoteVersionId: r["quote_version_id"] as string, status: r["status"] as ProjectStatus, blockedReason: str(r["blocked_reason"]), companyName: r["company_name"] as string, projectType: r["project_type"] as string,
  currency: (r["currency"] as string).trim(), total: num(r["total"]), depositRequired: num(r["deposit_required"]), needsDatabase: r["needs_database"] as boolean, managerUserId: str(r["manager_user_id"]),
  managerName: str(r["manager_name"]), targetLaunchOn: dateOnly(r["target_launch_on"]), targetDeliveryOn: dateOnly(r["target_delivery_on"]), cancelledReason: str(r["cancelled_reason"]),
  createdByKind: r["created_by_kind"] as "agent" | "human", statusChangedAt: iso(r["status_changed_at"]), deliveredAt: isoOrNull(r["delivered_at"]), createdAt: iso(r["created_at"]),
});
const mapInfo = (r: Row): InfoItem => ({
  id: r["id"] as string, projectId: r["project_id"] as string, key: r["key"] as InfoItem["key"], label: r["label"] as string, required: r["required"] as boolean, status: r["status"] as InfoItem["status"],
  value: r["value"] ?? null, sourceKind: (r["source_kind"] as InfoItem["sourceKind"]) ?? null, sourceRef: str(r["source_ref"]), documentId: str(r["document_id"]), note: str(r["note"]),
  applicabilityReason: str(r["applicability_reason"]), verifiedBy: str(r["verified_by"]), verifiedAt: isoOrNull(r["verified_at"]), updatedAt: iso(r["updated_at"]),
});
const mapDoc = (r: Row): DocumentMeta => ({
  id: r["id"] as string, projectId: r["project_id"] as string, infoItemId: str(r["info_item_id"]), kind: r["kind"] as DocKind, filename: r["filename"] as string, mime: r["mime"] as string, sizeBytes: num(r["size_bytes"]),
  sha256: (r["sha256"] as string).trim(), status: r["status"] as DocumentMeta["status"], uploadedBy: r["uploaded_by"] as string, verifiedAt: isoOrNull(r["verified_at"]), note: str(r["note"]), createdAt: iso(r["created_at"]),
});
const mapSpec = (r: Row): SpecVersion => ({
  id: r["id"] as string, projectId: r["project_id"] as string, version: num(r["version"]), status: r["status"] as SpecVersion["status"], content: r["content"] as SpecContent, contentHash: (r["content_hash"] as string).trim(),
  sourceHash: r["source_hash"] as string, generatorVersion: r["generator_version"] as string, createdByKind: r["created_by_kind"] as "agent" | "human", validatedAt: isoOrNull(r["validated_at"]),
  rejectionReason: str(r["rejection_reason"]), createdAt: iso(r["created_at"]),
});
const mapCr = (r: Row): ChangeRequest => ({
  id: r["id"] as string, projectId: r["project_id"] as string, description: r["description"] as string, requestedByName: r["requested_by_name"] as string, channel: r["channel"] as string, status: r["status"] as ChangeRequest["status"],
  classificationReason: str(r["classification_reason"]), matchedRef: str(r["matched_ref"]), salesNoteId: str(r["sales_note_id"]), forwardedAt: isoOrNull(r["forwarded_at"]), createdAt: iso(r["created_at"]),
});
const mapTask = (r: Row, deps: string[]): TaskRow => ({
  id: r["id"] as string, projectId: r["project_id"] as string, code: r["code"] as string, title: r["title"] as string, description: str(r["description"]), phase: r["phase"] as Phase, priority: r["priority"] as Priority,
  status: r["status"] as TaskStatus, ownerName: str(r["owner_name"]), dueOn: dateOnly(r["due_on"]), acceptanceCriteria: (r["acceptance_criteria"] as string[]) ?? [], blockedReason: str(r["blocked_reason"]),
  milestoneId: str(r["milestone_id"]), specRef: str(r["spec_ref"]), changeRequestId: str(r["change_request_id"]), position: num(r["position"]), createdByKind: r["created_by_kind"] as "agent" | "human",
  completedAt: isoOrNull(r["completed_at"]), dependsOn: deps,
});
const mapValidation = (r: Row): ValidationRow => ({
  id: r["id"] as string, projectId: r["project_id"] as string, kind: r["kind"] as ValidationRow["kind"], itemLabel: r["item_label"] as string, versionRef: r["version_ref"] as string, specVersionId: str(r["spec_version_id"]),
  decision: r["decision"] as ValidationRow["decision"], authorName: r["author_name"] as string, channel: r["channel"] as string, evidence: r["evidence"] as string, comment: str(r["comment"]), occurredAt: iso(r["occurred_at"]), createdAt: iso(r["created_at"]),
});
const mapTech = (r: Row): TechConfig => ({
  id: r["id"] as string, projectId: r["project_id"] as string, kind: r["kind"] as TechKind, status: r["status"] as TechConfig["status"], config: r["config"] as Record<string, unknown>, accountOwner: "client",
  accessMode: r["access_mode"] as TechConfig["accessMode"], agencyRole: r["agency_role"] as TechConfig["agencyRole"], accessExpiresOn: dateOnly(r["access_expires_on"]), accessRevokedAt: isoOrNull(r["access_revoked_at"]),
  ownershipStatus: (r["ownership_status"] as TechConfig["ownershipStatus"]) ?? null, ownershipEvidence: str(r["ownership_evidence"]), externalRef: str(r["external_ref"]), validatedAt: isoOrNull(r["validated_at"]),
});
const mapResult = (r: Row): TestResultRow => ({
  id: r["id"] as string, reportId: r["report_id"] as string, code: r["code"] as string, category: r["category"] as TestResultRow["category"], label: r["label"] as string, blocking: r["blocking"] as boolean,
  result: r["result"] as TestResultRow["result"], source: (r["source"] as TestResultRow["source"]) ?? null, evidence: str(r["evidence"]), recordedAt: isoOrNull(r["recorded_at"]),
});

export interface ProjectSummary extends ProjectRow {
  infoMissing: number; infoToVerify: number; infoTotal: number; tasksTotal: number; tasksDone: number; tasksBlocked: number; specStatus: string | null; pendingValidations: number; openRequests: number;
  readyForDelivery: boolean; depositConfirmed: boolean; fullyPaid: boolean;
}
export interface HandoffRow { id: string; opportunityId: string; businessId: string; quoteVersionId: string; status: string; contractVersion: string; dossier: unknown; dossierHash: string; validatedAt: string | null }

export class OnboardingRepository {
  constructor(protected readonly db: SqlClient) {}

  // ------------------------------------------------------------ lectures : dossier commercial

  async handoff(id: string): Promise<HandoffRow | null> {
    const r = (await this.db.query<Row>(
      `select h.id, h.opportunity_id, o.business_id, h.quote_version_id, h.status, h.contract_version, h.dossier, h.dossier_hash, h.validated_at
         from agency.sales_handoffs h join agency.sales_opportunities o on o.id = h.opportunity_id where h.id = $1`, [id])).rows[0];
    return r ? { id: r["id"] as string, opportunityId: r["opportunity_id"] as string, businessId: r["business_id"] as string, quoteVersionId: r["quote_version_id"] as string, status: r["status"] as string,
      contractVersion: r["contract_version"] as string, dossier: r["dossier"], dossierHash: (r["dossier_hash"] as string).trim(), validatedAt: isoOrNull(r["validated_at"]) } : null;
  }
  /** Transferts validés par un humain qui n'ont pas encore de projet actif. */
  async validatedHandoffsWithoutProject(limit: number): Promise<string[]> {
    const { rows } = await this.db.query<{ id: string }>(
      `select h.id from agency.sales_handoffs h
        where h.status = 'validated' and not exists (select 1 from agency.onb_projects p where p.handoff_id = h.id) and not exists (select 1 from agency.onb_projects p where p.opportunity_id = h.opportunity_id and p.status <> 'cancelled')
        order by (select max(e.id) from agency.onb_events e where e.entity = 'intake' and e.entity_id = h.id and e.action = 'intake_refused') nulls first, h.validated_at limit $1`, [limit]);
    return rows.map((r) => r.id);
  }
  async eligibilityInput(handoffId: string): Promise<EligibilityInput> {
    const h = await this.handoff(handoffId);
    if (!h) return { handoff: null, opportunity: null, quote: null, decision: null, payments: [] };
    const opp = (await this.db.query<Row>("select status, accepted_quote_version_id, agency.sales_accepted_total(id) as total, agency.sales_deposit_required(id) as required from agency.sales_opportunities where id = $1", [h.opportunityId])).rows[0];
    const quote = (await this.db.query<Row>("select id, status, content_hash from agency.sales_quote_versions where id = $1", [h.quoteVersionId])).rows[0];
    const decision = (await this.db.query<Row>("select decision, content_hash from agency.sales_quote_decisions where version_id = $1", [h.quoteVersionId])).rows[0];
    const pays = (await this.db.query<Row>(
      `select p.status, p.confirmed_amount, (p.confirmed_by is not null and exists (select 1 from agency.admins a where a.user_id = p.confirmed_by)) as human from agency.sales_payments p where p.opportunity_id = $1`, [h.opportunityId])).rows;
    return {
      handoff: { id: h.id, status: h.status, contractVersion: h.contractVersion, dossier: h.dossier },
      opportunity: opp ? { status: opp["status"] as string, acceptedQuoteVersionId: str(opp["accepted_quote_version_id"]), total: opp["total"] === null ? null : num(opp["total"]), depositRequired: opp["required"] === null ? null : num(opp["required"]) } : null,
      quote: quote ? { id: quote["id"] as string, status: quote["status"] as string, contentHash: str(quote["content_hash"])?.trim() ?? null } : null,
      decision: decision ? { decision: decision["decision"] as string, contentHash: (decision["content_hash"] as string).trim() } : null,
      payments: pays.map((p) => ({ status: p["status"] as string, confirmedAmount: p["confirmed_amount"] === null ? null : num(p["confirmed_amount"]), confirmedByHuman: p["human"] as boolean })),
    };
  }
  /** Problèmes d'entrée selon la BASE (autorité) : liste vide = projet ouvrable. */
  async entryProblems(handoffId: string): Promise<string[]> {
    return (await this.db.query<{ p: string[] }>("select agency.onb_entry_problems($1) as p", [handoffId])).rows[0]!.p;
  }
  async money(projectId: string): Promise<MoneySnapshot | null> {
    const r = (await this.db.query<Row>(
      `select p.total, p.deposit_required,
              agency.sales_confirmed_paid(p.opportunity_id) as confirmed,
              coalesce((select sum(amount) from agency.sales_payments s where s.opportunity_id = p.opportunity_id and s.status = 'declared'), 0) as declared,
              exists (select 1 from agency.sales_quote_decisions d where d.version_id = p.quote_version_id and d.decision = 'accepted') as agreement,
              (select o.accepted_quote_version_id = p.quote_version_id from agency.sales_opportunities o where o.id = p.opportunity_id) as matches
         from agency.onb_projects p where p.id = $1`, [projectId])).rows[0];
    return r ? { total: num(r["total"]), depositRequired: num(r["deposit_required"]), confirmed: num(r["confirmed"]), declaredUnconfirmed: num(r["declared"]), agreementRecorded: r["agreement"] as boolean, quoteMatches: (r["matches"] as boolean | null) === true } : null;
  }

  // ------------------------------------------------------------ lectures : projets

  async project(id: string): Promise<ProjectRow | null> {
    if (!isUuid(id)) return null;
    const r = (await this.db.query<Row>("select * from agency.onb_projects where id = $1", [id])).rows[0];
    return r ? mapProject(r) : null;
  }
  async projectByHandoff(handoffId: string): Promise<ProjectRow | null> {
    const r = (await this.db.query<Row>("select * from agency.onb_projects where handoff_id = $1", [handoffId])).rows[0];
    return r ? mapProject(r) : null;
  }
  async projects(filter: { activeOnly?: boolean } = {}): Promise<ProjectSummary[]> {
    const { rows } = await this.db.query<Row>(
      `select p.*,
        (select count(*) from agency.onb_info_items i where i.project_id = p.id and i.required and i.status = 'missing') as info_missing,
        (select count(*) from agency.onb_info_items i where i.project_id = p.id and i.status = 'to_verify') as info_to_verify,
        (select count(*) from agency.onb_info_items i where i.project_id = p.id) as info_total,
        (select count(*) from agency.onb_tasks t where t.project_id = p.id and t.status <> 'cancelled') as tasks_total,
        (select count(*) from agency.onb_tasks t where t.project_id = p.id and t.status = 'done') as tasks_done,
        (select count(*) from agency.onb_tasks t where t.project_id = p.id and t.status = 'blocked') as tasks_blocked,
        (select s.status from agency.onb_spec_versions s where s.project_id = p.id and s.status in ('draft', 'validated') order by s.version desc limit 1) as spec_status,
        (select count(*) from agency.onb_spec_versions s where s.project_id = p.id and s.status = 'validated' and agency.onb_latest_decision(p.id, 'spec', s.id) is distinct from 'approved') as pending_validations,
        (select count(*) from agency.onb_change_requests c where c.project_id = p.id and c.status in ('open', 'out_of_scope')) as open_requests,
        agency.sales_deposit_paid(p.business_id) as deposit_ok, agency.sales_fully_paid(p.business_id) as full_ok,
        (p.status = 'launched' and cardinality(agency.onb_delivery_problems(p.id)) = 0) as ready_delivery
       from agency.onb_projects p ${filter.activeOnly ? "where p.status not in ('delivered', 'cancelled')" : ""} order by p.created_at desc`);
    return rows.map((r) => ({
      ...mapProject(r), infoMissing: num(r["info_missing"]), infoToVerify: num(r["info_to_verify"]), infoTotal: num(r["info_total"]), tasksTotal: num(r["tasks_total"]), tasksDone: num(r["tasks_done"]),
      tasksBlocked: num(r["tasks_blocked"]), specStatus: str(r["spec_status"]), pendingValidations: num(r["pending_validations"]), openRequests: num(r["open_requests"]),
      readyForDelivery: r["ready_delivery"] as boolean, depositConfirmed: r["deposit_ok"] as boolean, fullyPaid: r["full_ok"] as boolean,
    }));
  }
  async info(projectId: string): Promise<InfoItem[]> {
    return (await this.db.query<Row>("select * from agency.onb_info_items where project_id = $1 order by array_position(array['commercial_name','logo','brand_identity','company_presentation','products_services','prices','media','contacts','address','opening_hours','social_networks','booking_order_info','wanted_pages','languages','legal_mentions'], key)", [projectId])).rows.map(mapInfo);
  }
  async contacts(projectId: string): Promise<ContactRow[]> {
    return (await this.db.query<Row>("select * from agency.onb_contacts where project_id = $1 order by is_primary desc, created_at", [projectId])).rows
      .map((r) => ({ id: r["id"] as string, name: r["name"] as string, role: str(r["role"]), channel: r["channel"] as string, value: r["value"] as string, isPrimary: r["is_primary"] as boolean, source: r["source"] as string }));
  }
  async documents(projectId: string): Promise<DocumentMeta[]> {
    return (await this.db.query<Row>("select id, project_id, info_item_id, kind, filename, mime, size_bytes, sha256, status, uploaded_by, verified_at, note, created_at from agency.onb_documents where project_id = $1 order by created_at desc", [projectId])).rows.map(mapDoc);
  }
  /** Téléchargement : l'identifiant du projet est EXIGÉ (aucun accès à un document d'un autre projet). */
  async document(projectId: string, id: string): Promise<(DocumentMeta & { content: Buffer }) | null> {
    if (!isUuid(id) || !isUuid(projectId)) return null;
    const r = (await this.db.query<Row>("select * from agency.onb_documents where id = $1 and project_id = $2", [id, projectId])).rows[0];
    return r ? { ...mapDoc(r), content: Buffer.from(r["content"] as Uint8Array) } : null;
  }
  async specs(projectId: string): Promise<SpecVersion[]> {
    return (await this.db.query<Row>("select * from agency.onb_spec_versions where project_id = $1 order by version desc", [projectId])).rows.map(mapSpec);
  }
  async changeRequests(projectId: string): Promise<ChangeRequest[]> {
    return (await this.db.query<Row>("select * from agency.onb_change_requests where project_id = $1 order by created_at desc", [projectId])).rows.map(mapCr);
  }
  async milestones(projectId: string): Promise<Milestone[]> {
    return (await this.db.query<Row>("select * from agency.onb_milestones where project_id = $1 order by position", [projectId])).rows
      .map((r) => ({ id: r["id"] as string, projectId: r["project_id"] as string, code: r["code"] as Phase, label: r["label"] as string, position: num(r["position"]), dueOn: dateOnly(r["due_on"]), reachedAt: isoOrNull(r["reached_at"]) }));
  }
  async tasks(projectId: string): Promise<TaskRow[]> {
    const t = (await this.db.query<Row>("select * from agency.onb_tasks where project_id = $1 order by position, code", [projectId])).rows;
    const d = (await this.db.query<Row>("select task_id, depends_on_task_id from agency.onb_task_deps where project_id = $1", [projectId])).rows;
    return t.map((r) => mapTask(r, d.filter((x) => x["task_id"] === r["id"]).map((x) => x["depends_on_task_id"] as string)));
  }
  async validations(projectId: string): Promise<ValidationRow[]> {
    return (await this.db.query<Row>("select * from agency.onb_validations where project_id = $1 order by created_at desc, id desc", [projectId])).rows.map(mapValidation);
  }
  async techConfigs(projectId: string): Promise<TechConfig[]> {
    return (await this.db.query<Row>("select * from agency.onb_tech_configs where project_id = $1 order by kind", [projectId])).rows.map(mapTech);
  }
  async protectedRefs(): Promise<string[]> {
    return (await this.db.query<{ ref: string }>("select ref from agency.onb_protected_refs")).rows.map((r) => r.ref);
  }
  async reports(projectId: string): Promise<TestReport[]> {
    const reps = (await this.db.query<Row>("select * from agency.onb_test_reports where project_id = $1 order by number desc", [projectId])).rows;
    const res = (await this.db.query<Row>("select * from agency.onb_test_results where project_id = $1 order by created_at, code", [projectId])).rows.map(mapResult);
    return reps.map((r) => ({
      id: r["id"] as string, projectId, number: num(r["number"]), status: r["status"] as "draft" | "final", targetUrl: str(r["target_url"]), createdByKind: r["created_by_kind"] as "agent" | "human",
      finalizedAt: isoOrNull(r["finalized_at"]), createdAt: iso(r["created_at"]), results: res.filter((x) => x.reportId === r["id"]),
    }));
  }
  async delivery(projectId: string): Promise<Delivery | null> {
    const d = (await this.db.query<Row>("select * from agency.onb_deliveries where project_id = $1 and status <> 'void'", [projectId])).rows[0];
    if (!d) return null;
    const items = (await this.db.query<Row>("select * from agency.onb_delivery_items where delivery_id = $1 order by array_position(array['final_site','domain_configured','access_transfer','documentation','maintenance_info','backup_procedure','test_report','support_procedure'], code)", [d["id"]])).rows
      .map((r): DeliveryItem => ({ id: r["id"] as string, deliveryId: r["delivery_id"] as string, code: r["code"] as DeliveryItem["code"], label: r["label"] as string, status: r["status"] as DeliveryItem["status"], documentId: str(r["document_id"]), note: str(r["note"]) }));
    return { id: d["id"] as string, projectId, status: d["status"] as Delivery["status"], pv: (d["pv"] as Record<string, unknown> | null) ?? null, pvHash: str(d["pv_hash"])?.trim() ?? null, clientSignatory: str(d["client_signatory"]),
      signatureEvidence: str(d["signature_evidence"]), deliveredOn: dateOnly(d["delivered_on"]), signedAt: isoOrNull(d["signed_at"]), items };
  }
  async events(projectId: string, limit = 200): Promise<EventRow[]> {
    return (await this.db.query<Row>("select id, entity, action, actor_kind, actor, data, created_at from agency.onb_events where project_id = $1 order by id desc limit $2", [projectId, limit])).rows
      .map((r) => ({ id: num(r["id"]), entity: r["entity"] as string, action: r["action"] as string, actorKind: r["actor_kind"] as EventRow["actorKind"], actor: r["actor"] as string, data: (r["data"] as Record<string, unknown>) ?? {}, createdAt: iso(r["created_at"]) }));
  }
  async refusals(limit = 50): Promise<EventRow[]> {
    return (await this.db.query<Row>("select id, entity, action, actor_kind, actor, data, created_at from agency.onb_events where project_id is null and action = 'intake_refused' order by id desc limit $1", [limit])).rows
      .map((r) => ({ id: num(r["id"]), entity: r["entity"] as string, action: r["action"] as string, actorKind: r["actor_kind"] as EventRow["actorKind"], actor: r["actor"] as string, data: (r["data"] as Record<string, unknown>) ?? {}, createdAt: iso(r["created_at"]) }));
  }
  /** Problèmes qui empêchent l'étape demandée (autorité : la base). */
  async stepProblems(projectId: string, to: ProjectStatus): Promise<string[]> {
    return (await this.db.query<{ p: string[] }>("select agency.onb_transition_problems($1, $2) as p", [projectId, to])).rows[0]!.p;
  }
  async deliveryProblems(projectId: string): Promise<string[]> {
    return (await this.db.query<{ p: string[] }>("select agency.onb_delivery_problems($1) as p", [projectId])).rows[0]!.p;
  }

  // ------------------------------------------------------------ écritures de l'AGENT

  async log(projectId: string | null, entity: string, entityId: string | null, action: string, data: Record<string, unknown>, dedupe: string | null = null): Promise<void> {
    await this.db.query("select agency.onb_log($1::uuid, $2, $3::uuid, $4, $5::jsonb, $6)", [projectId, entity, entityId, action, JSON.stringify(data), dedupe]);
  }
  /** Consigne un refus d'accueil (une fois par motif : un nouveau passage identique n'ajoute rien). */
  async logRefusal(handoffId: string, businessId: string | null, reasons: string[]): Promise<void> {
    const key = `intake_refused:${handoffId}:${createHash("sha256").update(reasons.join("|")).digest("hex").slice(0, 16)}`;
    await this.db.query(
      "insert into agency.onb_events (project_id, business_id, entity, entity_id, action, data, dedupe_key) values (null, $1, 'intake', $2, 'intake_refused', $3::jsonb, $4) on conflict (dedupe_key) where dedupe_key is not null do nothing",
      [businessId, handoffId, JSON.stringify({ reasons }), key]);
  }
  async createProject(handoffId: string): Promise<ProjectRow> {
    const r = (await this.db.query<Row>("insert into agency.onb_projects (handoff_id) values ($1) returning *", [handoffId])).rows[0]!;
    return mapProject(r);
  }
  async setStatus(projectId: string, to: ProjectStatus): Promise<void> {
    await this.db.query("update agency.onb_projects set status = $2 where id = $1", [projectId, to]);
  }
  async setBlocked(projectId: string, reason: string): Promise<void> {
    await this.db.query("update agency.onb_projects set blocked_reason = $2 where id = $1 and blocked_reason is null", [projectId, reason]);
  }
  async insertInfo(projectId: string, p: PlannedItem): Promise<void> {
    await this.db.query(
      `insert into agency.onb_info_items (project_id, key, label, required, status, value, source_kind, source_ref, note, applicability_reason)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10) on conflict (project_id, key) do nothing`,
      [projectId, p.key, p.label, p.required, p.status, p.value === null ? null : JSON.stringify(p.value), p.sourceKind, p.sourceRef, p.note, p.applicabilityReason]);
  }
  async insertContact(projectId: string, c: { name: string; role: string | null; channel: string; value: string; isPrimary: boolean }): Promise<void> {
    await this.db.query("insert into agency.onb_contacts (project_id, name, role, channel, value, is_primary, source) values ($1, $2, $3, $4, $5, $6, 'sales_handoff') on conflict do nothing", [projectId, c.name, c.role, c.channel, c.value, c.isPrimary]);
  }
  /** Brouillon de cahier des charges. Même source = même brouillon (idempotent). Retourne l'identifiant et si une version a été créée. */
  async createSpecDraft(projectId: string, content: SpecContent, sourceHash: string, generatorVersion: string): Promise<{ id: string; created: boolean }> {
    const existing = (await this.db.query<{ id: string }>("select id from agency.onb_spec_versions where project_id = $1 and source_hash = $2", [projectId, sourceHash])).rows[0];
    if (existing) return { id: existing.id, created: false };
    const r = (await this.db.query<{ id: string }>(
      "insert into agency.onb_spec_versions (project_id, content, source_hash, generator_version, status) values ($1, $2::jsonb, $3, $4, 'draft') returning id", [projectId, JSON.stringify(content), sourceHash, generatorVersion])).rows[0]!;
    return { id: r.id, created: true };
  }
  async insertMilestone(projectId: string, m: { code: Phase; label: string; position: number }): Promise<void> {
    await this.db.query("insert into agency.onb_milestones (project_id, code, label, position) values ($1, $2, $3, $4) on conflict (project_id, code) do nothing", [projectId, m.code, m.label, m.position]);
  }
  async insertTask(projectId: string, t: { title: string; description: string; phase: Phase; priority: Priority; acceptance: string[]; specRef: string | null; milestoneId: string | null; position: number }): Promise<string> {
    return (await this.db.query<{ id: string }>(
      "insert into agency.onb_tasks (project_id, title, description, phase, priority, acceptance_criteria, spec_ref, milestone_id, position, code) values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, '') returning id",
      [projectId, t.title, t.description, t.phase, t.priority, JSON.stringify(t.acceptance), t.specRef, t.milestoneId, t.position])).rows[0]!.id;
  }
  async addDependency(projectId: string, taskId: string, dependsOn: string): Promise<void> {
    await this.db.query("insert into agency.onb_task_deps (task_id, depends_on_task_id, project_id) values ($1, $2, $3) on conflict do nothing", [taskId, dependsOn, projectId]);
  }
  async insertTechDraft(projectId: string, kind: TechKind, config: Record<string, unknown>): Promise<boolean> {
    const r = await this.db.query("insert into agency.onb_tech_configs (project_id, kind, config) values ($1, $2, $3::jsonb) on conflict (project_id, kind) do nothing returning id", [projectId, kind, JSON.stringify(config)]);
    return r.rows.length > 0;
  }
  async createReport(projectId: string, checks: readonly { code: string; category: string; label: string; blocking: boolean }[]): Promise<string> {
    const id = (await this.db.query<{ id: string }>("insert into agency.onb_test_reports (project_id, number, created_by_kind) values ($1, 0, 'agent') returning id", [projectId])).rows[0]!.id;
    for (const c of checks) await this.db.query("insert into agency.onb_test_results (report_id, project_id, code, category, label, blocking) values ($1, $2, $3, $4, $5, $6)", [id, projectId, c.code, c.category, c.label, c.blocking]);
    return id;
  }
  async recordAutomated(resultId: string, result: "pass" | "fail", evidence: string): Promise<void> {
    await this.db.query("update agency.onb_test_results set result = $2, evidence = $3 where id = $1", [resultId, result, evidence]);
  }
  async createDelivery(projectId: string, items: readonly { code: string; label: string }[]): Promise<string> {
    const id = (await this.db.query<{ id: string }>("insert into agency.onb_deliveries (project_id) values ($1) returning id", [projectId])).rows[0]!.id;
    for (const i of items) await this.db.query("insert into agency.onb_delivery_items (delivery_id, project_id, code, label) values ($1, $2, $3, $4)", [id, projectId, i.code, i.label]);
    return id;
  }
  /** Classe une demande « hors périmètre » ET la transmet au Sales Manager (note d'agent sur l'opportunité) : aucun prix, aucune promesse. */
  async forwardToSales(project: ProjectRow, requestId: string, reason: string, body: string): Promise<void> {
    await this.db.query("update agency.onb_change_requests set status = 'out_of_scope', classification_reason = $2 where id = $1 and status = 'open'", [requestId, reason]);
    const note = (await this.db.query<{ id: string }>(
      "insert into agency.sales_negotiation_notes (opportunity_id, quote_version_id, kind, body) values ($1, $2, 'agent_note', $3) returning id", [project.opportunityId, project.quoteVersionId, body])).rows[0]!.id;
    await this.db.query("update agency.onb_change_requests set status = 'forwarded', sales_note_id = $2 where id = $1 and status = 'out_of_scope'", [requestId, note]);
  }
  async markOutOfScope(requestId: string, reason: string): Promise<void> {
    await this.db.query("update agency.onb_change_requests set status = 'out_of_scope', classification_reason = $2 where id = $1 and status = 'open'", [requestId, reason]);
  }
}

// ============================================================ actes HUMAINS ============================================================

const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

export class OnboardingAdminRepository extends OnboardingRepository {
  constructor(db: SqlClient, readonly adminUserId: string) { super(db); }

  // --- projet
  async transition(projectId: string, to: ProjectStatus): Promise<void> { await this.db.query("update agency.onb_projects set status = $2 where id = $1", [projectId, to]); }
  async cancel(projectId: string, reason: string): Promise<void> { await this.db.query("update agency.onb_projects set status = 'cancelled', cancelled_reason = $2 where id = $1", [projectId, reason]); }
  async clearBlock(projectId: string): Promise<void> { await this.db.query("update agency.onb_projects set blocked_reason = null where id = $1", [projectId]); }
  async block(projectId: string, reason: string): Promise<void> { await this.db.query("update agency.onb_projects set blocked_reason = $2 where id = $1", [projectId, reason]); }
  async setManager(projectId: string, name: string): Promise<void> { await this.db.query("update agency.onb_projects set manager_name = $2, manager_user_id = $3 where id = $1", [projectId, name, this.adminUserId]); }
  async setDates(projectId: string, d: { launchOn: string | null; deliveryOn: string | null }): Promise<void> { await this.db.query("update agency.onb_projects set target_launch_on = $2, target_delivery_on = $3 where id = $1", [projectId, d.launchOn, d.deliveryOn]); }
  async setNeedsDatabase(projectId: string, v: boolean): Promise<void> { await this.db.query("update agency.onb_projects set needs_database = $2 where id = $1", [projectId, v]); }

  // --- informations et documents
  async setInfo(projectId: string, key: string, v: { value: unknown; sourceKind: string; sourceRef: string; note?: string | null; documentId?: string | null }): Promise<void> {
    await this.db.query(
      `update agency.onb_info_items set status = 'to_verify', value = $3::jsonb, source_kind = $4, source_ref = $5, note = coalesce($6, note), document_id = $7, applicability_reason = null where project_id = $1 and key = $2`,
      [projectId, key, JSON.stringify(v.value), v.sourceKind, v.sourceRef, v.note ?? null, v.documentId ?? null]);
  }
  async verifyInfo(projectId: string, key: string): Promise<void> { await this.db.query("update agency.onb_info_items set status = 'verified' where project_id = $1 and key = $2 and status = 'to_verify'", [projectId, key]); }
  async markNotApplicable(projectId: string, key: string, reason: string): Promise<void> {
    await this.db.query("update agency.onb_info_items set status = 'not_applicable', value = null, source_kind = null, source_ref = null, document_id = null, applicability_reason = $3 where project_id = $1 and key = $2", [projectId, key, reason]);
  }
  async reopenInfo(projectId: string, key: string): Promise<void> { await this.db.query("update agency.onb_info_items set status = 'missing', value = null, source_kind = null, source_ref = null, document_id = null, applicability_reason = null where project_id = $1 and key = $2", [projectId, key]); }
  async uploadDocument(projectId: string, f: { kind: DocKind; filename: string; mime: string; content: Buffer; infoItemId?: string | null; note?: string | null }): Promise<string> {
    return (await this.db.query<{ id: string }>(
      "insert into agency.onb_documents (project_id, info_item_id, kind, filename, mime, size_bytes, sha256, content, uploaded_by, note) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id",
      [projectId, f.infoItemId ?? null, f.kind, f.filename, f.mime, f.content.length, sha256(f.content), f.content, this.adminUserId, f.note ?? null])).rows[0]!.id;
  }
  async setDocumentStatus(projectId: string, id: string, status: "verified" | "rejected"): Promise<void> { await this.db.query("update agency.onb_documents set status = $3 where id = $1 and project_id = $2", [id, projectId, status]); }

  // --- cahier des charges
  async validateSpec(projectId: string, versionId: string): Promise<void> { await this.db.query("update agency.onb_spec_versions set status = 'validated', validated_by = $3 where id = $1 and project_id = $2", [versionId, projectId, this.adminUserId]); }
  async rejectSpec(projectId: string, versionId: string, reason: string): Promise<void> { await this.db.query("update agency.onb_spec_versions set status = 'rejected', rejection_reason = $3 where id = $1 and project_id = $2", [versionId, projectId, reason]); }

  // --- demandes de modification
  async addChangeRequest(projectId: string, r: { description: string; requestedByName: string; channel: string }): Promise<string> {
    return (await this.db.query<{ id: string }>("insert into agency.onb_change_requests (project_id, description, requested_by_name, channel) values ($1, $2, $3, $4) returning id", [projectId, r.description, r.requestedByName, r.channel])).rows[0]!.id;
  }
  async classifyInScope(projectId: string, id: string, matchedRef: string, reason: string): Promise<void> {
    await this.db.query("update agency.onb_change_requests set status = 'in_scope', matched_ref = $3, classification_reason = $4 where id = $1 and project_id = $2 and status in ('open', 'out_of_scope', 'forwarded')", [id, projectId, matchedRef, reason]);
  }
  async classifyOutOfScope(projectId: string, id: string, reason: string): Promise<void> {
    await this.db.query("update agency.onb_change_requests set status = 'out_of_scope', classification_reason = $3 where id = $1 and project_id = $2 and status in ('open', 'in_scope')", [id, projectId, reason]);
  }
  async closeRequest(projectId: string, id: string): Promise<void> { await this.db.query("update agency.onb_change_requests set status = 'closed' where id = $1 and project_id = $2", [id, projectId]); }
  async humanForward(project: ProjectRow, id: string, body: string): Promise<void> {
    const note = (await this.db.query<{ id: string }>("insert into agency.sales_negotiation_notes (opportunity_id, quote_version_id, kind, body) values ($1, $2, 'client_request', $3) returning id", [project.opportunityId, project.quoteVersionId, body])).rows[0]!.id;
    await this.db.query("update agency.onb_change_requests set status = 'forwarded', sales_note_id = $3 where id = $1 and project_id = $2 and status = 'out_of_scope'", [id, project.id, note]);
  }

  // --- tâches
  async addTask(projectId: string, t: { title: string; description?: string | null; phase: Phase; priority: Priority; ownerName?: string | null; dueOn?: string | null; acceptance: string[]; specRef?: string | null; changeRequestId?: string | null; milestoneId?: string | null; dependsOn?: string[] }): Promise<string> {
    const id = (await this.db.query<{ id: string }>(
      `insert into agency.onb_tasks (project_id, title, description, phase, priority, owner_name, due_on, acceptance_criteria, spec_ref, change_request_id, milestone_id, code)
       values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, '') returning id`,
      [projectId, t.title, t.description ?? null, t.phase, t.priority, t.ownerName ?? null, t.dueOn ?? null, JSON.stringify(t.acceptance), t.specRef ?? null, t.changeRequestId ?? null, t.milestoneId ?? null])).rows[0]!.id;
    for (const d of t.dependsOn ?? []) await this.addDependency(projectId, id, d);
    return id;
  }
  async setTaskStatus(projectId: string, id: string, status: TaskStatus, blockedReason: string | null): Promise<void> {
    await this.db.query("update agency.onb_tasks set status = $3, blocked_reason = $4 where id = $1 and project_id = $2", [id, projectId, status, blockedReason]);
  }
  async updateTask(projectId: string, id: string, f: { ownerName?: string | null; dueOn?: string | null; priority?: Priority }): Promise<void> {
    await this.db.query("update agency.onb_tasks set owner_name = coalesce($3, owner_name), due_on = coalesce($4::date, due_on), priority = coalesce($5, priority) where id = $1 and project_id = $2", [id, projectId, f.ownerName ?? null, f.dueOn ?? null, f.priority ?? null]);
  }
  async removeDependency(projectId: string, taskId: string, dependsOn: string): Promise<void> { await this.db.query("delete from agency.onb_task_deps where task_id = $1 and depends_on_task_id = $2 and project_id = $3", [taskId, dependsOn, projectId]); }
  async setMilestone(projectId: string, id: string, f: { dueOn?: string | null; reached?: boolean }): Promise<void> {
    await this.db.query("update agency.onb_milestones set due_on = coalesce($3::date, due_on), reached_at = case when $4::boolean then now() else reached_at end where id = $1 and project_id = $2", [id, projectId, f.dueOn ?? null, f.reached ?? false]);
  }

  // --- validations du client
  async recordDecision(projectId: string, d: { kind: string; itemLabel: string; versionRef: string; specVersionId?: string | null; decision: string; authorName: string; channel: string; evidence: string; comment?: string | null; occurredAt?: Date | null }): Promise<string> {
    return (await this.db.query<{ id: string }>(
      `insert into agency.onb_validations (project_id, kind, item_label, version_ref, spec_version_id, decision, author_name, channel, evidence, comment, occurred_at, recorded_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, coalesce($11::timestamptz, now()), $12) returning id`,
      [projectId, d.kind, d.itemLabel, d.versionRef, d.specVersionId ?? null, d.decision, d.authorName, d.channel, d.evidence, d.comment ?? null, d.occurredAt?.toISOString() ?? null, this.adminUserId])).rows[0]!.id;
  }

  // --- configurations techniques (contrats : aucune action externe)
  async updateTech(projectId: string, kind: TechKind, f: Partial<{ status: string; accessMode: string; agencyRole: string; accessExpiresOn: string | null; ownershipStatus: string | null; ownershipEvidence: string | null; externalRef: string | null; config: Record<string, unknown> }>): Promise<void> {
    await this.db.query(
      `update agency.onb_tech_configs set status = coalesce($3, status), access_mode = coalesce($4, access_mode), agency_role = coalesce($5, agency_role), access_expires_on = coalesce($6::date, access_expires_on),
         ownership_status = coalesce($7, ownership_status), ownership_evidence = coalesce($8, ownership_evidence), external_ref = coalesce($9, external_ref), config = coalesce($10::jsonb, config)
       where project_id = $1 and kind = $2`,
      [projectId, kind, f.status ?? null, f.accessMode ?? null, f.agencyRole ?? null, f.accessExpiresOn ?? null, f.ownershipStatus ?? null, f.ownershipEvidence ?? null, f.externalRef ?? null, f.config ? JSON.stringify(f.config) : null]);
  }
  async addProtectedRef(ref: string, reason: string): Promise<void> { await this.db.query("insert into agency.onb_protected_refs (ref, reason) values ($1, $2) on conflict do nothing", [ref, reason]); }

  // --- tests
  async recordResult(projectId: string, resultId: string, r: { result: string; evidence: string }): Promise<void> {
    await this.db.query("update agency.onb_test_results set result = $3, evidence = $4 where id = $1 and project_id = $2", [resultId, projectId, r.result, r.evidence]);
  }
  async finalizeReport(projectId: string, reportId: string, summary: Record<string, unknown>): Promise<void> {
    await this.db.query("update agency.onb_test_reports set status = 'final', summary = $3::jsonb where id = $1 and project_id = $2", [reportId, projectId, JSON.stringify(summary)]);
  }
  async setReportUrl(projectId: string, reportId: string, url: string | null): Promise<void> { await this.db.query("update agency.onb_test_reports set target_url = $3 where id = $1 and project_id = $2", [reportId, projectId, url]); }

  // --- livraison
  async setDeliveryItem(projectId: string, itemId: string, f: { status: "pending" | "ready" | "not_applicable"; documentId?: string | null; note?: string | null }): Promise<void> {
    await this.db.query("update agency.onb_delivery_items set status = $3, document_id = $4, note = $5 where id = $1 and project_id = $2", [itemId, projectId, f.status, f.documentId ?? null, f.note ?? null]);
  }
  async signDelivery(projectId: string, deliveryId: string, f: { pv: Record<string, unknown>; clientSignatory: string; signatureEvidence: string; deliveredOn: string }): Promise<void> {
    await this.db.query("update agency.onb_deliveries set status = 'signed', pv = $3::jsonb, client_signatory = $4, signature_evidence = $5, delivered_on = $6 where id = $1 and project_id = $2", [deliveryId, projectId, JSON.stringify(f.pv), f.clientSignatory, f.signatureEvidence, f.deliveredOn]);
  }
  async voidDelivery(projectId: string, deliveryId: string): Promise<void> { await this.db.query("update agency.onb_deliveries set status = 'void' where id = $1 and project_id = $2", [deliveryId, projectId]); }
}
