import type { JobStep } from "@/core/jobs";
import { STEP_ZONE } from "@/core/jobs";
import { PERMISSIONS, type ApprovalType, type Permission, type Role } from "./types";

/**
 * Matrice rôles → droits. MIROIR de la table SQL `agency.cmd_role_permissions` : un test compare les deux jusqu'au dernier droit.
 * La base fait foi (déclencheurs) ; cette copie ne sert qu'à masquer les boutons et à refuser tôt avec un message clair.
 * Rappel : l'identité est celle DÉCLARÉE dans la base, pas une authentification. Ces rôles préparent l'authentification réelle, ils ne la remplacent pas.
 */
const ALL: readonly Permission[] = PERMISSIONS;
const READ: readonly Permission[] = ["dashboard.view", "agents.view", "tasks.view", "approvals.view", "incidents.view", "projects.view", "analytics.view", "search.use", "notifications.view"];
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  super_admin: ALL,
  admin: ALL.filter((p) => p !== "team.manage"),
  sales_manager: [...READ, "approvals.decide.outreach", "approvals.decide.sales", "finance.view", "finance.confirm", "analytics.export", "team.view"],
  tech_manager: [...READ, "tasks.dispatch", "tasks.control", "approvals.decide.builder", "incidents.manage", "team.view"],
  project_manager: [...READ, "approvals.decide.onboarding"],
  observer: READ,
};

export function can(role: Role | null | undefined, permission: Permission): boolean {
  return role ? ROLE_PERMISSIONS[role].includes(permission) : false;
}
export const decideRight = (type: ApprovalType): Permission =>
  ({ build_review: "approvals.decide.builder", outreach_message: "approvals.decide.outreach", quote_version: "approvals.decide.sales", handoff: "approvals.decide.sales", spec_version: "approvals.decide.onboarding" } as const)[type];

/** Étapes qu'un humain peut planifier depuis le centre : travail de préparation, ciblé sur un prospect. Tout le reste se lance depuis son module. */
export const MANUAL_DISPATCH_STEPS: readonly JobStep[] = ["audit", "research", "build_demo"];
/** `provision` crée de l'infrastructure chez un client : jamais depuis le centre de contrôle, jamais par l'orchestrateur. */
export const FORBIDDEN_STEPS: readonly JobStep[] = ["provision"];
/** Prospects pour lesquels aucune tâche ne doit être relancée ni planifiée. */
export const STOPPED_BUSINESS_STATUSES: readonly string[] = ["excluded", "refused", "suspended", "dormant", "demo_expired"];
export const MAX_MANUAL_RELAUNCHES = 3;
export const DEFAULT_HEALTH_WINDOW_HOURS = 24;
export const STUCK_AFTER_MINUTES = 30;
export const DISPATCH_VERSION = "cmd-1";

export interface RelaunchContext {
  step: JobStep;
  status: string;
  errorClass: string | null;
  businessStatus: string | null;
  businessId: string | null;
  priorRelaunches: number;
  equivalentActive: boolean;
}
/** Règles de relance d'une tâche échouée. Renvoie la raison du refus, ou null si la relance est permise. */
export function relaunchRefusal(c: RelaunchContext): string | null {
  if ((FORBIDDEN_STEPS as readonly string[]).includes(c.step) || STEP_ZONE[c.step] === "production") return "Cette étape n'est jamais relancée depuis le centre de contrôle.";
  if (c.status !== "failed") return "Seule une tâche échouée peut être relancée.";
  if (c.errorClass === "permanent") return "Erreur permanente : relancer à l'identique donnerait le même échec. Corrigez la cause, puis planifiez une nouvelle tâche.";
  if (c.businessId && c.businessStatus && STOPPED_BUSINESS_STATUSES.includes(c.businessStatus)) return `Le prospect est arrêté (${c.businessStatus}) : aucune relance.`;
  if (c.priorRelaunches >= MAX_MANUAL_RELAUNCHES) return `Limite de ${MAX_MANUAL_RELAUNCHES} relances manuelles atteinte : traitez l'incident.`;
  if (c.equivalentActive) return "Une tâche équivalente est déjà en file ou en cours.";
  return null;
}
export interface DispatchContext { step: JobStep; businessId: string | null; businessStatus: string | null; equivalentActive: boolean; hasPrerequisite: boolean }
export function dispatchRefusal(c: DispatchContext): string | null {
  if ((FORBIDDEN_STEPS as readonly string[]).includes(c.step)) return "Étape interdite au centre de contrôle.";
  if (!MANUAL_DISPATCH_STEPS.includes(c.step)) return "Étape non planifiable depuis le centre de contrôle : elle se lance depuis son module.";
  if (!c.businessId) return "Un prospect est requis.";
  if (!c.businessStatus) return "Prospect introuvable.";
  if (STOPPED_BUSINESS_STATUSES.includes(c.businessStatus)) return `Le prospect est arrêté (${c.businessStatus}).`;
  if (c.equivalentActive) return "Une tâche équivalente est déjà en file ou en cours.";
  if (!c.hasPrerequisite) return c.step === "build_demo" ? "Aucun dossier de recherche complet : la démonstration ne se construit pas sur des informations manquantes." : "Prérequis manquant.";
  return null;
}
