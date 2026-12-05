import { STEP_LABEL, TASK_STATUS_LABEL } from "@/agents/agency-orchestrator/types";
import type { Classification } from "@/agents/website-auditor/types";
import type { JobStatus, JobStep } from "@/core/jobs";
import type { LeadStatus } from "@/core/status";
import type { SqlClient } from "@/db/sql";

/**
 * Données du tableau de bord d'accueil. Tout vient de la base (lecture seule) : aucun chiffre n'est calculé à partir de valeurs inventées.
 * Chaque bloc est chargé séparément : si l'un échoue, les autres s'affichent et le bloc concerné l'indique.
 */

/** Le couloir du prospect : regroupement des statuts de la chaîne commerciale (référence : `PIPELINE` dans `src/core/status.ts`). */
export const LANE: { key: string; label: string; statuses: readonly LeadStatus[] }[] = [
  { key: "detected", label: "Détecté", statuses: ["detected"] },
  { key: "analyzed", label: "Analysé", statuses: ["analyzed"] },
  { key: "demo", label: "Démo", statuses: ["demo_created"] },
  { key: "proposal", label: "Proposition", statuses: ["proposal_presented", "interested"] },
  { key: "agreement", label: "Accord", statuses: ["accepted", "package_ready", "deposit_confirmed"] },
  { key: "delivery", label: "Livraison", statuses: ["client_accounts_ready", "domain_purchased", "vercel_ready", "supabase_ready", "staging_deployed", "staging_validated", "balance_confirmed", "live", "delivered", "maintenance"] },
];

export interface LaneData { steps: { key: string; label: string; count: number }[]; total: number; outOfLane: number }

export async function loadLane(db: SqlClient): Promise<LaneData> {
  const rows = (await db.query<{ status: string; n: number }>("select status, count(*)::int as n from agency.businesses group by status")).rows;
  const by = new Map(rows.map((r) => [r.status, Number(r.n)]));
  const inLane = new Set<string>(LANE.flatMap((l) => l.statuses));
  const steps = LANE.map((l) => ({ key: l.key, label: l.label, count: l.statuses.reduce((a, s) => a + (by.get(s) ?? 0), 0) }));
  const total = rows.reduce((a, r) => a + Number(r.n), 0);
  const outOfLane = rows.filter((r) => !inLane.has(r.status)).reduce((a, r) => a + Number(r.n), 0);
  return { steps, total, outOfLane };
}

export interface RecentProspect { id: string; name: string; city: string | null; status: string; createdAt: string; auditId: string | null; classification: Classification | null; overall: number | null }

export async function loadRecentProspects(db: SqlClient, limit = 5): Promise<RecentProspect[]> {
  const res = await db.query<{ id: string; name: string; city: string | null; status: string; created_at: string; audit_id: string | null; classification: Classification | null; overall_score: number | null }>(
    `select b.id, b.name, b.city, b.status, b.created_at, a.id as audit_id, a.classification, a.overall_score
       from agency.businesses b
       left join lateral (select id, classification, overall_score from agency.audits where business_id = b.id and classification is not null order by fetched_at desc limit 1) a on true
      order by b.created_at desc limit $1`,
    [limit],
  );
  return res.rows.map((r) => ({ id: r.id, name: r.name, city: r.city, status: r.status, createdAt: r.created_at, auditId: r.audit_id, classification: r.classification, overall: r.overall_score }));
}

const EVENT_LABEL: Record<string, string> = {
  "prospector.business_created": "Nouveau prospect enregistré",
  "auditor.audit_completed": "Audit terminé",
  "builder.build_saved": "Site de démonstration généré",
  "research.dossier_saved": "Dossier de recherche enregistré",
  "lead.status_changed": "Statut d'un prospect modifié",
  "assistant.run_finished": "Demande exécutée par l'assistant",
  "assistant.whatsapp_opened": "WhatsApp ouvert depuis WebAI",
};
export interface Activity { label: string; known: boolean; type: string; at: string; business: string | null }

export async function loadActivity(db: SqlClient, limit = 6): Promise<Activity[]> {
  const res = await db.query<{ type: string; at: string; name: string | null }>(
    "select e.type, e.at, b.name from agency.events e left join agency.businesses b on b.id = e.business_id order by e.at desc, e.id desc limit $1",
    [limit],
  );
  return res.rows.map((r) => ({ label: EVENT_LABEL[r.type] ?? r.type, known: r.type in EVENT_LABEL, type: r.type, at: r.at, business: r.name }));
}

export interface JobsData { queued: number; running: number; needsAttention: number; active: { step: string; status: string; at: string; business: string | null }[] }

export async function loadJobs(db: SqlClient): Promise<JobsData> {
  const counts = (await db.query<{ status: string; n: number }>("select status, count(*)::int as n from agency.jobs where status in ('queued', 'running', 'failed', 'needs_human') group by status")).rows;
  const n = (s: string) => Number(counts.find((c) => c.status === s)?.n ?? 0);
  const active = (
    await db.query<{ step: JobStep; status: JobStatus; created_at: string; name: string | null }>(
      `select j.step, j.status, j.created_at, b.name from agency.jobs j left join agency.businesses b on b.id = j.business_id
        where j.status in ('queued', 'running') order by (j.status = 'running') desc, j.created_at desc limit 5`,
    )
  ).rows.map((r) => ({ step: STEP_LABEL[r.step] ?? r.step, status: TASK_STATUS_LABEL[r.status] ?? r.status, at: r.created_at, business: r.name }));
  return { queued: n("queued"), running: n("running"), needsAttention: n("failed") + n("needs_human"), active };
}
