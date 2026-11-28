import type { SqlClient } from "@/db/sql";
import type { Classification, Confidence, Finding, PriorityLevel, ScreenshotRef } from "@/agents/website-auditor/types";

/** Requêtes de lecture du tableau de bord de l'auditeur. Lecture seule : aucune écriture ici. */

export interface Filters {
  q: string;
  classification: Classification | "";
  priority: PriorityLevel | "";
}

export interface Stats {
  analyzed: number;
  noWebsite: number;
  functional: number;
  withProblems: number;
  averageScore: number | null;
  highPriority: number;
  pending: number;
  failed: number;
}

export interface AuditRow {
  id: string;
  businessId: string;
  name: string;
  city: string | null;
  sector: string;
  url: string | null;
  classification: Classification;
  priority: PriorityLevel;
  overall: number | null;
  confidence: Confidence | null;
  fetchedAt: string;
  findingCount: number;
}

const LATEST = `
  select distinct on (a.business_id) a.*
    from agency.audits a
   where a.classification is not null
   order by a.business_id, a.fetched_at desc, a.id`;

export async function getStats(db: SqlClient): Promise<Stats> {
  const s = (
    await db.query<{ analyzed: string; no_site: string; functional: string; problems: string; avg: string | null; high: string }>(
      `with latest as (${LATEST})
       select count(*) as analyzed,
              count(*) filter (where classification = 'NO_WEBSITE') as no_site,
              count(*) filter (where classification in ('EXCELLENT', 'GOOD', 'NEEDS_IMPROVEMENT', 'POOR')) as functional,
              count(*) filter (where classification in ('NEEDS_IMPROVEMENT', 'POOR')) as problems,
              round(avg(overall_score)) as avg,
              count(*) filter (where commercial_priority in ('high', 'very_high')) as high
         from latest`,
    )
  ).rows[0]!;
  const j = (
    await db.query<{ pending: string; failed: string }>(
      `select count(*) filter (where status in ('queued', 'running')) as pending,
              count(*) filter (where status in ('failed', 'needs_human')) as failed
         from agency.jobs where step = 'audit'`,
    )
  ).rows[0]!;
  return {
    analyzed: Number(s.analyzed), noWebsite: Number(s.no_site), functional: Number(s.functional), withProblems: Number(s.problems),
    averageScore: s.avg === null ? null : Number(s.avg), highPriority: Number(s.high), pending: Number(j.pending), failed: Number(j.failed),
  };
}

export async function listAudits(db: SqlClient, f: Filters): Promise<AuditRow[]> {
  const res = await db.query<{
    id: string; business_id: string; name: string; city: string | null; sector: string; url: string | null; classification: Classification;
    commercial_priority: PriorityLevel; overall_score: number | null; confidence: Confidence | null; fetched_at: string; findings: number;
  }>(
    `with latest as (${LATEST})
     select l.id, l.business_id, b.name, b.city, b.sector, coalesce(l.url, b.website_url) as url, l.classification, l.commercial_priority,
            l.overall_score, l.confidence, l.fetched_at, jsonb_array_length(l.problems) as findings
       from latest l join agency.businesses b on b.id = l.business_id
      where ($1::text = '' or b.name ilike '%' || $1 || '%' or coalesce(b.city, '') ilike '%' || $1 || '%' or coalesce(l.url, b.website_url, '') ilike '%' || $1 || '%')
        and ($2::text = '' or l.classification = $2)
        and ($3::text = '' or l.commercial_priority = $3)
      order by case l.commercial_priority when 'very_high' then 0 when 'high' then 1 when 'medium' then 2 else 3 end,
               l.overall_score asc nulls last, b.name
      limit 200`,
    [f.q.trim(), f.classification, f.priority],
  );
  return res.rows.map((r) => ({
    id: r.id, businessId: r.business_id, name: r.name, city: r.city, sector: r.sector, url: r.url, classification: r.classification,
    priority: r.commercial_priority, overall: r.overall_score, confidence: r.confidence, fetchedAt: r.fetched_at, findingCount: Number(r.findings),
  }));
}

export interface CategoryScore {
  score: number | null;
  evaluated: boolean;
  coverage: number;
  confidence: Confidence;
  weight: number;
}

export interface AuditDetail {
  id: string;
  fetchedAt: string;
  url: string | null;
  httpStatus: number | null;
  https: boolean | null;
  classification: Classification;
  priority: PriorityLevel;
  overall: number | null;
  confidence: Confidence | null;
  rubricVersion: string;
  durationMs: number | null;
  categories: Record<string, CategoryScore>;
  findings: Finding[];
  screenshots: ScreenshotRef[];
  technical: { limitations?: string[]; detection?: { redirectChain?: { url: string; status: number }[]; errorKind?: string | null } } & Record<string, unknown>;
  priorityReasons: string[];
  priorityScore: number | null;
  business: { id: string; name: string; city: string | null; sector: string; sectorConfidence: number; phone: string | null; facebookUrl: string | null; status: string };
  history: { id: string; fetchedAt: string; classification: Classification | null; overall: number | null; priority: PriorityLevel | null }[];
}

export async function getAudit(db: SqlClient, id: string): Promise<AuditDetail | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const a = (
    await db.query<Record<string, unknown>>(
      `select a.*, b.name, b.city, b.sector, b.sector_confidence, b.phone_e164, b.facebook_url, b.status as business_status
         from agency.audits a join agency.businesses b on b.id = a.business_id where a.id = $1 and a.classification is not null`,
      [id],
    )
  ).rows[0];
  if (!a) return null;
  const businessId = a["business_id"] as string;
  const score = (
    await db.query<{ total: number; components: { reasons?: string[]; auditId?: string } }>(
      "select total, components from agency.scores where business_id = $1 and components->>'auditId' = $2 order by created_at desc limit 1",
      [businessId, id],
    )
  ).rows[0];
  const history = (
    await db.query<{ id: string; fetched_at: string; classification: Classification | null; overall_score: number | null; commercial_priority: PriorityLevel | null }>(
      "select id, fetched_at, classification, overall_score, commercial_priority from agency.audits where business_id = $1 order by fetched_at desc",
      [businessId],
    )
  ).rows;
  const tech = (a["tech"] ?? {}) as AuditDetail["technical"];
  return {
    id, fetchedAt: String(a["fetched_at"]), url: (a["url"] as string | null) ?? null, httpStatus: (a["http_status"] as number | null) ?? null, https: (a["https"] as boolean | null) ?? null,
    classification: a["classification"] as Classification, priority: a["commercial_priority"] as PriorityLevel, overall: (a["overall_score"] as number | null) ?? null,
    confidence: (a["confidence"] as Confidence | null) ?? null, rubricVersion: String(a["rubric_version"]), durationMs: (a["duration_ms"] as number | null) ?? null,
    categories: (a["category_scores"] ?? {}) as Record<string, CategoryScore>, findings: (a["problems"] ?? []) as Finding[], screenshots: (a["screenshots"] ?? []) as ScreenshotRef[],
    technical: tech, priorityReasons: score?.components.reasons ?? [], priorityScore: score?.total ?? null,
    business: {
      id: businessId, name: String(a["name"]), city: (a["city"] as string | null) ?? null, sector: String(a["sector"]), sectorConfidence: Number(a["sector_confidence"]),
      phone: (a["phone_e164"] as string | null) ?? null, facebookUrl: (a["facebook_url"] as string | null) ?? null, status: String(a["business_status"]),
    },
    history: history.map((h) => ({ id: h.id, fetchedAt: h.fetched_at, classification: h.classification, overall: h.overall_score, priority: h.commercial_priority })),
  };
}
