import { InvalidDossierError, validateDossier, type Dossier } from "@/agents/business-research/dossier";
import type { SqlClient } from "@/db/sql";

/** Requêtes de lecture du tableau de bord de la recherche commerciale. Lecture seule : aucune écriture ici. */

export const SORTS = ["completeness_asc", "completeness_desc", "recent", "name"] as const;
export type Sort = (typeof SORTS)[number];
export const SORT_LABEL: Record<Sort, string> = {
  completeness_asc: "Complétude croissante", completeness_desc: "Complétude décroissante", recent: "Plus récents", name: "Nom",
};

export interface Filters {
  q: string;
  status: "complete" | "incomplete" | "";
  sector: string;
  sort: Sort;
}

export interface Stats {
  researched: number;
  complete: number;
  incomplete: number;
  averageCompleteness: number | null;
  pending: number;
  failed: number;
  withConflicts: number;
  awaitingResearch: number;
}

export interface DossierRow {
  id: string;
  businessId: string;
  name: string;
  city: string | null;
  sector: string;
  status: "complete" | "incomplete";
  completeness: number;
  confirmed: number;
  inferred: number;
  unknown: number;
  conflicts: number;
  sources: number;
  createdAt: string;
  url: string | null;
}

const LATEST = `
  select distinct on (d.business_id) d.*
    from agency.research_dossiers d
   order by d.business_id, d.created_at desc, d.id`;

export async function getStats(db: SqlClient): Promise<Stats> {
  const s = (
    await db.query<{ researched: string; complete: string; incomplete: string; avg: string | null; conflicts: string }>(
      `with latest as (${LATEST})
       select count(*) as researched,
              count(*) filter (where status = 'complete') as complete,
              count(*) filter (where status = 'incomplete') as incomplete,
              round(avg(completeness)) as avg,
              count(*) filter (where coalesce((fact_counts->>'conflicts')::int, 0) > 0) as conflicts
         from latest`,
    )
  ).rows[0]!;
  const j = (
    await db.query<{ pending: string; failed: string }>(
      `select count(*) filter (where status in ('queued', 'running')) as pending,
              count(*) filter (where status in ('failed', 'needs_human')) as failed
         from agency.jobs where step = 'research'`,
    )
  ).rows[0]!;
  const awaiting = (
    await db.query<{ n: string }>(
      `select count(*) n from agency.businesses b
        where exists (select 1 from agency.audits a where a.business_id = b.id and a.classification is not null)
          and not exists (select 1 from agency.research_dossiers d where d.business_id = b.id)`,
    )
  ).rows[0]!;
  return {
    researched: Number(s.researched), complete: Number(s.complete), incomplete: Number(s.incomplete), averageCompleteness: s.avg === null ? null : Number(s.avg),
    pending: Number(j.pending), failed: Number(j.failed), withConflicts: Number(s.conflicts), awaitingResearch: Number(awaiting.n),
  };
}

const ORDER: Record<Sort, string> = {
  completeness_asc: "l.completeness asc, b.name",
  completeness_desc: "l.completeness desc, b.name",
  recent: "l.created_at desc, b.name",
  name: "b.name, l.created_at desc",
};

export async function listDossiers(db: SqlClient, f: Filters): Promise<DossierRow[]> {
  const order = ORDER[f.sort] ?? ORDER.completeness_asc; // liste blanche : jamais d'entrée utilisateur dans ORDER BY
  const res = await db.query<{
    id: string; business_id: string; name: string; city: string | null; sector: string; status: "complete" | "incomplete"; completeness: number;
    fact_counts: Record<string, number>; created_at: string; url: string | null;
  }>(
    `with latest as (${LATEST})
     select l.id, l.business_id, b.name, b.city, b.sector, l.status, l.completeness, l.fact_counts, l.created_at, b.website_url as url
       from latest l join agency.businesses b on b.id = l.business_id
      where ($1::text = '' or b.name ilike '%' || $1 || '%' or coalesce(b.city, '') ilike '%' || $1 || '%' or coalesce(b.website_url, '') ilike '%' || $1 || '%')
        and ($2::text = '' or l.status = $2)
        and ($3::text = '' or b.sector = $3)
      order by ${order}
      limit 200`,
    [escapeLike(f.q.trim()), f.status, f.sector],
  );
  return res.rows.map((r) => ({
    id: r.id, businessId: r.business_id, name: r.name, city: r.city, sector: r.sector, status: r.status, completeness: r.completeness,
    confirmed: r.fact_counts["confirmed"] ?? 0, inferred: r.fact_counts["inferred"] ?? 0, unknown: r.fact_counts["unknown"] ?? 0, conflicts: r.fact_counts["conflicts"] ?? 0,
    sources: r.fact_counts["sources"] ?? 0, createdAt: String(r.created_at), url: r.url,
  }));
}

/** Les jokers LIKE saisis par l'utilisateur sont neutralisés : la recherche reste littérale. */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export interface DossierDetail {
  id: string;
  createdAt: string;
  status: "complete" | "incomplete";
  completeness: number;
  /** Null : le dossier stocké n'est pas lisible (version inconnue ou altéré). */
  dossier: Dossier | null;
  unreadable: string | null;
  business: { id: string; name: string; city: string | null; sector: string; status: string; websiteUrl: string | null; prospectSource: string };
  history: { id: string; createdAt: string; completeness: number; status: "complete" | "incomplete" }[];
  pendingJob: boolean;
}

export async function getDossier(db: SqlClient, id: string): Promise<DossierDetail | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const d = (
    await db.query<{ id: string; business_id: string; status: "complete" | "incomplete"; completeness: number; dossier: unknown; created_at: string }>(
      "select id, business_id, status, completeness, dossier, created_at from agency.research_dossiers where id = $1",
      [id],
    )
  ).rows[0];
  if (!d) return null;
  const b = (
    await db.query<{ id: string; name: string; city: string | null; sector: string; status: string; website_url: string | null; source: string }>(
      "select id, name, city, sector, status, website_url, source from agency.businesses where id = $1",
      [d.business_id],
    )
  ).rows[0]!;
  const history = (
    await db.query<{ id: string; created_at: string; completeness: number; status: "complete" | "incomplete" }>(
      "select id, created_at, completeness, status from agency.research_dossiers where business_id = $1 order by created_at desc, id",
      [d.business_id],
    )
  ).rows;
  const pending = (
    await db.query<{ n: string }>("select count(*) n from agency.jobs where step = 'research' and business_id = $1 and status in ('queued', 'running')", [d.business_id])
  ).rows[0]!;
  let dossier: Dossier | null = null;
  let unreadable: string | null = null;
  try {
    dossier = validateDossier(d.dossier); // un dossier altéré ou d'une version inconnue n'est jamais affiché comme valide
  } catch (e) {
    unreadable = e instanceof InvalidDossierError ? e.message : "Dossier illisible.";
  }
  return {
    id, createdAt: String(d.created_at), status: d.status, completeness: d.completeness, dossier, unreadable,
    business: { id: b.id, name: b.name, city: b.city, sector: b.sector, status: b.status, websiteUrl: b.website_url, prospectSource: b.source },
    history: history.map((h) => ({ id: h.id, createdAt: String(h.created_at), completeness: h.completeness, status: h.status })),
    pendingJob: Number(pending.n) > 0,
  };
}
