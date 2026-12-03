import { LIFECYCLE, PROJECT_STATUSES, type ProjectStatus } from "./types";

/** Règles pures du cycle de vie. Miroir de agency.onb_transition_allowed (une même table de vérité est testée contre la base). */

export const rank = (s: ProjectStatus): number | null => {
  const i = LIFECYCLE.indexOf(s);
  return i < 0 ? null : i + 1;
};

/** Étapes que l'AGENT peut avancer seul : l'accueil et la collecte. Tout le reste est un acte humain. */
export const AGENT_ADVANCES: readonly ProjectStatus[] = ["collecting", "specification"];

export function canTransition(from: ProjectStatus, to: ProjectStatus, human: boolean): boolean {
  if (from === to || from === "delivered" || from === "cancelled") return false;
  if (to === "cancelled") return human;
  const f = rank(from);
  const t = rank(to);
  if (f === null || t === null) return false;
  if (t === f + 1) return human || AGENT_ADVANCES.includes(to);
  if (!human) return false;
  return (["testing", "client_validation", "launch_ready"].includes(from) && to === "development") || (from === "specification" && to === "collecting") || (from === "launch_ready" && to === "client_validation");
}

export function nextStatus(s: ProjectStatus): ProjectStatus | null {
  const r = rank(s);
  return r === null || r >= LIFECYCLE.length ? null : LIFECYCLE[r]!;
}

export const isTerminal = (s: ProjectStatus): boolean => s === "delivered" || s === "cancelled";
export const ALL_PAIRS: readonly [ProjectStatus, ProjectStatus][] = PROJECT_STATUSES.flatMap((a) => PROJECT_STATUSES.map((b) => [a, b] as [ProjectStatus, ProjectStatus]));

/** Tranche de la progression globale (0–100) selon le statut. */
export function progressOf(s: ProjectStatus): number {
  const r = rank(s);
  return r === null ? 0 : Math.round(((r - 1) / (LIFECYCLE.length - 1)) * 100);
}
