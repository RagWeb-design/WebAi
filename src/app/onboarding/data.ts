import type { ProjectSummary } from "@/agents/client-onboarding/repository";
import { PROJECT_STATUSES, PROJECT_STATUS_LABEL, TERMINAL, type ProjectStatus } from "@/agents/client-onboarding/types";

export { PROJECT_STATUSES, PROJECT_STATUS_LABEL };
export const SORTS = ["attention", "recent", "name", "amount"] as const;
export type Sort = (typeof SORTS)[number];
export const SORT_LABEL: Record<Sort, string> = { attention: "À traiter d'abord", recent: "Activité récente", name: "Nom", amount: "Montant" };
export interface Filters { q: string; status: ProjectStatus | ""; sort: Sort; open: boolean }

/** Ce qui attend un acte humain passe devant. */
const ATTENTION: ProjectStatus[] = ["launched", "launch_ready", "client_validation", "specification", "collecting", "testing", "development", "intake", "delivered", "cancelled"];
export function applyFilters(rows: ProjectSummary[], f: Filters): ProjectSummary[] {
  const q = f.q.trim().toLowerCase();
  const out = rows.filter((r) => (q === "" || r.companyName.toLowerCase().includes(q) || r.reference.toLowerCase().includes(q))
    && (f.status === "" || r.status === f.status) && (!f.open || !TERMINAL.includes(r.status)));
  const cmp: Record<Sort, (a: ProjectSummary, b: ProjectSummary) => number> = {
    attention: (a, b) => (a.blockedReason ? 0 : 1) - (b.blockedReason ? 0 : 1) || ATTENTION.indexOf(a.status) - ATTENTION.indexOf(b.status) || a.companyName.localeCompare(b.companyName),
    recent: (a, b) => b.statusChangedAt.localeCompare(a.statusChangedAt),
    name: (a, b) => a.companyName.localeCompare(b.companyName),
    amount: (a, b) => b.total - a.total,
  };
  return [...out].sort(cmp[f.sort]);
}

/** Indicateurs du tableau de bord (calculés sur les résumés : lecture seule). */
export function dashboard(rows: ProjectSummary[], newDossiers: number) {
  const open = rows.filter((r) => !TERMINAL.includes(r.status));
  return {
    active: open.length,
    newDossiers,
    missingInfo: open.filter((r) => r.infoMissing > 0).length,
    specsPending: open.filter((r) => r.status === "specification" || (r.status === "collecting" && r.specStatus === "draft")).length,
    inDevelopment: rows.filter((r) => r.status === "development").length,
    validationsPending: open.filter((r) => r.pendingValidations > 0 || r.status === "client_validation").length,
    blocked: open.filter((r) => r.blockedReason !== null || r.tasksBlocked > 0).length,
    readyForDelivery: rows.filter((r) => r.readyForDelivery).length,
    delivered: rows.filter((r) => r.status === "delivered").length,
  };
}
