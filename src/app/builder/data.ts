import type { ValidationReport } from "@/agents/website-builder/engine";
import type { SiteConfig } from "@/agents/website-builder/config";
import type { SqlClient } from "@/db/sql";

/** Requêtes de lecture du tableau de bord du Website Builder. Lecture seule : aucune écriture ici. */

export type GenState = "not_started" | "queued" | "running" | "built" | "failed" | "needs_human";
export const GEN_LABEL: Record<GenState, string> = {
  not_started: "Non lancée", queued: "En attente", running: "En cours", built: "Générée", failed: "Échec", needs_human: "Humain requis",
};
export const SORTS = ["priority", "completeness_desc", "recent", "name"] as const;
export type Sort = (typeof SORTS)[number];
export const SORT_LABEL: Record<Sort, string> = { priority: "À traiter d'abord", completeness_desc: "Complétude décroissante", recent: "Plus récentes", name: "Nom" };

export interface Filters {
  q: string;
  state: GenState | "";
  review: "pending" | "validated" | "needs_fix" | "";
  sort: Sort;
}

export interface Stats {
  toGenerate: number;
  built: number;
  validated: number;
  needsFix: number;
  awaitingReview: number;
  pending: number;
  failed: number;
  withProblems: number;
}

export interface BuildRow {
  businessId: string;
  name: string;
  city: string | null;
  sector: string;
  dossierId: string;
  completeness: number;
  dossierStatus: "complete" | "incomplete";
  state: GenState;
  jobError: string | null;
  buildId: string | null;
  version: number | null;
  verdict: string | null;
  review: "pending" | "validated" | "needs_fix" | null;
  template: string | null;
  partial: boolean;
  builtAt: string | null;
}

const BASE = `
  with latest_d as (select distinct on (business_id) * from agency.research_dossiers order by business_id, created_at desc, id),
       latest_b as (select distinct on (business_id) * from agency.site_builds order by business_id, version desc),
       latest_j as (select distinct on (business_id) * from agency.jobs where step = 'build_demo' order by business_id, created_at desc, id)`;

export async function getStats(db: SqlClient): Promise<Stats> {
  const r = (
    await db.query<Record<string, string>>(
      `${BASE}
       select count(*) filter (where b.id is null and coalesce(j.status, '') not in ('queued', 'running')) as to_generate,
              count(b.id) as built,
              count(*) filter (where b.review_status = 'validated') as validated,
              count(*) filter (where b.review_status = 'needs_fix') as needs_fix,
              count(*) filter (where b.review_status = 'pending') as awaiting,
              count(*) filter (where j.status in ('queued', 'running')) as pending,
              count(*) filter (where j.status in ('failed', 'needs_human') and (b.id is null or j.created_at > b.created_at)) as failed,
              count(*) filter (where b.verdict in ('failed', 'partial', 'passed_with_warnings')) as problems
         from latest_d d left join latest_b b on b.business_id = d.business_id left join latest_j j on j.business_id = d.business_id`,
    )
  ).rows[0]!;
  return {
    toGenerate: Number(r["to_generate"]), built: Number(r["built"]), validated: Number(r["validated"]), needsFix: Number(r["needs_fix"]), awaitingReview: Number(r["awaiting"]),
    pending: Number(r["pending"]), failed: Number(r["failed"]), withProblems: Number(r["problems"]),
  };
}

const ORDER: Record<Sort, string> = {
  priority: "case when j.status in ('failed', 'needs_human') then 0 when b.id is null then 1 when b.review_status = 'pending' then 2 when b.review_status = 'needs_fix' then 3 else 4 end, d.completeness desc, bs.name",
  completeness_desc: "d.completeness desc, bs.name",
  recent: "coalesce(b.created_at, d.created_at) desc, bs.name",
  name: "bs.name",
};

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function listBuilds(db: SqlClient, f: Filters): Promise<BuildRow[]> {
  const order = ORDER[f.sort] ?? ORDER.priority; // liste blanche : jamais d'entrée utilisateur dans ORDER BY
  const res = await db.query<{
    business_id: string; name: string; city: string | null; sector: string; dossier_id: string; completeness: number; dossier_status: "complete" | "incomplete";
    job_status: string | null; last_error: string | null; build_id: string | null; version: number | null; verdict: string | null; review_status: "pending" | "validated" | "needs_fix" | null;
    template_slug: string | null; partial: boolean | null; built_at: string | null; job_created: string | null; build_created: string | null;
  }>(
    `${BASE}
     select bs.id as business_id, bs.name, bs.city, bs.sector, d.id as dossier_id, d.completeness, d.status as dossier_status,
            j.status as job_status, j.last_error, b.id as build_id, b.version, b.verdict, b.review_status, b.template_slug, b.partial, b.created_at as built_at,
            j.created_at as job_created, b.created_at as build_created
       from latest_d d
       join agency.businesses bs on bs.id = d.business_id
       left join latest_b b on b.business_id = d.business_id
       left join latest_j j on j.business_id = d.business_id
      where ($1::text = '' or bs.name ilike '%' || $1 || '%' or coalesce(bs.city, '') ilike '%' || $1 || '%')
        and ($2::text = '' or b.review_status = $2)
      order by ${order}
      limit 200`,
    [escapeLike(f.q.trim()), f.review],
  );
  const rows = res.rows.map((r): BuildRow => {
    const jobNewer = r.job_created !== null && (r.build_created === null || new Date(r.job_created) > new Date(r.build_created));
    const state: GenState =
      r.job_status === "running" ? "running" : r.job_status === "queued" ? "queued"
      : jobNewer && r.job_status === "failed" ? "failed" : jobNewer && r.job_status === "needs_human" ? "needs_human"
      : r.build_id ? "built" : "not_started";
    return {
      businessId: r.business_id, name: r.name, city: r.city, sector: r.sector, dossierId: r.dossier_id, completeness: r.completeness, dossierStatus: r.dossier_status, state,
      jobError: jobNewer ? r.last_error : null, buildId: r.build_id, version: r.version, verdict: r.verdict, review: r.review_status, template: r.template_slug, partial: r.partial ?? false,
      builtAt: r.built_at ? String(r.built_at) : null,
    };
  });
  return f.state === "" ? rows : rows.filter((r) => r.state === f.state);
}

export interface BuildDetail {
  id: string;
  businessId: string;
  version: number;
  createdAt: string;
  verdict: string;
  partial: boolean;
  completeness: number;
  templateSlug: string;
  templateVersion: string;
  previewKey: string;
  review: "pending" | "validated" | "needs_fix";
  reviewNote: string | null;
  reviewedAt: string | null;
  durationMs: number | null;
  dossierId: string;
  validation: ValidationReport | null;
  config: SiteConfig | null;
  screenshots: { viewport: "mobile" | "tablet" | "desktop"; mode: "review" | "share"; path: string }[];
  files: { path: string; mode: "review" | "share"; bytes: number; sha256: string }[];
  isLatest: boolean;
  siteStatus: string | null;
  expiresAt: string | null;
  business: { id: string; name: string; city: string | null; sector: string; status: string };
  history: { id: string; version: number; createdAt: string; verdict: string; review: string; template: string }[];
  job: { status: string; error: string | null; attempts: number; maxAttempts: number } | null;
}

export async function getBuild(db: SqlClient, id: string): Promise<BuildDetail | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const b = (await db.query<Record<string, unknown>>("select * from agency.site_builds where id = $1", [id])).rows[0];
  if (!b) return null;
  const businessId = String(b["business_id"]);
  const biz = (await db.query<{ id: string; name: string; city: string | null; sector: string; status: string }>("select id, name, city, sector, status from agency.businesses where id = $1", [businessId])).rows[0]!;
  const history = (await db.query<{ id: string; version: number; created_at: string; verdict: string; review_status: string; template_slug: string }>(
    "select id, version, created_at, verdict, review_status, template_slug from agency.site_builds where business_id = $1 order by version desc", [businessId])).rows;
  const sc = (await db.query<{ status: string; expires_at: string | null }>("select status, expires_at from agency.site_configs where id = $1", [String(b["site_config_id"])])).rows[0];
  const job = (await db.query<{ status: string; last_error: string | null; attempts: number; max_attempts: number }>(
    "select status, last_error, attempts, max_attempts from agency.jobs where step = 'build_demo' and business_id = $1 order by created_at desc, id limit 1", [businessId])).rows[0];
  const latest = Math.max(...history.map((h) => h.version));
  return {
    id, businessId, version: Number(b["version"]), createdAt: String(b["created_at"]), verdict: String(b["verdict"]), partial: Boolean(b["partial"]), completeness: Number(b["completeness"]),
    templateSlug: String(b["template_slug"]), templateVersion: String(b["template_version"]), previewKey: String(b["preview_key"]), review: b["review_status"] as BuildDetail["review"],
    reviewNote: (b["review_note"] as string | null) ?? null, reviewedAt: b["reviewed_at"] ? String(b["reviewed_at"]) : null, durationMs: (b["duration_ms"] as number | null) ?? null, dossierId: String(b["dossier_id"]),
    validation: (b["validation"] as ValidationReport | null) ?? null, config: (b["config"] as SiteConfig | null) ?? null,
    screenshots: (b["screenshots"] ?? []) as BuildDetail["screenshots"], files: (b["files"] ?? []) as BuildDetail["files"], isLatest: Number(b["version"]) === latest,
    siteStatus: sc?.status ?? null, expiresAt: sc?.expires_at ? String(sc.expires_at) : null, business: biz,
    history: history.map((h) => ({ id: h.id, version: h.version, createdAt: String(h.created_at), verdict: h.verdict, review: h.review_status, template: h.template_slug })),
    job: job ? { status: job.status, error: job.last_error, attempts: job.attempts, maxAttempts: job.max_attempts } : null,
  };
}
