import type { PipelineRow } from "@/agents/sales-manager/repository";
import { STATUSES, STATUS_LABEL, TERMINAL_STATUSES, type SalesStatus } from "@/agents/sales-manager/types";

/** Filtres et tris du tableau de bord (calculés sur le résultat de SalesRepository.pipeline() : lecture seule). */
export const SORTS = ["attention", "recent", "name", "amount"] as const;
export type Sort = (typeof SORTS)[number];
export const SORT_LABEL: Record<Sort, string> = { attention: "À traiter d'abord", recent: "Activité récente", name: "Nom", amount: "Montant" };
export { STATUSES, STATUS_LABEL };

export interface Filters { q: string; status: SalesStatus | ""; sort: Sort; open: boolean }

/** Ordre de traitement : ce qui attend un acte humain d'abord. */
const ATTENTION: SalesStatus[] = [
  "deposit_partial", "deposit_expected", "balance_expected", "proposal_to_prepare", "negotiation", "accepted", "deposit_confirmed", "proposal_sent", "needs_identified", "qualifying", "interested_new",
  "ready_for_onboarding", "paid_in_full", "sale_done", "lost", "cancelled",
];

export function applyFilters(rows: PipelineRow[], f: Filters): PipelineRow[] {
  const q = f.q.trim().toLowerCase();
  const out = rows.filter((r) => (q === "" || r.companyName.toLowerCase().includes(q) || (r.quoteNumber ?? "").toLowerCase().includes(q))
    && (f.status === "" || r.status === f.status) && (!f.open || !TERMINAL_STATUSES.includes(r.status)));
  const cmp: Record<Sort, (a: PipelineRow, b: PipelineRow) => number> = {
    attention: (a, b) => ATTENTION.indexOf(a.status) - ATTENTION.indexOf(b.status) || a.companyName.localeCompare(b.companyName),
    recent: (a, b) => b.statusChangedAt.localeCompare(a.statusChangedAt),
    name: (a, b) => a.companyName.localeCompare(b.companyName),
    amount: (a, b) => (b.total ?? 0) - (a.total ?? 0),
  };
  return [...out].sort(cmp[f.sort]);
}
