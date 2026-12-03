import { AGENT_STATUSES, TERMINAL_STATUSES, type SalesStatus } from "./types";

/**
 * Règles métier PURES du Sales Manager. Miroir exact de la base (agency.sales_transition_allowed, agency.sales_settle) : un test compare les 512 combinaisons.
 * Le code seul n'est jamais la dernière ligne de défense : la base refuse aussi ce que ce module interdit.
 */

const EDGES = new Set<string>([
  "interested_new>qualifying", "qualifying>needs_identified", "needs_identified>qualifying", "needs_identified>proposal_to_prepare",
  "proposal_to_prepare>needs_identified", "proposal_to_prepare>proposal_sent", "proposal_sent>negotiation", "proposal_sent>accepted",
  "proposal_sent>proposal_to_prepare", "negotiation>proposal_to_prepare", "negotiation>proposal_sent", "negotiation>accepted",
  "accepted>deposit_expected", "deposit_expected>deposit_partial", "deposit_expected>deposit_confirmed", "deposit_partial>deposit_confirmed",
  "deposit_confirmed>ready_for_onboarding", "ready_for_onboarding>balance_expected", "ready_for_onboarding>paid_in_full", "balance_expected>paid_in_full",
  "paid_in_full>sale_done",
]);
const AGENT_FROM: readonly SalesStatus[] = ["interested_new", "qualifying", "needs_identified", "proposal_to_prepare"];
const LOSE_FROM: readonly SalesStatus[] = ["interested_new", "qualifying", "needs_identified", "proposal_to_prepare", "proposal_sent", "negotiation"];
const CANCEL_FROM: readonly SalesStatus[] = [
  ...LOSE_FROM, "accepted", "deposit_expected", "deposit_partial", "deposit_confirmed", "ready_for_onboarding", "balance_expected", "paid_in_full",
];

/** Un agent ne peut poser que « qualification », « besoins identifiés » et « proposition à préparer », depuis les premiers statuts. Tout le reste est humain. */
export function canSalesTransition(from: SalesStatus, to: SalesStatus, human: boolean): boolean {
  if (from === to) return false;
  if (TERMINAL_STATUSES.includes(from)) return false;
  if (to === "lost") return human && LOSE_FROM.includes(from);
  if (to === "cancelled") return human && CANCEL_FROM.includes(from);
  if (!EDGES.has(`${from}>${to}`)) return false;
  if (!human && !((AGENT_STATUSES as readonly SalesStatus[]).includes(to) && AGENT_FROM.includes(from))) return false;
  return true;
}

export const isTerminal = (s: SalesStatus): boolean => TERMINAL_STATUSES.includes(s);

/** Une opportunité naît d'un prospect « intéressé » (statut d'approche), non exclu, sans opportunité active. */
export function opportunityEligibility(c: { outreachStatus: string | null; suppressed: boolean; hasActiveOpportunity: boolean }): { ok: true } | { ok: false; reason: string } {
  if (c.suppressed) return { ok: false, reason: "le prospect figure sur la liste de suppression" };
  if (c.outreachStatus !== "interested") return { ok: false, reason: `le prospect n'est pas « intéressé » (statut d'approche : ${c.outreachStatus ?? "aucun"})` };
  if (c.hasActiveOpportunity) return { ok: false, reason: "une opportunité est déjà active pour ce prospect" };
  return { ok: true };
}

/**
 * Statut financier justifié par les paiements CONFIRMÉS (miroir de agency.sales_settle). Renvoie le nouveau statut, ou null si rien ne change.
 * Jamais « acompte confirmé » sans seuil atteint, jamais « paiement complet » sans le total.
 */
export function settledStatus(status: SalesStatus, paid: number, required: number, total: number): SalesStatus | null {
  if (status === "deposit_expected") return paid >= required ? "deposit_confirmed" : paid > 0 ? "deposit_partial" : null;
  if (status === "deposit_partial") return paid >= required ? "deposit_confirmed" : null;
  if ((status === "ready_for_onboarding" || status === "balance_expected") && paid >= total) return "paid_in_full";
  return null;
}
