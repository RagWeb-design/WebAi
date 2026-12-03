/**
 * Types de l'agent Outreach. L'agent PRÉPARE des communications ; il n'en envoie jamais, ne connecte aucun compte, ne dépense rien.
 * Un humain valide chaque message (et chaque relance), puis l'envoie lui-même, ailleurs : « envoyé manuellement » est SA déclaration.
 */

export const CHANNELS = ["whatsapp", "email", "sms", "custom"] as const;
export type Channel = (typeof CHANNELS)[number];
export const CHANNEL_LABEL: Record<Channel, string> = { whatsapp: "WhatsApp", email: "E-mail", sms: "SMS", custom: "Message commercial personnalisé" };

/** Objet du message. */
export const KINDS = ["first_approach", "demo_presentation", "follow_up", "info_reply", "refusal_reply"] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_LABEL: Record<Kind, string> = {
  first_approach: "Première approche", demo_presentation: "Présentation de la démonstration", follow_up: "Relance", info_reply: "Réponse à une demande d'information", refusal_reply: "Réponse à un refus",
};

/** Longueur et ton : court, professionnel, détaillé. */
export const VARIANTS = ["short", "professional", "detailed"] as const;
export type Variant = (typeof VARIANTS)[number];
export const VARIANT_LABEL: Record<Variant, string> = { short: "Court", professional: "Professionnel", detailed: "Commercial détaillé" };

/** Statuts d'approche d'un prospect. */
export const OUTREACH_STATUSES = [
  "new", "message_prepared", "awaiting_validation", "validated", "sent_manually", "reply_received", "interested", "to_follow_up", "refused", "do_not_contact", "converted",
] as const;
export type OutreachStatus = (typeof OUTREACH_STATUSES)[number];
export const OUTREACH_STATUS_LABEL: Record<OutreachStatus, string> = {
  new: "Nouveau", message_prepared: "Message préparé", awaiting_validation: "En attente de validation", validated: "Validé", sent_manually: "Envoyé manuellement",
  reply_received: "Réponse reçue", interested: "Intéressé", to_follow_up: "À relancer", refused: "Refus", do_not_contact: "Ne plus contacter", converted: "Converti",
};

export const MESSAGE_STATUSES = ["pending_validation", "validated", "rejected", "sent_manually", "superseded"] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
export const MESSAGE_STATUS_LABEL: Record<MessageStatus, string> = {
  pending_validation: "En attente de validation", validated: "Validé", rejected: "Rejeté", sent_manually: "Envoyé manuellement", superseded: "Remplacé",
};

export const FOLLOWUP_STATUSES = ["scheduled", "proposed", "drafted", "done", "cancelled"] as const;
export type FollowupStatus = (typeof FOLLOWUP_STATUSES)[number];

// ---------- Entrées : ce que les agents précédents ont établi ----------

/** Un constat de l'Auditor, repris tel quel (jamais reformulé en un fait plus fort). */
export interface FindingInput {
  id: string;
  category: string;
  severity: "critical" | "major" | "minor" | "info";
  confidence: "high" | "medium" | "low";
  title: string;
  evidence: string;
  recommendation: string;
}

export interface AuditInput {
  auditId: string;
  classification: string;
  overallScore: number | null;
  /** Audit réalisé en « mode instantané local » : transport, performance et disponibilité non vérifiés. */
  transportUnverified: boolean;
  findings: FindingInput[];
}

/** Un fait du dossier de recherche. Seuls les CONFIRMED sans contradiction peuvent être affirmés. */
export interface FactInput {
  id: string;
  key: string;
  value: string | null;
  status: "CONFIRMED" | "INFERRED" | "UNKNOWN";
  selfDeclared: boolean;
  conflict: boolean;
  /** Une source est le site officiel de l'entreprise. */
  fromOfficialWebsite: boolean;
}

export interface DossierInput {
  dossierId: string;
  completeness: number;
  facts: FactInput[];
  /** Clés de faits en contradiction dans le dossier. */
  conflictKeys: string[];
}

export interface DemoInput {
  buildId: string;
  version: number;
  /** Validée par un humain (Builder). Sans validation, la démonstration n'existe pas pour un message. */
  validated: boolean;
  /** Une autorisation de partage est en vigueur et un export est actif (Publisher). */
  exportActive: boolean;
}

export interface ContactInput {
  id: string;
  channel: "phone" | "whatsapp" | "email" | "facebook" | "website_form";
  value: string;
  isPublicProfessional: boolean;
  optedOut: boolean;
}

export interface ProspectInput {
  id: string;
  name: string;
  city: string | null;
  sector: string;
  status: string;
  websiteUrl: string | null;
  websiteDomain: string | null;
  phoneE164: string | null;
  source: string;
}

export interface PriorMessage {
  id: string;
  kind: Kind;
  channel: Channel;
  status: MessageStatus;
  sentAt: string | null;
}

/** Identité de l'expéditeur : fournie par la configuration, jamais inventée. Absente = emplacement à compléter par un humain. */
export interface SenderIdentity {
  agencyName: string | null;
  senderName: string | null;
}

export interface OutreachContext {
  prospect: ProspectInput;
  audit: AuditInput | null;
  dossier: DossierInput | null;
  demo: DemoInput | null;
  contacts: ContactInput[];
  outreachStatus: OutreachStatus;
  /** Motif de blocage de la base (liste de suppression, exclusion, refus, opposition…), ou null. */
  blockedReason: string | null;
  priorMessages: PriorMessage[];
  followupsSent: number;
  campaign: { id: string; maxFollowups: number; delaysDays: number[]; language: "fr" };
  sender: SenderIdentity;
}

// ---------- Sorties ----------

/** D'où vient chaque affirmation d'un message : tout ce qui est dit est rattaché à une source. */
export interface Grounding {
  prospectName: string;
  city: string | null;
  /** Constats utilisés (identifiants de l'Auditor) et le texte exact de leurs preuves. */
  findings: { id: string; severity: string; confidence: string; evidence: string; phrase: string }[];
  /** Faits CONFIRMÉS utilisés (identifiants du dossier) et leur valeur. */
  facts: { id: string; key: string; value: string; selfDeclared: boolean }[];
  /** Faits écartés et pourquoi (contradiction, hypothèse, inconnu). */
  excluded: { key: string; reason: "conflict" | "inferred" | "unknown" | "low_confidence" | "limit" }[];
  demo: { buildId: string; version: number; mentioned: boolean } | null;
  auditId: string | null;
  dossierId: string | null;
  /** Affirmations de politique commerciale utilisées (liste fermée). */
  policyClaims: string[];
  priorMessageIds: string[];
}

export type Severity = "blocking" | "warning";
export interface CheckIssue {
  code: string;
  severity: Severity;
  message: string;
}
export interface CheckReport {
  ok: boolean;
  blocking: CheckIssue[];
  warnings: CheckIssue[];
  /** Emplacements « {{…}} » à compléter par un humain avant validation. */
  placeholders: string[];
  chars: number;
}

export interface Recipient {
  kind: "contact" | "business_phone" | "none";
  contactId: string | null;
}

export interface Draft {
  channel: Channel;
  kind: Kind;
  variant: Variant;
  subject: string | null;
  body: string;
  grounding: Grounding;
  checks: CheckReport;
  recipient: Recipient;
  sourceHash: string;
  generatorVersion: string;
}

export interface Skipped {
  channel: Channel;
  kind: Kind;
  variant: Variant | null;
  reason: string;
}
