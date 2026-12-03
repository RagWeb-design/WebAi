/**
 * Types du Client Onboarding & Deployment (agent 8). L'agent PRÉPARE : accueil du dossier commercial validé, collecte, cahier des charges (brouillon), plan de
 * réalisation, contrats d'infrastructure, liste de contrôles, dossier de livraison. Il ne valide rien au nom du client, ne confirme aucun paiement, ne crée aucun
 * compte, n'achète aucun domaine, ne déploie rien. Chaque acte engageant est humain, et la base le fait respecter.
 */

export const PROJECT_STATUSES = [
  "intake", "collecting", "specification", "development", "testing", "client_validation", "launch_ready", "launched", "delivered", "cancelled",
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = {
  intake: "Dossier reçu", collecting: "Collecte des informations", specification: "Cahier des charges", development: "Développement", testing: "Tests",
  client_validation: "Validation du client", launch_ready: "Prêt pour la mise en production", launched: "Mis en production", delivered: "Livré", cancelled: "Annulé",
};
/** Statuts actifs, dans l'ordre du cycle de vie (miroir de agency.onb_status_rank). */
export const LIFECYCLE: readonly ProjectStatus[] = PROJECT_STATUSES.filter((s) => s !== "cancelled");
export const TERMINAL: readonly ProjectStatus[] = ["delivered", "cancelled"];

export const INFO_KEYS = [
  "commercial_name", "logo", "brand_identity", "company_presentation", "products_services", "prices", "media", "contacts", "address", "opening_hours",
  "social_networks", "booking_order_info", "wanted_pages", "languages", "legal_mentions",
] as const;
export type InfoKey = (typeof INFO_KEYS)[number];
export const INFO_STATUSES = ["verified", "to_verify", "missing", "not_applicable"] as const;
export type InfoStatus = (typeof INFO_STATUSES)[number];
export const INFO_STATUS_LABEL: Record<InfoStatus, string> = { verified: "Reçu et vérifié", to_verify: "Reçu, à vérifier", missing: "Manquant", not_applicable: "Non applicable" };
export const INFO_SOURCES = ["sales_handoff", "client_statement", "client_document", "human_entry"] as const;
export type InfoSource = (typeof INFO_SOURCES)[number];
export const INFO_SOURCE_LABEL: Record<InfoSource, string> = { sales_handoff: "Dossier commercial", client_statement: "Déclaration du client", client_document: "Document du client", human_entry: "Saisie humaine" };

export const PHASES = ["preparation", "architecture", "design", "frontend", "backend", "integrations", "content", "tests", "client_validation", "corrections", "delivery_prep"] as const;
export type Phase = (typeof PHASES)[number];
export const PHASE_LABEL: Record<Phase, string> = {
  preparation: "Préparation du projet", architecture: "Architecture", design: "Design", frontend: "Développement front-end", backend: "Back-end", integrations: "Intégrations",
  content: "Contenus", tests: "Tests", client_validation: "Validation du client", corrections: "Corrections", delivery_prep: "Préparation de la livraison",
};
export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABEL: Record<Priority, string> = { low: "Basse", normal: "Normale", high: "Haute", urgent: "Urgente" };
export const TASK_STATUSES = ["todo", "in_progress", "blocked", "in_review", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = { todo: "À faire", in_progress: "En cours", blocked: "Bloquée", in_review: "En revue", done: "Terminée", cancelled: "Annulée" };

export const VALIDATION_KINDS = ["spec", "mockup", "preview", "content", "final"] as const;
export type ValidationKind = (typeof VALIDATION_KINDS)[number];
export const VALIDATION_LABEL: Record<ValidationKind, string> = {
  spec: "Cahier des charges", mockup: "Maquette", preview: "Version de prévisualisation", content: "Contenus", final: "Validation finale",
};
export const DECISIONS = ["approved", "changes_requested", "rejected"] as const;
export type Decision = (typeof DECISIONS)[number];
export const DECISION_LABEL: Record<Decision, string> = { approved: "Approuvé", changes_requested: "Modifications demandées", rejected: "Refusé" };
export const CHANNELS = ["whatsapp", "email", "phone", "in_person", "signed_document", "other"] as const;
export const CHANNEL_LABEL: Record<(typeof CHANNELS)[number], string> = { whatsapp: "WhatsApp", email: "E-mail", phone: "Téléphone", in_person: "En personne", signed_document: "Document signé", other: "Autre" };

export const SPEC_STATUSES = ["draft", "validated", "superseded", "rejected"] as const;
export type SpecStatus = (typeof SPEC_STATUSES)[number];
export const SPEC_STATUS_LABEL: Record<SpecStatus, string> = { draft: "Brouillon", validated: "Validé par l'agence", superseded: "Remplacé", rejected: "Rejeté" };

export const CR_STATUSES = ["open", "in_scope", "out_of_scope", "forwarded", "closed"] as const;
export type ChangeRequestStatus = (typeof CR_STATUSES)[number];
export const CR_STATUS_LABEL: Record<ChangeRequestStatus, string> = {
  open: "À qualifier", in_scope: "Dans le périmètre vendu", out_of_scope: "Hors périmètre", forwarded: "Transmise au Sales Manager (devis)", closed: "Clôturée",
};

export const TECH_KINDS = ["vercel", "supabase", "domain"] as const;
export type TechKind = (typeof TECH_KINDS)[number];
export const TECH_KIND_LABEL: Record<TechKind, string> = { vercel: "Vercel (hébergement)", supabase: "Supabase (base de données)", domain: "Nom de domaine" };
export const TECH_STATUSES = ["draft", "validated", "access_pending", "ready", "revoked"] as const;
export type TechStatus = (typeof TECH_STATUSES)[number];
export const TECH_STATUS_LABEL: Record<TechStatus, string> = { draft: "Brouillon", validated: "Validée", access_pending: "Invitation en attente", ready: "Prête", revoked: "Accès révoqué" };
export const ACCESS_MODES = ["none", "official_invitation", "client_operated"] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];
export const ACCESS_MODE_LABEL: Record<AccessMode, string> = { none: "Aucun accès", official_invitation: "Invitation officielle (collaborateur)", client_operated: "Opéré par le client (aucun accès de l'agence)" };
export const AGENCY_ROLES = ["none", "viewer", "collaborator"] as const;
export type AgencyRole = (typeof AGENCY_ROLES)[number];
export const OWNERSHIP = ["unverified", "verified", "authorized"] as const;
export type OwnershipStatus = (typeof OWNERSHIP)[number];
export const OWNERSHIP_LABEL: Record<OwnershipStatus, string> = { unverified: "Non vérifiée", verified: "Propriété vérifiée", authorized: "Autorisation explicite du propriétaire" };

export const TEST_CATEGORIES = ["responsive", "navigation", "content", "functional", "quality", "security", "integration"] as const;
export type TestCategory = (typeof TEST_CATEGORIES)[number];
export const TEST_RESULTS = ["pending", "pass", "fail", "not_applicable", "waived"] as const;
export type TestResult = (typeof TEST_RESULTS)[number];
export const TEST_RESULT_LABEL: Record<TestResult, string> = { pending: "À vérifier", pass: "Conforme", fail: "Non conforme", not_applicable: "Sans objet", waived: "Dérogation" };

export const DELIVERY_CODES = ["final_site", "domain_configured", "access_transfer", "documentation", "maintenance_info", "backup_procedure", "test_report", "support_procedure"] as const;
export type DeliveryCode = (typeof DELIVERY_CODES)[number];
export const DOC_KINDS = ["logo", "photo", "brand", "content", "legal", "contract", "documentation", "report", "delivery", "other"] as const;
export type DocKind = (typeof DOC_KINDS)[number];
export const DOC_KIND_LABEL: Record<DocKind, string> = {
  logo: "Logo", photo: "Photo / média", brand: "Identité visuelle", content: "Contenu", legal: "Mentions légales", contract: "Contrat", documentation: "Documentation", report: "Rapport", delivery: "Livraison", other: "Autre",
};
export const DOC_MIMES = ["application/pdf", "image/png", "image/jpeg", "image/webp", "text/plain", "text/markdown"] as const;
export const MAX_DOC_BYTES = 5_000_000;

export interface ProjectRow {
  id: string; reference: string; businessId: string; opportunityId: string; handoffId: string; quoteVersionId: string; status: ProjectStatus; blockedReason: string | null;
  companyName: string; projectType: string; currency: string; total: number; depositRequired: number; needsDatabase: boolean; managerUserId: string | null; managerName: string | null;
  targetLaunchOn: string | null; targetDeliveryOn: string | null; cancelledReason: string | null; createdByKind: "agent" | "human"; statusChangedAt: string; deliveredAt: string | null; createdAt: string;
}
export interface InfoItem {
  id: string; projectId: string; key: InfoKey; label: string; required: boolean; status: InfoStatus; value: unknown | null; sourceKind: InfoSource | null; sourceRef: string | null;
  documentId: string | null; note: string | null; applicabilityReason: string | null; verifiedBy: string | null; verifiedAt: string | null; updatedAt: string;
}
export interface DocumentMeta { id: string; projectId: string; infoItemId: string | null; kind: DocKind; filename: string; mime: string; sizeBytes: number; sha256: string; status: "received" | "verified" | "rejected"; uploadedBy: string; verifiedAt: string | null; note: string | null; createdAt: string }
export interface SpecVersion { id: string; projectId: string; version: number; status: SpecStatus; content: SpecContent; contentHash: string; sourceHash: string; generatorVersion: string; createdByKind: "agent" | "human"; validatedAt: string | null; rejectionReason: string | null; createdAt: string }
export interface ChangeRequest { id: string; projectId: string; description: string; requestedByName: string; channel: string; status: ChangeRequestStatus; classificationReason: string | null; matchedRef: string | null; salesNoteId: string | null; forwardedAt: string | null; createdAt: string }
export interface Milestone { id: string; projectId: string; code: Phase; label: string; position: number; dueOn: string | null; reachedAt: string | null }
export interface TaskRow {
  id: string; projectId: string; code: string; title: string; description: string | null; phase: Phase; priority: Priority; status: TaskStatus; ownerName: string | null; dueOn: string | null;
  acceptanceCriteria: string[]; blockedReason: string | null; milestoneId: string | null; specRef: string | null; changeRequestId: string | null; position: number; createdByKind: "agent" | "human"; completedAt: string | null; dependsOn: string[];
}
export interface ValidationRow { id: string; projectId: string; kind: ValidationKind; itemLabel: string; versionRef: string; specVersionId: string | null; decision: Decision; authorName: string; channel: string; evidence: string; comment: string | null; occurredAt: string; createdAt: string }
export interface TechConfig {
  id: string; projectId: string; kind: TechKind; status: TechStatus; config: Record<string, unknown>; accountOwner: "client"; accessMode: AccessMode; agencyRole: AgencyRole; accessExpiresOn: string | null;
  accessRevokedAt: string | null; ownershipStatus: OwnershipStatus | null; ownershipEvidence: string | null; externalRef: string | null; validatedAt: string | null;
}
export interface TestReport { id: string; projectId: string; number: number; status: "draft" | "final"; targetUrl: string | null; createdByKind: "agent" | "human"; finalizedAt: string | null; createdAt: string; results: TestResultRow[] }
export interface TestResultRow { id: string; reportId: string; code: string; category: TestCategory; label: string; blocking: boolean; result: TestResult; source: "automated" | "human" | null; evidence: string | null; recordedAt: string | null }
export interface DeliveryItem { id: string; deliveryId: string; code: DeliveryCode; label: string; status: "pending" | "ready" | "not_applicable"; documentId: string | null; note: string | null }
export interface Delivery { id: string; projectId: string; status: "draft" | "signed" | "void"; pv: Record<string, unknown> | null; pvHash: string | null; clientSignatory: string | null; signatureEvidence: string | null; deliveredOn: string | null; signedAt: string | null; items: DeliveryItem[] }
export interface ContactRow { id: string; name: string; role: string | null; channel: string; value: string; isPrimary: boolean; source: string }
export interface EventRow { id: number; entity: string; action: string; actorKind: "human" | "agent" | "system"; actor: string; data: Record<string, unknown>; createdAt: string }

/** Cahier des charges : toutes les sections sont exigées par la base. Chaque fonctionnalité porte `inScope` ; `false` interdit la validation. */
export interface SpecFeature { id: string; label: string; origin: "sold_service" | "client_request" | "base"; serviceCode: string | null; inScope: boolean; note: string | null }
export interface SpecPage { id: string; title: string; status: "defined" | "to_define"; origin: string }
export interface SpecContent {
  presentation: { company: string; sector: string | null; projectType: string; siteGoal: string; summary: string };
  objectives: string[];
  audience: { status: "to_confirm" | "confirmed"; value: string | null };
  siteTree: { title: string; children: string[] };
  pages: SpecPage[];
  features: SpecFeature[];
  design: { status: "to_confirm"; identity: unknown | null; notes: string[] };
  contents: { id: string; label: string; status: string; required: boolean }[];
  technologies: { hint: "static" | "dynamic"; stack: string[]; notes: string[] };
  integrations: { label: string; status: "to_confirm"; origin: string }[];
  constraints: { languages: string[]; deadline: string | null; legal: string[]; notes: string[] };
  deliverables: { code: string; label: string }[];
  acceptanceCriteria: string[];
  schedule: { status: "to_confirm" | "forecast"; deadline: string | null; notes: string[] };
  scope: {
    quoteVersionId: string; quoteNumber: string; quoteContentHash: string; currency: string; total: number; pageCount: number;
    services: { code: string | null; label: string; quantity: number }[]; outOfScope: string[];
  };
}
