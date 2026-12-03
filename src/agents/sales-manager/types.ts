/**
 * Types du Sales Manager. L'agent PRÉPARE (qualification, devis brouillon, dossier de transfert) ; il ne confirme aucun paiement, n'accepte aucun devis au nom
 * du client, n'accorde aucune remise non autorisée et ne transfère aucun argent. Chaque acte engageant est humain.
 */

export const STATUSES = [
  "interested_new", "qualifying", "needs_identified", "proposal_to_prepare", "proposal_sent", "negotiation", "accepted", "deposit_expected",
  "deposit_partial", "deposit_confirmed", "ready_for_onboarding", "balance_expected", "paid_in_full", "sale_done", "lost", "cancelled",
] as const;
export type SalesStatus = (typeof STATUSES)[number];
export const STATUS_LABEL: Record<SalesStatus, string> = {
  interested_new: "Nouveau prospect intéressé", qualifying: "Qualification en cours", needs_identified: "Besoins identifiés", proposal_to_prepare: "Proposition à préparer",
  proposal_sent: "Proposition envoyée manuellement", negotiation: "Négociation", accepted: "Offre acceptée", deposit_expected: "Acompte attendu",
  deposit_partial: "Acompte partiellement payé", deposit_confirmed: "Acompte confirmé", ready_for_onboarding: "Projet prêt pour onboarding", balance_expected: "Solde attendu",
  paid_in_full: "Paiement complet confirmé", sale_done: "Vente terminée", lost: "Perdu", cancelled: "Annulé",
};
/** Statuts qu'un agent peut poser (les autres sont des actes humains). */
export const AGENT_STATUSES = ["qualifying", "needs_identified", "proposal_to_prepare"] as const;
export const TERMINAL_STATUSES: readonly SalesStatus[] = ["sale_done", "lost", "cancelled"];
/** Statuts à partir desquels une vente est acceptée (le devis accepté est figé). */
export const WON_STATUSES: readonly SalesStatus[] = ["accepted", "deposit_expected", "deposit_partial", "deposit_confirmed", "ready_for_onboarding", "balance_expected", "paid_in_full", "sale_done"];

export const PROJECT_TYPES = ["showcase", "ecommerce", "booking", "hotel", "restaurant", "services", "professional", "catalog", "custom"] as const;
export type ProjectType = (typeof PROJECT_TYPES)[number];
export const PROJECT_TYPE_LABEL: Record<ProjectType, string> = {
  showcase: "Site vitrine", ecommerce: "Site e-commerce", booking: "Site de réservation", hotel: "Site hôtelier", restaurant: "Site de restaurant",
  services: "Site de services", professional: "Site professionnel", catalog: "Site catalogue", custom: "Projet personnalisé",
};

export const FIELDS = [
  "company_name", "contact_name", "contact_channels", "sector", "project_type", "site_goal", "page_count", "features", "special_needs", "languages", "deadline", "budget", "urgency",
] as const;
export type RequirementField = (typeof FIELDS)[number];
export const FIELD_LABEL: Record<RequirementField, string> = {
  company_name: "Nom de l'entreprise", contact_name: "Nom du contact", contact_channels: "Coordonnées disponibles", sector: "Secteur d'activité", project_type: "Type de site souhaité",
  site_goal: "Objectif du site", page_count: "Nombre de pages", features: "Fonctionnalités demandées", special_needs: "Besoins particuliers", languages: "Langues souhaitées",
  deadline: "Délai souhaité", budget: "Budget indicatif", urgency: "Niveau d'urgence",
};
export const URGENCIES = ["low", "normal", "high"] as const;
export const URGENCY_LABEL: Record<(typeof URGENCIES)[number], string> = { low: "Faible", normal: "Normal", high: "Élevé" };

/** Confirmé : dit par le client (acte humain). Déduit : tiré d'une donnée existante, à confirmer. Inconnu : non établi. */
export const REQ_STATUSES = ["confirmed", "inferred", "unknown"] as const;
export type ReqStatus = (typeof REQ_STATUSES)[number];
export const REQ_STATUS_LABEL: Record<ReqStatus, string> = { confirmed: "Confirmé", inferred: "Déduit", unknown: "Inconnu" };
export const SOURCE_KINDS = ["client_statement", "human_entry", "outreach_reply", "prospect_record", "research", "audit", "agent_inference"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/** Informations indispensables pour préparer un devis / pour transmettre le projet (miroir de agency.sales_requirements_complete). */
export const REQUIRED_FOR_PROPOSAL: readonly RequirementField[] = ["company_name", "contact_name", "project_type", "page_count", "site_goal"];
export const REQUIRED_FOR_HANDOFF: readonly RequirementField[] = ["company_name", "contact_name", "contact_channels", "project_type", "site_goal", "page_count", "languages"];

export interface Requirement {
  id: string;
  field: RequirementField;
  value: unknown | null;
  status: ReqStatus;
  sourceKind: SourceKind;
  sourceRef: string | null;
  note: string | null;
  current: boolean;
  actor: string;
  createdAt: string;
}

export interface Currency { code: string; name: string; symbol: string; minorUnits: number; active: boolean }

export const PRICE_KINDS = ["base", "extra_page", "feature", "custom_design", "integration", "maintenance", "hosting", "service", "fee"] as const;
export type PriceKind = (typeof PRICE_KINDS)[number];
export const PRICE_KIND_LABEL: Record<PriceKind, string> = {
  base: "Prestation de base", extra_page: "Page supplémentaire", feature: "Fonctionnalité", custom_design: "Design personnalisé", integration: "Intégration externe",
  maintenance: "Maintenance", hosting: "Hébergement", service: "Service complémentaire", fee: "Frais exceptionnel",
};
export type Billing = "one_time" | "monthly" | "yearly";
export const BILLING_LABEL: Record<Billing, string> = { one_time: "ponctuel", monthly: "par mois", yearly: "par an" };

export interface PriceItem {
  id: string;
  code: string;
  label: string;
  kind: PriceKind;
  billing: Billing;
  unit: string;
  projectTypes: ProjectType[];
  includedPages: number | null;
  minQty: number;
  maxQty: number;
  description: string | null;
  active: boolean;
  /** Tarifs par devise, en unités mineures. Aucune conversion n'existe : une devise sans tarif n'est pas proposée. */
  prices: Record<string, number>;
}
export interface Discount { code: string; label: string; percentBps: number; agentApplicable: boolean; active: boolean; description: string | null }
export interface PaymentMethod { code: string; label: string; kind: "bank_transfer" | "mobile_money" | "orange_money" | "other"; instructions: string | null; active: boolean }

export interface SalesSettings {
  defaultCurrency: string;
  minDepositBps: number;
  defaultDepositBps: number;
  quoteValidityDays: number;
  agentMaxDiscountBps: number;
  defaultDeliveryDays: number | null;
  balanceTerms: string;
  particularConditions: string | null;
  requireDistinctConfirmer: boolean;
}

export interface QuoteLine {
  position: number;
  kind: "item" | "discount";
  itemCode: string | null;
  label: string;
  description: string | null;
  quantity: number;
  unitAmount: number;
  billing: Billing;
  lineTotal: number;
  catalogItemId: string | null;
  discountCode: string | null;
  discountBps: number | null;
  priceOverridden: boolean;
  overrideReason: string | null;
  fromRequirement: string | null;
}

export interface ClientSnapshot {
  companyName: string;
  contactName: string | null;
  channels: { channel: string; value: string }[];
  sector: string | null;
}

export const VERSION_STATUSES = ["draft", "validated", "sent_manually", "accepted", "refused", "superseded", "withdrawn"] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];
export const VERSION_STATUS_LABEL: Record<VersionStatus, string> = {
  draft: "Brouillon", validated: "Validé (non envoyé)", sent_manually: "Envoyé manuellement", accepted: "Accepté", refused: "Refusé", superseded: "Remplacé", withdrawn: "Retiré",
};

export interface QuoteVersion {
  id: string;
  quoteId: string;
  number: string;
  version: number;
  status: VersionStatus;
  currency: string;
  depositBps: number;
  projectDescription: string;
  validUntil: string;
  paymentTerms: string;
  deliveryDays: number | null;
  particularConditions: string | null;
  client: ClientSnapshot;
  requirementsSnapshot: Record<string, unknown>;
  subtotal: number;
  discountTotal: number;
  total: number;
  recurringMonthly: number;
  recurringYearly: number;
  contentHash: string | null;
  sourceHash: string;
  generatorVersion: string;
  createdByKind: "agent" | "human";
  validatedAt: string | null;
  sentAt: string | null;
  decidedAt: string | null;
  createdAt: string;
  lines: QuoteLine[];
}

export const PAYMENT_KINDS = ["deposit", "balance"] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];
export const PAYMENT_STATUSES = ["declared", "confirmed", "rejected"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = { declared: "Déclaré (non vérifié)", confirmed: "Confirmé par un humain", rejected: "Rejeté" };
export const VERIFICATION_METHODS = ["bank_statement", "mobile_money_statement", "operator_receipt", "cash_counted"] as const;
export type VerificationMethod = (typeof VERIFICATION_METHODS)[number];
export const VERIFICATION_LABEL: Record<VerificationMethod, string> = {
  bank_statement: "Relevé bancaire", mobile_money_statement: "Relevé Mobile Money / Orange Money", operator_receipt: "Reçu de l'opérateur vérifié", cash_counted: "Espèces comptées",
};

export interface PaymentRow {
  id: string;
  opportunityId: string;
  quoteVersionId: string;
  kind: PaymentKind;
  methodCode: string;
  reference: string;
  amount: number;
  currency: string;
  payerName: string | null;
  occurredOn: string | null;
  expectedAmount: number;
  status: PaymentStatus;
  proofDocumentId: string | null;
  declaredAt: string;
  confirmedAmount: number | null;
  verificationMethod: VerificationMethod | null;
  confirmedAt: string | null;
  confirmationNote: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
}

export interface DecisionRow {
  id: string;
  versionId: string;
  decision: "accepted" | "refused";
  decidedByName: string;
  channel: string;
  evidence: string;
  contentHash: string;
  occurredAt: string;
}
export const DECISION_CHANNELS = ["whatsapp", "email", "phone", "in_person", "signed_document", "other"] as const;
export const DECISION_CHANNEL_LABEL: Record<(typeof DECISION_CHANNELS)[number], string> = {
  whatsapp: "WhatsApp", email: "E-mail", phone: "Téléphone", in_person: "En personne", signed_document: "Document signé", other: "Autre",
};

export const NEGOTIATION_KINDS = ["client_request", "counter_offer", "concession", "our_response", "agent_note"] as const;
export type NegotiationKind = (typeof NEGOTIATION_KINDS)[number];
export const NEGOTIATION_LABEL: Record<NegotiationKind, string> = {
  client_request: "Demande du client", counter_offer: "Contre-proposition", concession: "Concession de l'agence", our_response: "Réponse de l'agence", agent_note: "Note de l'agent",
};

export interface BlockerRow { id: string; label: string; detail: string | null; status: "open" | "resolved"; openedByKind: "agent" | "human"; sourceKey: string | null; openedAt: string; resolvedAt: string | null; resolutionNote: string | null }
export interface EventRow { id: number; entity: string; action: string; actorKind: "human" | "agent" | "system"; actor: string; data: Record<string, unknown>; createdAt: string }

export interface OpportunityRow {
  id: string;
  businessId: string;
  status: SalesStatus;
  previousStatus: SalesStatus | null;
  currency: string;
  depositBps: number;
  acceptedQuoteVersionId: string | null;
  lostReason: string | null;
  cancelReason: string | null;
  statusChangedAt: string;
  createdAt: string;
}
