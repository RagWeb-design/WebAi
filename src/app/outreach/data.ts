import { OUTREACH_STATUSES, OUTREACH_STATUS_LABEL, type OutreachStatus } from "@/agents/outreach/types";
import type { SqlClient } from "@/db/sql";

/** Requêtes de lecture du tableau de bord Outreach. Lecture seule : aucune écriture ici. */

export const SORTS = ["attention", "recent", "name"] as const;
export type Sort = (typeof SORTS)[number];
export const SORT_LABEL: Record<Sort, string> = { attention: "À traiter d'abord", recent: "Activité récente", name: "Nom" };

export interface Filters {
  q: string;
  status: OutreachStatus | "";
  sort: Sort;
}

export interface Stats {
  prospects: number;
  prepared: number;
  pending: number;
  validated: number;
  sent: number;
  replies: number;
  interested: number;
  followupsDue: number;
  followupsDrafted: number;
}

export interface Row {
  businessId: string;
  name: string;
  city: string | null;
  sector: string;
  pipeline: string;
  status: OutreachStatus;
  started: boolean;
  classification: string | null;
  priority: string | null;
  demo: "none" | "built" | "validated";
  pending: number;
  validated: number;
  sent: number;
  nextFollowupAt: string | null;
  followupDrafted: boolean;
  lastActivityAt: string | null;
  suppressed: boolean;
}

const iso = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as string | Date).toISOString());

export async function getStats(db: SqlClient): Promise<Stats> {
  const r = (await db.query<Record<string, string>>(
    `select (select count(*) from agency.outreach_prospects) as prospects,
            (select count(*) from agency.outreach_messages where status <> 'superseded') as prepared,
            (select count(*) from agency.outreach_messages where status = 'pending_validation') as pending,
            (select count(*) from agency.outreach_messages where status = 'validated') as validated,
            (select count(*) from agency.outreach_messages where status = 'sent_manually') as sent,
            (select count(*) from agency.outreach_prospects where status = 'reply_received') as replies,
            (select count(*) from agency.outreach_prospects where status = 'interested') as interested,
            (select count(*) from agency.outreach_followups where status in ('scheduled', 'proposed') and due_at <= now()) as due,
            (select count(*) from agency.outreach_followups where status = 'drafted') as drafted`)).rows[0]!;
  return {
    prospects: Number(r["prospects"]), prepared: Number(r["prepared"]), pending: Number(r["pending"]), validated: Number(r["validated"]), sent: Number(r["sent"]), replies: Number(r["replies"]),
    interested: Number(r["interested"]), followupsDue: Number(r["due"]), followupsDrafted: Number(r["drafted"]),
  };
}

/** Prospects déjà en approche, ou analysés et susceptibles de l'être (un audit exploitable existe). */
export async function listRows(db: SqlClient, f: Filters): Promise<Row[]> {
  const order = f.sort === "name" ? "b.name" : f.sort === "recent" ? "last_activity desc nulls last, b.name"
    : "case coalesce(p.status, 'new') when 'awaiting_validation' then 0 when 'to_follow_up' then 1 when 'reply_received' then 2 when 'interested' then 3 when 'validated' then 4 when 'new' then 5 when 'message_prepared' then 6 else 7 end, b.name";
  const rows = (await db.query<Record<string, unknown>>(
    `select b.id, b.name, b.city, b.sector, b.status as pipeline, p.status as ostatus, (p.business_id is not null) as started,
            a.classification, a.commercial_priority,
            case when sb.review_status = 'validated' then 'validated' when sb.id is not null then 'built' else 'none' end as demo,
            (select count(*) from agency.outreach_messages m where m.business_id = b.id and m.status = 'pending_validation') as pending,
            (select count(*) from agency.outreach_messages m where m.business_id = b.id and m.status = 'validated') as validated,
            (select count(*) from agency.outreach_messages m where m.business_id = b.id and m.status = 'sent_manually') as sent,
            (select min(f.due_at) from agency.outreach_followups f where f.business_id = b.id and f.status in ('scheduled', 'proposed')) as next_followup,
            exists (select 1 from agency.outreach_followups f where f.business_id = b.id and f.status = 'drafted') as followup_drafted,
            greatest(p.updated_at, (select max(m.updated_at) from agency.outreach_messages m where m.business_id = b.id)) as last_activity,
            agency.is_suppressed(b.id) as suppressed
       from agency.businesses b
       left join agency.outreach_prospects p on p.business_id = b.id
       left join lateral (select classification, commercial_priority from agency.audits where business_id = b.id and classification is not null order by fetched_at desc, id limit 1) a on true
       left join lateral (select id, review_status from agency.site_builds where business_id = b.id order by version desc limit 1) sb on true
      where (p.business_id is not null or (a.classification is not null and a.classification <> 'UNREACHABLE'))
        and ($1 = '' or b.name ilike '%' || $1 || '%' or coalesce(b.city, '') ilike '%' || $1 || '%')
        and ($2 = '' or coalesce(p.status, 'new') = $2)
      order by ${order}`, [f.q.slice(0, 80), f.status])).rows;
  return rows.map((r): Row => ({
    businessId: r["id"] as string, name: r["name"] as string, city: (r["city"] as string | null) ?? null, sector: r["sector"] as string, pipeline: r["pipeline"] as string,
    status: ((r["ostatus"] as OutreachStatus | null) ?? "new"), started: r["started"] as boolean, classification: (r["classification"] as string | null) ?? null, priority: (r["commercial_priority"] as string | null) ?? null,
    demo: r["demo"] as Row["demo"], pending: Number(r["pending"]), validated: Number(r["validated"]), sent: Number(r["sent"]), nextFollowupAt: iso(r["next_followup"]),
    followupDrafted: r["followup_drafted"] as boolean, lastActivityAt: iso(r["last_activity"]), suppressed: r["suppressed"] as boolean,
  }));
}

export const STATUSES = OUTREACH_STATUSES;
export const STATUS_LABEL = OUTREACH_STATUS_LABEL;

export async function getCampaign(db: SqlClient): Promise<{ id: string; name: string; delaysDays: number[]; maxFollowups: number }> {
  const c = (await db.query<{ id: string; name: string; followup_delays_days: number[]; max_followups: number }>("select id, name, followup_delays_days, max_followups from agency.outreach_campaigns where status = 'active' order by created_at limit 1")).rows[0]!;
  return { id: c.id, name: c.name, delaysDays: c.followup_delays_days.map(Number), maxFollowups: Number(c.max_followups) };
}
