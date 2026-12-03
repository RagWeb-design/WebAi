import type { AgentId } from "@/core/agent";
import type { JobStatus, JobStep } from "@/core/jobs";

/**
 * Agency Command Center : l'orchestrateur n'est PAS un neuvième agent (il n'est pas dans AGENTS) : c'est la couche de supervision au-dessus de la file
 * existante `agency.jobs`. Il ne possède aucune autorisation propre : il ne fait qu'appeler `agency.enqueue_job` pour des étapes déjà permises aux
 * agents, et lit ce que les autres modules ont écrit.
 */

export const ROLES = ["super_admin", "admin", "sales_manager", "tech_manager", "project_manager", "observer"] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABEL: Record<Role, string> = {
  super_admin: "Super administrateur", admin: "Administrateur", sales_manager: "Responsable commercial",
  tech_manager: "Responsable technique", project_manager: "Chef de projet", observer: "Observateur",
};

export const PERMISSIONS = [
  "dashboard.view", "agents.view", "tasks.view", "tasks.dispatch", "tasks.control",
  "approvals.view", "approvals.decide.builder", "approvals.decide.outreach", "approvals.decide.sales", "approvals.decide.onboarding",
  "finance.view", "finance.confirm", "incidents.view", "incidents.manage", "projects.view",
  "analytics.view", "analytics.export", "team.view", "team.manage", "search.use", "notifications.view",
] as const;
export type Permission = (typeof PERMISSIONS)[number];
export const PERMISSION_LABEL: Record<Permission, string> = {
  "dashboard.view": "Voir le tableau de bord", "agents.view": "Voir les agents", "tasks.view": "Voir les tâches", "tasks.dispatch": "Planifier une tâche",
  "tasks.control": "Suspendre, annuler, relancer une tâche", "approvals.view": "Voir les validations",
  "approvals.decide.builder": "Décider : démonstrations", "approvals.decide.outreach": "Décider : messages", "approvals.decide.sales": "Décider : devis et transferts",
  "approvals.decide.onboarding": "Décider : cahiers des charges", "finance.view": "Voir les chiffres financiers",
  "finance.confirm": "Confirmer un paiement (dans Ventes)", "incidents.view": "Voir les incidents", "incidents.manage": "Traiter les incidents",
  "projects.view": "Voir les projets", "analytics.view": "Voir les analyses", "analytics.export": "Exporter en CSV", "team.view": "Voir l'équipe",
  "team.manage": "Gérer l'équipe et les rôles", "search.use": "Rechercher", "notifications.view": "Voir les notifications",
};

export const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const SEVERITY_LABEL: Record<Severity, string> = { critical: "Critique", high: "Élevée", medium: "Moyenne", low: "Faible", info: "Information" };
export const INCIDENT_STATUSES = ["open", "acknowledged", "resolved"] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];
export const INCIDENT_STATUS_LABEL: Record<IncidentStatus, string> = { open: "Ouvert", acknowledged: "Pris en compte", resolved: "Résolu" };
export const INCIDENT_SOURCES = ["job_failed", "job_needs_human", "job_stuck", "job_expired", "dependency_missing", "data_inconsistency", "validation_failed", "forbidden_attempt", "agent_error", "manual"] as const;
export type IncidentSource = (typeof INCIDENT_SOURCES)[number];
export const INCIDENT_SOURCE_LABEL: Record<IncidentSource, string> = {
  job_failed: "Tâche échouée", job_needs_human: "Intervention humaine requise", job_stuck: "Tâche bloquée", job_expired: "Délai dépassé (bail expiré)",
  dependency_missing: "Dépendance manquante", data_inconsistency: "Incohérence de données", validation_failed: "Échec de validation",
  forbidden_attempt: "Opération interdite tentée", agent_error: "Erreur d'agent", manual: "Signalement manuel",
};

export const TASK_STATUS_LABEL: Record<JobStatus | "held", string> = {
  queued: "En file", running: "En cours", done: "Terminée", failed: "Échouée", needs_human: "Attente humaine", cancelled: "Annulée", held: "Suspendue",
};
export const STEP_LABEL: Record<JobStep, string> = {
  discover: "Découverte", audit: "Audit", research: "Recherche", build_demo: "Création de la démonstration", publish_demo: "Publication de la démonstration",
  draft_outreach: "Brouillon de message", follow_up: "Suivi commercial", prepare_package: "Préparation du projet", provision: "Mise en production", purge_demo: "Purge de démonstration",
};

/** État OPÉRATIONNEL : ce que l'agent fait maintenant. Indépendant de sa santé technique. */
export const OPERATIONAL_STATES = ["working", "waiting", "available", "not_wired"] as const;
export type OperationalState = (typeof OPERATIONAL_STATES)[number];
export const OPERATIONAL_LABEL: Record<OperationalState, string> = { working: "En cours de travail", waiting: "Tâches en attente", available: "Disponible", not_wired: "Non branché" };
/** État de SANTÉ technique : fiabilité observée sur la fenêtre récente. Indépendant de la charge de travail. */
export const HEALTH_STATES = ["healthy", "degraded", "failing", "unknown"] as const;
export type HealthState = (typeof HEALTH_STATES)[number];
export const HEALTH_LABEL: Record<HealthState, string> = { healthy: "Sain", degraded: "Dégradé", failing: "En erreur", unknown: "Inconnu" };

export interface AgentStats {
  agentId: AgentId;
  running: number;
  queued: number;
  held: number;
  needsHuman: number;
  stuck: number;
  /** Tentatives terminées sur la fenêtre de santé. */
  window: { done: number; retry: number; failed: number; expired: number; needsHuman: number };
  total: { done: number; failed: number; attempts: number };
  avgDurationMs: number | null;
  lastActivityAt: string | null;
  lastError: { at: string; message: string } | null;
}

export type ApprovalType = "build_review" | "outreach_message" | "quote_version" | "handoff" | "spec_version";
export const APPROVAL_TYPE_LABEL: Record<ApprovalType | "payment" | "delivery" | "share", string> = {
  build_review: "Validation de démonstration", outreach_message: "Message à valider", quote_version: "Devis à valider", handoff: "Dossier de transfert",
  spec_version: "Cahier des charges", payment: "Confirmation de paiement", delivery: "Livraison", share: "Autorisation de partage",
};
export const APPROVAL_DECISIONS = ["approved", "rejected", "correction_requested", "suspended", "released"] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];
export const APPROVAL_DECISION_LABEL: Record<ApprovalDecision, string> = { approved: "Approuvée", rejected: "Refusée", correction_requested: "Correction demandée", suspended: "Suspendue", released: "Suspension levée" };

export interface Actor { userId: string; role: Role | null; displayName: string | null }
