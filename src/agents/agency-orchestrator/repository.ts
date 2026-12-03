import { AGENTS } from "@/agents";
import type { AgentId } from "@/core/agent";
import type { JobStatus, JobStep } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import { agentForStep, stepsOf } from "./dependencies";
import { DEFAULT_HEALTH_WINDOW_HOURS, STUCK_AFTER_MINUTES } from "./policies";
import { emptyStats, viewOf, type AgentView } from "./registry";
import type { AgentStats, IncidentSource, IncidentStatus, Role, Severity } from "./types";

type Row = Record<string, unknown>;
const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
export const iso = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));
const isoReq = (v: unknown): string => iso(v) ?? "";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string): boolean => UUID.test(v);

export interface Member { userId: string; displayName: string; role: Role; active: boolean; createdAt: string }
export interface TaskRow {
  id: string; agentId: AgentId | null; step: JobStep; status: JobStatus; held: boolean; attempts: number; maxAttempts: number; businessId: string | null; businessName: string | null;
  priority: number | null; createdAt: string; availableAt: string | null; firstStartedAt: string | null; lastEndedAt: string | null; lastDurationMs: number | null;
  error: string | null; errorClass: string | null; dispatchId: string | null; origin: "agent" | "human" | "orchestrator";
}
export interface RunRow { id: string; jobId: string; step: JobStep; attempt: number; worker: string | null; startedAt: string; finishedAt: string | null; outcome: string | null; errorClass: string | null; error: string | null; durationMs: number | null }
export interface DispatchRow {
  id: string; step: JobStep; businessId: string | null; priority: number; status: string; afterDispatchId: string | null; relaunchOfJob: string | null; requestedByKind: "human" | "orchestrator";
  requestedBy: string | null; reason: string | null; attempts: number; refusalReason: string | null; jobId: string | null; createdAt: string; dispatchedAt: string | null; expiresAt: string | null; notBefore: string | null;
  payload: Record<string, unknown>; requestKey: string;
}
export interface IncidentRow {
  id: string; code: string; source: IncidentSource; severity: Severity; status: IncidentStatus; title: string; detail: string | null; agentId: string | null; step: string | null; jobId: string | null;
  businessId: string | null; occurrences: number; firstSeen: string; lastSeen: string; assignedTo: string | null; assignedName: string | null; resolvedBy: string | null; resolvedAt: string | null;
  resolutionNote: string | null; reopenCount: number; createdByKind: "system" | "human"; fingerprint: string;
}
export interface IncidentLogRow { id: number; at: string; actor: string; kind: string; body: string | null; data: Record<string, unknown> }
export interface IncidentFilter { status?: IncidentStatus | undefined; severity?: Severity | undefined; source?: IncidentSource | undefined; q?: string | undefined; assignedTo?: string | undefined; agentId?: string | undefined; limit?: number | undefined }
export interface TaskFilter { agentId?: AgentId | undefined; status?: JobStatus | "held" | undefined; priority?: number | undefined; step?: JobStep | undefined; from?: string | undefined; to?: string | undefined; businessId?: string | undefined; q?: string | undefined; limit?: number | undefined; offset?: number | undefined }
export interface DashboardCounts {
  prospects: number; analysed: number; audits: number; researchDone: number; demosCreated: number; demosPublished: number; messages: number; opportunities: number; opportunitiesOpen: number;
  quotes: number; quotesAccepted: number; depositsConfirmed: number; paymentsConfirmed: number; won: number; lost: number; projectsOpen: number; clientsActive: number; delivered: number;
  tasksLate: number; projectsBlocked: number; deliveriesToPrepare: number; incidentsOpen: number;
}
export interface MoneyByCurrency { currency: string; amount: number }
export interface NotificationRow { id: string; kind: string; severity: Severity; title: string; body: string | null; link: string | null; createdAt: string; read: boolean }
export interface ActivityRow { at: string; actor: string; kind: string; entity: string; entityId: string | null; data: Record<string, unknown> }

/** Lecture du centre de contrôle. Aucune écriture : les pages de lecture utilisent le rôle `app_prospecting`, qui n'écrit rien d'ici. */
export class CommandCenterRepository {
  constructor(protected readonly db: SqlClient) {}
  /** Client SQL (rôle de ce dépôt) pour les modules voisins en lecture (validations, analyses). */
  get sql(): SqlClient { return this.db; }

  // ------------------------------------------------------------ agents
  async agentStats(windowHours: number = DEFAULT_HEALTH_WINDOW_HOURS): Promise<Map<AgentId, AgentStats>> {
    const out = new Map<AgentId, AgentStats>(AGENTS.map((a) => [a.id, emptyStats(a.id)]));
    const jobs = await this.db.query<Row>(
      `select step, status, count(*)::int n,
              count(*) filter (where status = 'queued' and available_at = 'infinity')::int held,
              count(*) filter (where status = 'queued' and available_at <> 'infinity' and available_at < now() - make_interval(mins => $1))::int stuck
         from agency.jobs group by step, status`, [STUCK_AFTER_MINUTES]);
    for (const r of jobs.rows) {
      const s = out.get(agentForStep(r["step"] as JobStep) as AgentId);
      if (!s) continue;
      const n = num(r["n"]);
      const status = r["status"] as JobStatus;
      if (status === "running") s.running += n;
      if (status === "queued") { s.queued += n - num(r["held"]); s.held += num(r["held"]); s.stuck += num(r["stuck"]); }
      if (status === "needs_human") s.needsHuman += n;
      if (status === "done") s.total.done += n;
      if (status === "failed") s.total.failed += n;
    }
    const win = await this.db.query<Row>("select step, outcome, count(*)::int n from agency.cmd_job_runs where finished_at >= now() - make_interval(hours => $1) group by step, outcome", [windowHours]);
    for (const r of win.rows) {
      const s = out.get(agentForStep(r["step"] as JobStep) as AgentId);
      if (!s) continue;
      const n = num(r["n"]);
      const o = r["outcome"] as string;
      if (o === "done") s.window.done += n; else if (o === "retry") s.window.retry += n; else if (o === "failed") s.window.failed += n;
      else if (o === "expired") s.window.expired += n; else if (o === "needs_human") s.window.needsHuman += n;
    }
    const totals = await this.db.query<Row>(
      `select step, count(*)::int attempts, coalesce(sum(extract(epoch from (finished_at - started_at)) * 1000) filter (where outcome = 'done'), 0)::float8 dur_sum,
              count(*) filter (where outcome = 'done')::int dur_n, max(coalesce(finished_at, started_at)) last_at from agency.cmd_job_runs group by step`);
    const dur = new Map<AgentId, { sum: number; n: number }>();
    for (const r of totals.rows) {
      const id = agentForStep(r["step"] as JobStep) as AgentId;
      const s = out.get(id);
      if (!s) continue;
      s.total.attempts += num(r["attempts"]);
      const d = dur.get(id) ?? { sum: 0, n: 0 };
      d.sum += num(r["dur_sum"]); d.n += num(r["dur_n"]); dur.set(id, d);
      const at = iso(r["last_at"]);
      if (at && (!s.lastActivityAt || at > s.lastActivityAt)) s.lastActivityAt = at;
    }
    for (const [id, d] of dur) out.get(id)!.avgDurationMs = d.n > 0 ? Math.round(d.sum / d.n) : null;
    const errs = await this.db.query<Row>("select distinct on (step) step, finished_at, error from agency.cmd_job_runs where error is not null order by step, finished_at desc");
    for (const r of errs.rows) {
      const s = out.get(agentForStep(r["step"] as JobStep) as AgentId);
      const at = iso(r["finished_at"]);
      if (s && at && (!s.lastError || at > s.lastError.at)) s.lastError = { at, message: String(r["error"]) };
    }
    return out;
  }
  async agentViews(): Promise<AgentView[]> {
    const stats = await this.agentStats();
    return AGENTS.map((def) => viewOf(def, stats.get(def.id)!));
  }
  async agentView(id: string): Promise<AgentView | null> {
    const def = AGENTS.find((a) => a.id === id);
    return def ? viewOf(def, (await this.agentStats()).get(def.id)!) : null;
  }
  async recentRuns(agentId: AgentId | null, limit = 20): Promise<(RunRow & { businessName: string | null })[]> {
    const steps = agentId ? [...stepsOf(agentId)] : null;
    const { rows } = await this.db.query<Row>(
      `select r.*, b.name business_name from agency.cmd_job_runs r left join agency.businesses b on b.id = r.business_id
        where ($1::text[] is null or r.step = any($1::text[])) order by r.started_at desc, r.attempt desc limit $2`, [steps, limit]);
    return rows.map((r) => ({ ...mapRun(r), businessName: (r["business_name"] as string | null) ?? null }));
  }
  async agentRecentTasks(agentId: AgentId, limit = 15): Promise<TaskRow[]> { return this.tasks({ agentId, limit }); }

  // ------------------------------------------------------------ tableau de bord
  async counts(): Promise<DashboardCounts> {
    const r = (await this.db.query<Row>(`select
      (select count(*) from agency.businesses)::int prospects,
      (select count(distinct business_id) from agency.audits)::int analysed,
      (select count(*) from agency.audits)::int audits,
      (select count(distinct business_id) from agency.research_dossiers where status = 'complete')::int research_done,
      (select count(distinct business_id) from agency.site_builds)::int demos_created,
      (select count(distinct business_id) from agency.demo_publications)::int demos_published,
      (select count(*) from agency.outreach_messages where status <> 'superseded')::int messages,
      (select count(*) from agency.sales_opportunities)::int opportunities,
      (select count(*) from agency.sales_opportunities where status not in ('lost', 'cancelled', 'sale_done'))::int opportunities_open,
      (select count(*) from agency.sales_quotes)::int quotes,
      (select count(*) from agency.sales_opportunities where accepted_quote_version_id is not null and status not in ('lost', 'cancelled'))::int quotes_accepted,
      (select count(*) from agency.sales_payments where kind = 'deposit' and status = 'confirmed')::int deposits_confirmed,
      (select count(*) from agency.sales_payments where status = 'confirmed')::int payments_confirmed,
      (select count(*) from agency.sales_opportunities where status in ('deposit_confirmed', 'ready_for_onboarding', 'balance_expected', 'paid_in_full', 'sale_done'))::int won,
      (select count(*) from agency.sales_opportunities where status = 'lost')::int lost,
      (select count(*) from agency.onb_projects where status not in ('cancelled', 'delivered'))::int projects_open,
      (select count(distinct business_id) from agency.onb_projects where status not in ('cancelled', 'delivered'))::int clients_active,
      (select count(*) from agency.onb_projects where status = 'delivered')::int delivered,
      (select count(*) from agency.onb_tasks t join agency.onb_projects p on p.id = t.project_id where p.status not in ('cancelled', 'delivered') and t.status not in ('done', 'cancelled') and t.due_on < current_date)::int tasks_late,
      (select count(*) from agency.onb_projects p where p.status not in ('cancelled', 'delivered') and (p.blocked_reason is not null or exists (select 1 from agency.onb_tasks t where t.project_id = p.id and t.status = 'blocked')))::int projects_blocked,
      (select count(*) from agency.onb_projects where status in ('launch_ready', 'launched'))::int deliveries_to_prepare,
      (select count(*) from agency.cmd_incidents where status <> 'resolved')::int incidents_open`)).rows[0]!;
    return {
      prospects: num(r["prospects"]), analysed: num(r["analysed"]), audits: num(r["audits"]), researchDone: num(r["research_done"]), demosCreated: num(r["demos_created"]), demosPublished: num(r["demos_published"]),
      messages: num(r["messages"]), opportunities: num(r["opportunities"]), opportunitiesOpen: num(r["opportunities_open"]), quotes: num(r["quotes"]), quotesAccepted: num(r["quotes_accepted"]),
      depositsConfirmed: num(r["deposits_confirmed"]), paymentsConfirmed: num(r["payments_confirmed"]), won: num(r["won"]), lost: num(r["lost"]), projectsOpen: num(r["projects_open"]),
      clientsActive: num(r["clients_active"]), delivered: num(r["delivered"]), tasksLate: num(r["tasks_late"]), projectsBlocked: num(r["projects_blocked"]),
      deliveriesToPrepare: num(r["deliveries_to_prepare"]), incidentsOpen: num(r["incidents_open"]),
    };
  }
  /** Chiffres financiers : UNIQUEMENT les paiements confirmés par un humain dans Ventes. Une devise par ligne, jamais additionnées entre elles. */
  async finance(): Promise<{ revenue: MoneyByCurrency[]; remaining: MoneyByCurrency[]; deposits: MoneyByCurrency[] }> {
    const q = async (sql: string): Promise<MoneyByCurrency[]> => (await this.db.query<Row>(sql)).rows.map((r) => ({ currency: String(r["currency"]).trim(), amount: num(r["amount"]) }));
    return {
      revenue: await q("select currency, sum(confirmed_amount)::bigint amount from agency.sales_payments where status = 'confirmed' group by currency order by currency"),
      deposits: await q("select currency, sum(confirmed_amount)::bigint amount from agency.sales_payments where status = 'confirmed' and kind = 'deposit' group by currency order by currency"),
      remaining: await q(`select o.currency, sum(greatest(agency.sales_accepted_total(o.id) - agency.sales_confirmed_paid(o.id), 0))::bigint amount
                            from agency.sales_opportunities o where o.accepted_quote_version_id is not null and o.status not in ('lost', 'cancelled') group by o.currency order by o.currency`),
    };
  }

  // ------------------------------------------------------------ tâches
  async tasks(f: TaskFilter = {}): Promise<TaskRow[]> {
    const where: string[] = []; const p: unknown[] = [];
    const add = (sql: string, v: unknown) => { p.push(v); where.push(sql.replace("?", `$${p.length}`)); };
    if (f.agentId) add("j.step = any(?::text[])", [...stepsOf(f.agentId)]);
    if (f.status === "held") where.push("j.status = 'queued' and j.available_at = 'infinity'");
    else if (f.status === "queued") where.push("j.status = 'queued' and j.available_at <> 'infinity'");
    else if (f.status) add("j.status = ?", f.status);
    if (f.priority) add("d.priority = ?", f.priority);
    if (f.step) add("j.step = ?", f.step);
    if (f.from) add("j.created_at >= ?::date", f.from);
    if (f.to) add("j.created_at < (?::date + 1)", f.to);
    if (f.businessId && isUuid(f.businessId)) add("j.business_id = ?", f.businessId);
    if (f.q) { p.push(`%${f.q.replace(/[%_\\]/g, "\\$&")}%`); where.push(`(b.name ilike $${p.length} or j.id::text ilike $${p.length})`); }
    p.push(Math.min(f.limit ?? 100, 500), f.offset ?? 0);
    const { rows } = await this.db.query<Row>(
      `select j.id, j.step, j.status, j.attempts, j.max_attempts, j.business_id, b.name business_name, j.created_at, case when j.available_at = 'infinity' then null else j.available_at end available_at, (j.available_at = 'infinity') held, j.last_error, j.error_class,
              d.priority, d.id dispatch_id, d.requested_by_kind,
              (select min(started_at) from agency.cmd_job_runs r where r.job_id = j.id) first_start,
              (select max(finished_at) from agency.cmd_job_runs r where r.job_id = j.id) last_end,
              (select extract(epoch from (r.finished_at - r.started_at)) * 1000 from agency.cmd_job_runs r where r.job_id = j.id and r.finished_at is not null order by r.attempt desc limit 1)::float8 last_ms
         from agency.jobs j left join agency.businesses b on b.id = j.business_id left join agency.cmd_dispatches d on d.job_id = j.id
        ${where.length ? `where ${where.join(" and ")}` : ""}
        order by j.created_at desc, j.id limit $${p.length - 1} offset $${p.length}`, p);
    return rows.map(mapTask);
  }
  async task(id: string): Promise<TaskRow | null> {
    if (!isUuid(id)) return null;
    const { rows } = await this.db.query<Row>(
      `select j.id, j.step, j.status, j.attempts, j.max_attempts, j.business_id, b.name business_name, j.created_at, case when j.available_at = 'infinity' then null else j.available_at end available_at, (j.available_at = 'infinity') held, j.last_error, j.error_class, d.priority, d.id dispatch_id, d.requested_by_kind,
              (select min(started_at) from agency.cmd_job_runs r where r.job_id = j.id) first_start, (select max(finished_at) from agency.cmd_job_runs r where r.job_id = j.id) last_end,
              (select extract(epoch from (r.finished_at - r.started_at)) * 1000 from agency.cmd_job_runs r where r.job_id = j.id and r.finished_at is not null order by r.attempt desc limit 1)::float8 last_ms
         from agency.jobs j left join agency.businesses b on b.id = j.business_id left join agency.cmd_dispatches d on d.job_id = j.id where j.id = $1`, [id]);
    return rows[0] ? mapTask(rows[0]) : null;
  }
  async taskPayload(id: string): Promise<{ payload: Record<string, unknown>; idempotencyKey: string } | null> {
    const r = (await this.db.query<Row>("select payload, idempotency_key from agency.jobs where id = $1", [id])).rows[0];
    return r ? { payload: r["payload"] as Record<string, unknown>, idempotencyKey: String(r["idempotency_key"]) } : null;
  }
  async runsOf(jobId: string): Promise<RunRow[]> {
    return (await this.db.query<Row>("select * from agency.cmd_job_runs where job_id = $1 order by attempt", [jobId])).rows.map(mapRun);
  }
  async relaunchCount(jobId: string): Promise<number> {
    return num((await this.db.query<Row>("select count(*)::int n from agency.cmd_dispatches where relaunch_of_job = $1 and status <> 'cancelled'", [jobId])).rows[0]!["n"]);
  }
  async dispatches(status?: string, limit = 100): Promise<DispatchRow[]> {
    const { rows } = await this.db.query<Row>("select * from agency.cmd_dispatches where ($1::text is null or status = $1) order by created_at desc limit $2", [status ?? null, limit]);
    return rows.map(mapDispatch);
  }
  async dispatch(id: string): Promise<DispatchRow | null> {
    if (!isUuid(id)) return null;
    const r = (await this.db.query<Row>("select * from agency.cmd_dispatches where id = $1", [id])).rows[0];
    return r ? mapDispatch(r) : null;
  }
  async businessStatus(id: string | null): Promise<{ name: string; status: string } | null> {
    if (!id || !isUuid(id)) return null;
    const r = (await this.db.query<Row>("select name, status from agency.businesses where id = $1", [id])).rows[0];
    return r ? { name: String(r["name"]), status: String(r["status"]) } : null;
  }
  async equivalentActive(step: JobStep, businessId: string | null): Promise<boolean> {
    const r = await this.db.query<Row>("select 1 from agency.jobs where step = $1 and business_id is not distinct from $2::uuid and status in ('queued', 'running') limit 1", [step, businessId]);
    return r.rows.length > 0;
  }
  async latestCompleteDossier(businessId: string): Promise<string | null> {
    const r = (await this.db.query<Row>("select id from agency.research_dossiers where business_id = $1 and status = 'complete' order by created_at desc, id limit 1", [businessId])).rows[0];
    return r ? String(r["id"]) : null;
  }

  // ------------------------------------------------------------ incidents
  async incidents(f: IncidentFilter = {}): Promise<IncidentRow[]> {
    const where: string[] = []; const p: unknown[] = [];
    const add = (sql: string, v: unknown) => { p.push(v); where.push(sql.replace("?", `$${p.length}`)); };
    if (f.status) add("i.status = ?", f.status);
    if (f.severity) add("i.severity = ?", f.severity);
    if (f.source) add("i.source = ?", f.source);
    if (f.agentId) add("i.agent_id = ?", f.agentId);
    if (f.assignedTo && isUuid(f.assignedTo)) add("i.assigned_to = ?", f.assignedTo);
    if (f.q) { p.push(`%${f.q.replace(/[%_\\]/g, "\\$&")}%`); where.push(`(i.code ilike $${p.length} or i.title ilike $${p.length} or coalesce(i.detail, '') ilike $${p.length})`); }
    p.push(Math.min(f.limit ?? 200, 500));
    const { rows } = await this.db.query<Row>(
      `select i.*, m.display_name assigned_name from agency.cmd_incidents i left join agency.cmd_members m on m.user_id = i.assigned_to
        ${where.length ? `where ${where.join(" and ")}` : ""}
        order by (i.status = 'resolved'), array_position(array['critical','high','medium','low','info'], i.severity), i.last_seen desc limit $${p.length}`, p);
    return rows.map(mapIncident);
  }
  async incident(id: string): Promise<IncidentRow | null> {
    if (!isUuid(id)) return null;
    const r = (await this.db.query<Row>("select i.*, m.display_name assigned_name from agency.cmd_incidents i left join agency.cmd_members m on m.user_id = i.assigned_to where i.id = $1", [id])).rows[0];
    return r ? mapIncident(r) : null;
  }
  async incidentLog(id: string): Promise<IncidentLogRow[]> {
    return (await this.db.query<Row>("select * from agency.cmd_incident_log where incident_id = $1 order by id", [id])).rows
      .map((r) => ({ id: num(r["id"]), at: isoReq(r["at"]), actor: String(r["actor"]), kind: String(r["kind"]), body: (r["body"] as string | null) ?? null, data: r["data"] as Record<string, unknown> }));
  }
  async incidentsForJob(jobId: string): Promise<IncidentRow[]> { return (await this.incidents({ limit: 500 })).filter((i) => i.jobId === jobId); }

  // ------------------------------------------------------------ équipe, notifications, activité
  async members(): Promise<Member[]> {
    return (await this.db.query<Row>("select * from agency.cmd_members order by active desc, display_name")).rows
      .map((r) => ({ userId: String(r["user_id"]), displayName: String(r["display_name"]), role: r["role"] as Role, active: r["active"] as boolean, createdAt: isoReq(r["created_at"]) }));
  }
  async member(userId: string): Promise<Member | null> { return (await this.members()).find((m) => m.userId === userId) ?? null; }
  async notifications(userId: string, role: Role | null, limit = 50): Promise<NotificationRow[]> {
    const { rows } = await this.db.query<Row>(
      `select n.*, exists (select 1 from agency.cmd_notification_reads x where x.notification_id = n.id and x.user_id = $1) read
         from agency.cmd_notifications n where n.audience_role is null or n.audience_role = $2 order by n.created_at desc limit $3`, [userId, role, limit]);
    return rows.map((r) => ({ id: String(r["id"]), kind: String(r["kind"]), severity: r["severity"] as Severity, title: String(r["title"]), body: (r["body"] as string | null) ?? null, link: (r["link"] as string | null) ?? null, createdAt: isoReq(r["created_at"]), read: r["read"] as boolean }));
  }
  async activity(limit = 30): Promise<ActivityRow[]> {
    const { rows } = await this.db.query<Row>("select at, actor, kind, entity, entity_id, data from agency.cmd_events order by id desc limit $1", [limit]);
    return rows.map((r) => ({ at: isoReq(r["at"]), actor: String(r["actor"]), kind: String(r["kind"]), entity: String(r["entity"]), entityId: (r["entity_id"] as string | null) ?? null, data: r["data"] as Record<string, unknown> }));
  }
  async search(q: string, limit = 8): Promise<{ businesses: { id: string; name: string; status: string }[]; projects: { id: string; reference: string; companyName: string; status: string }[]; incidents: { id: string; code: string; title: string; status: string }[]; tasks: { id: string; step: string; status: string }[] }> {
    const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
    const qy = async (sql: string) => (await this.db.query<Row>(sql, [like, limit])).rows;
    return {
      businesses: (await qy("select id, name, status from agency.businesses where name ilike $1 order by name limit $2")).map((r) => ({ id: String(r["id"]), name: String(r["name"]), status: String(r["status"]) })),
      projects: (await qy("select id, reference, company_name, status from agency.onb_projects where company_name ilike $1 or reference ilike $1 order by company_name limit $2")).map((r) => ({ id: String(r["id"]), reference: String(r["reference"]), companyName: String(r["company_name"]), status: String(r["status"]) })),
      incidents: (await qy("select id, code, title, status from agency.cmd_incidents where code ilike $1 or title ilike $1 order by last_seen desc limit $2")).map((r) => ({ id: String(r["id"]), code: String(r["code"]), title: String(r["title"]), status: String(r["status"]) })),
      tasks: (await qy("select id, step, status from agency.jobs where id::text ilike $1 order by created_at desc limit $2")).map((r) => ({ id: String(r["id"]), step: String(r["step"]), status: String(r["status"]) })),
    };
  }
}

function mapRun(r: Row): RunRow {
  const s = new Date(r["started_at"] as string).getTime(), f = r["finished_at"] ? new Date(r["finished_at"] as string).getTime() : null;
  return { id: String(r["id"]), jobId: String(r["job_id"]), step: r["step"] as JobStep, attempt: num(r["attempt"]), worker: (r["worker"] as string | null) ?? null, startedAt: isoReq(r["started_at"]), finishedAt: iso(r["finished_at"]),
    outcome: (r["outcome"] as string | null) ?? null, errorClass: (r["error_class"] as string | null) ?? null, error: (r["error"] as string | null) ?? null, durationMs: f === null ? null : Math.max(0, f - s) };
}
function mapTask(r: Row): TaskRow {
  const step = r["step"] as JobStep, status = r["status"] as JobStatus;
  const avail = iso(r["available_at"]);
  return {
    id: String(r["id"]), agentId: agentForStep(step), step, status, held: status === "queued" && r["held"] === true, attempts: num(r["attempts"]), maxAttempts: num(r["max_attempts"]),
    businessId: (r["business_id"] as string | null) ?? null, businessName: (r["business_name"] as string | null) ?? null, priority: r["priority"] === null || r["priority"] === undefined ? null : num(r["priority"]),
    createdAt: isoReq(r["created_at"]), availableAt: avail, firstStartedAt: iso(r["first_start"]), lastEndedAt: iso(r["last_end"]), lastDurationMs: r["last_ms"] === null || r["last_ms"] === undefined ? null : Math.round(Number(r["last_ms"])),
    error: (r["last_error"] as string | null) ?? null, errorClass: (r["error_class"] as string | null) ?? null, dispatchId: (r["dispatch_id"] as string | null) ?? null,
    origin: r["requested_by_kind"] === "human" ? "human" : r["requested_by_kind"] === "orchestrator" ? "orchestrator" : "agent",
  };
}
function mapDispatch(r: Row): DispatchRow {
  return { id: String(r["id"]), step: r["step"] as JobStep, businessId: (r["business_id"] as string | null) ?? null, priority: num(r["priority"]), status: String(r["status"]), afterDispatchId: (r["after_dispatch_id"] as string | null) ?? null,
    relaunchOfJob: (r["relaunch_of_job"] as string | null) ?? null, requestedByKind: r["requested_by_kind"] as "human" | "orchestrator", requestedBy: (r["requested_by"] as string | null) ?? null, reason: (r["reason"] as string | null) ?? null,
    attempts: num(r["attempts"]), refusalReason: (r["refusal_reason"] as string | null) ?? null, jobId: (r["job_id"] as string | null) ?? null, createdAt: isoReq(r["created_at"]), dispatchedAt: iso(r["dispatched_at"]),
    expiresAt: iso(r["expires_at"]), notBefore: iso(r["not_before"]), payload: r["payload"] as Record<string, unknown>, requestKey: String(r["request_key"]) };
}
function mapIncident(r: Row): IncidentRow {
  return { id: String(r["id"]), code: String(r["code"]), source: r["source"] as IncidentSource, severity: r["severity"] as Severity, status: r["status"] as IncidentStatus, title: String(r["title"]), detail: (r["detail"] as string | null) ?? null,
    agentId: (r["agent_id"] as string | null) ?? null, step: (r["step"] as string | null) ?? null, jobId: (r["job_id"] as string | null) ?? null, businessId: (r["business_id"] as string | null) ?? null, occurrences: num(r["occurrences"]),
    firstSeen: isoReq(r["first_seen"]), lastSeen: isoReq(r["last_seen"]), assignedTo: (r["assigned_to"] as string | null) ?? null, assignedName: (r["assigned_name"] as string | null) ?? null, resolvedBy: (r["resolved_by"] as string | null) ?? null,
    resolvedAt: iso(r["resolved_at"]), resolutionNote: (r["resolution_note"] as string | null) ?? null, reopenCount: num(r["reopen_count"]), createdByKind: r["created_by_kind"] as "system" | "human", fingerprint: String(r["fingerprint"]) };
}

export interface NewIncident {
  fingerprint: string; source: IncidentSource; severity: Severity; title: string; detail?: string | null; agentId?: string | null; step?: string | null; jobId?: string | null; businessId?: string | null;
}
export interface JobForRelaunch { id: string; step: JobStep; status: JobStatus; businessId: string | null; runId: string | null; payload: Record<string, unknown>; idempotencyKey: string; inputHash: string; maxAttempts: number; errorClass: string | null }

/**
 * Écritures de l'orchestrateur (rôle `app_prospecting`). Il ne touche JAMAIS directement à `agency.jobs` : la seule voie vers la file est `agency.enqueue_job`.
 * Les déclencheurs refusent à ce rôle de fermer, assigner ou acquitter un incident, et de demander `provision`.
 */
export class OrchestratorRepository extends CommandCenterRepository {
  /** Plusieurs écritures liées (observation consommée + incident) : tout ou rien. */
  inTransaction<T>(fn: (r: OrchestratorRepository) => Promise<T>): Promise<T> { return this.db.transaction((tx) => fn(new OrchestratorRepository(tx))); }
  async acquireLock(name: string, holder: string, leaseSeconds = 120): Promise<boolean> {
    return (await this.db.query<{ ok: boolean }>("select agency.cmd_acquire_lock($1, $2, make_interval(secs => $3)) ok", [name, holder, leaseSeconds])).rows[0]!.ok === true;
  }
  async releaseLock(name: string, holder: string): Promise<void> { await this.db.query("select agency.cmd_release_lock($1, $2)", [name, holder]); }
  async requeueExpiredJobs(): Promise<number> { return num((await this.db.query<Row>("select agency.requeue_expired_jobs() n")).rows[0]!["n"]); }
  async recoverDispatches(): Promise<number> { return num((await this.db.query<Row>("select agency.cmd_recover_dispatches() n")).rows[0]!["n"]); }
  async claimDispatches(worker: string, limit = 10): Promise<DispatchRow[]> { return (await this.db.query<Row>("select * from agency.cmd_claim_dispatches($1, $2)", [worker, limit])).rows.map(mapDispatch); }
  async markDispatched(id: string, jobId: string): Promise<void> {
    await this.db.query("update agency.cmd_dispatches set status = 'dispatched', job_id = $2, dispatched_at = now(), claimed_by = null, claimed_until = null where id = $1 and status = 'dispatching'", [id, jobId]);
  }
  async markRefused(id: string, reason: string): Promise<void> {
    await this.db.query("update agency.cmd_dispatches set status = 'refused', refusal_reason = $2, claimed_by = null, claimed_until = null where id = $1 and status in ('dispatching', 'pending')", [id, reason.slice(0, 600)]);
  }
  async releaseDispatch(id: string): Promise<void> {
    await this.db.query("update agency.cmd_dispatches set status = 'pending', claimed_by = null, claimed_until = null where id = $1 and status = 'dispatching'", [id]);
  }
  async dependencyOutcome(afterId: string): Promise<"dispatched_done" | "dispatched_open" | "not_dispatched" | "failed"> {
    const r = (await this.db.query<Row>("select d.status dstatus, j.status jstatus from agency.cmd_dispatches d left join agency.jobs j on j.id = d.job_id where d.id = $1", [afterId])).rows[0];
    if (!r || r["dstatus"] === "refused" || r["dstatus"] === "cancelled" || r["dstatus"] === "expired") return "failed";
    if (r["dstatus"] !== "dispatched") return "not_dispatched";
    if (r["jstatus"] === "done") return "dispatched_done";
    return r["jstatus"] === "failed" || r["jstatus"] === "cancelled" ? "failed" : "dispatched_open";
  }
  async job(id: string): Promise<JobForRelaunch | null> {
    if (!isUuid(id)) return null;
    const r = (await this.db.query<Row>("select id, step, status, business_id, run_id, payload, idempotency_key, input_hash, max_attempts, error_class from agency.jobs where id = $1", [id])).rows[0];
    return r ? { id: String(r["id"]), step: r["step"] as JobStep, status: r["status"] as JobStatus, businessId: (r["business_id"] as string | null) ?? null, runId: (r["run_id"] as string | null) ?? null, payload: r["payload"] as Record<string, unknown>,
      idempotencyKey: String(r["idempotency_key"]), inputHash: String(r["input_hash"]).trim(), maxAttempts: num(r["max_attempts"]), errorClass: (r["error_class"] as string | null) ?? null } : null;
  }
  /** SEULE voie vers la file : la fonction existante, idempotente. Renvoie null si une tâche équivalente existe déjà. */
  async enqueue(a: { step: JobStep; businessId: string | null; runId?: string | null; payload: Record<string, unknown>; key: string; hash: string; maxAttempts?: number }): Promise<string | null> {
    const r = (await this.db.query<{ id: string | null }>("select agency.enqueue_job($1, $2::uuid, $3::uuid, $4::jsonb, $5, $6, $7) id", [a.step, a.businessId, a.runId ?? null, JSON.stringify(a.payload), a.key, a.hash, a.maxAttempts ?? 3])).rows[0]!;
    return r.id;
  }
  /** Demande de l'orchestrateur lui-même (réparation d'une chaîne du contrat). Idempotente par `request_key`. */
  async requestDispatch(a: { step: JobStep; businessId: string; payload: Record<string, unknown>; priority: number; requestKey: string; reason: string }): Promise<boolean> {
    const r = await this.db.query("insert into agency.cmd_dispatches (step, business_id, payload, priority, request_key, requested_by_kind, reason) values ($1, $2, $3::jsonb, $4, $5, 'orchestrator', $6) on conflict (request_key) do nothing returning id",
      [a.step, a.businessId, JSON.stringify(a.payload), a.priority, a.requestKey, a.reason]);
    return r.rows.length > 0;
  }

  /** Marque une observation comme traitée (idempotent) ; renvoie true la PREMIÈRE fois seulement. */
  async firstTime(dedupeKey: string, kind: string, entity: string, entityId: string | null, businessId: string | null, data: Record<string, unknown> = {}): Promise<boolean> {
    const r = await this.db.query("insert into agency.cmd_events (kind, entity, entity_id, business_id, data, dedupe_key, actor, actor_kind) values ($1, $2, $3, $4, $5::jsonb, $6, 'x', 'system') on conflict (dedupe_key) where dedupe_key is not null do nothing returning id",
      [kind, entity, entityId, businessId, JSON.stringify(data), dedupeKey]);
    return r.rows.length > 0;
  }
  async logEvent(kind: string, entity: string, entityId: string | null, businessId: string | null, data: Record<string, unknown> = {}): Promise<void> {
    await this.db.query("insert into agency.cmd_events (kind, entity, entity_id, business_id, data, actor, actor_kind) values ($1, $2, $3, $4, $5::jsonb, 'x', 'system')", [kind, entity, entityId, businessId, JSON.stringify(data)]);
  }
  /** Ouvre un incident ou compte une récidive de l'incident VIVANT de même empreinte ; un incident résolu n'est jamais rouvert par le système (une récidive en ouvre un nouveau). */
  async recordIncident(i: NewIncident, opts: { bump?: boolean } = {}): Promise<{ id: string; created: boolean }> {
    const countOccurrence = opts.bump !== false; // état observé à chaque passage (tâche bloquée…) : on ne compte pas une récidive à chaque passage
    const bump = async () => (await this.db.query<{ id: string }>(countOccurrence ? 
      `update agency.cmd_incidents set occurrences = occurrences + 1, last_seen = now(),
              severity = case when array_position(array['info','low','medium','high','critical'], $2) > array_position(array['info','low','medium','high','critical'], severity) then $2 else severity end
        where fingerprint = $1 and status <> 'resolved' returning id` : "select id from agency.cmd_incidents where fingerprint = $1 and status <> 'resolved' and $2::text is not null", [i.fingerprint, i.severity])).rows[0];
    const hit = await bump();
    if (hit) return { id: hit.id, created: false };
    try {
      const r = await this.db.query<{ id: string }>(
        `insert into agency.cmd_incidents (fingerprint, source, severity, title, detail, agent_id, step, job_id, business_id, created_by_kind) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'system') returning id`,
        [i.fingerprint, i.source, i.severity, i.title.slice(0, 200), i.detail?.slice(0, 2000) ?? null, i.agentId ?? null, i.step ?? null, i.jobId ?? null, i.businessId ?? null]);
      return { id: r.rows[0]!.id, created: true };
    } catch (e) {
      const again = await bump(); // course entre deux orchestrateurs : l'incident existe désormais
      if (again) return { id: again.id, created: false };
      throw e;
    }
  }
  async notify(n: { kind: string; severity: Severity; title: string; body?: string | null; link?: string | null; dedupeKey: string; audience?: Role | null }): Promise<boolean> {
    const r = await this.db.query("insert into agency.cmd_notifications (kind, severity, title, body, link, audience_role, dedupe_key) values ($1, $2, $3, $4, $5, $6, $7) on conflict (dedupe_key) do nothing returning id",
      [n.kind, n.severity, n.title.slice(0, 200), n.body?.slice(0, 1000) ?? null, n.link ?? null, n.audience ?? null, n.dedupeKey]);
    return r.rows.length > 0;
  }

  // ------------------------------------------------------------ observations
  async finishedRunsToReview(limit = 200): Promise<(RunRow & { businessId: string | null })[]> {
    const { rows } = await this.db.query<Row>(
      `select r.* from agency.cmd_job_runs r where r.finished_at is not null and r.outcome in ('retry', 'failed', 'expired', 'needs_human')
          and not exists (select 1 from agency.cmd_events e where e.dedupe_key = 'run:' || r.id::text) order by r.finished_at limit $1`, [limit]);
    return rows.map((r) => ({ ...mapRun(r), businessId: (r["business_id"] as string | null) ?? null }));
  }
  async stuckJobs(): Promise<{ id: string; step: JobStep; businessId: string | null; availableAt: string }[]> {
    return (await this.db.query<Row>("select id, step, business_id, available_at from agency.jobs where status = 'queued' and available_at <> 'infinity' and available_at < now() - make_interval(mins => $1) order by available_at limit 100", [STUCK_AFTER_MINUTES]))
      .rows.map((r) => ({ id: String(r["id"]), step: r["step"] as JobStep, businessId: (r["business_id"] as string | null) ?? null, availableAt: isoReq(r["available_at"]) }));
  }
  async runningWithoutRun(): Promise<{ id: string; step: JobStep; businessId: string | null }[]> {
    return (await this.db.query<Row>("select id, step, business_id from agency.jobs j where j.status = 'running' and not exists (select 1 from agency.cmd_job_runs r where r.job_id = j.id and r.finished_at is null) limit 50"))
      .rows.map((r) => ({ id: String(r["id"]), step: r["step"] as JobStep, businessId: (r["business_id"] as string | null) ?? null }));
  }
  /** Dossiers COMPLETS sans tâche `build_demo` ni démonstration : la suite du contrat Business Research → Website Builder s'est perdue. */
  async brokenResearchChains(minAgeMinutes = 15): Promise<{ businessId: string; dossierId: string }[]> {
    return (await this.db.query<Row>(
      `select d.business_id, d.id from agency.research_dossiers d join agency.businesses b on b.id = d.business_id
        where d.status = 'complete' and d.created_at < now() - make_interval(mins => $1) and b.status <> all($2::text[])
          and d.id = (select id from agency.research_dossiers x where x.business_id = d.business_id and x.status = 'complete' order by created_at desc, id limit 1)
          and not exists (select 1 from agency.jobs j where j.step = 'build_demo' and j.business_id = d.business_id and j.status <> 'cancelled')
          and not exists (select 1 from agency.site_builds sb where sb.business_id = d.business_id) limit 50`, [minAgeMinutes, ["excluded", "refused", "suspended", "dormant", "demo_expired"]]))
      .rows.map((r) => ({ businessId: String(r["business_id"]), dossierId: String(r["id"]) }));
  }
  async pendingNotificationsCount(): Promise<number> { return num((await this.db.query<Row>("select count(*)::int n from agency.cmd_notifications")).rows[0]!["n"]); }
}
