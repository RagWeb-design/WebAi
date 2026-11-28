/**
 * Types du Business Research.
 *
 * Trois niveaux de fiabilité, jamais mélangés :
 *  CONFIRMED : valeur observée directement dans une source identifiée (avec un extrait comme preuve) ;
 *  INFERRED  : hypothèse raisonnable déduite de faits observés (fondements cités, confiance plafonnée) ;
 *  UNKNOWN   : information indisponible ou non vérifiable (aucune valeur, jamais inventée).
 */

export type FactStatus = "CONFIRMED" | "INFERRED" | "UNKNOWN";

export type EvidenceType = "structured_data" | "official_text" | "meta_tag" | "published_link" | "internal_record" | "directory_listing" | "stylesheet";

export type SourceKind = "internal_record" | "official_website" | "social_link" | "directory" | "institutional";
export type ProviderId = "internal" | "website" | "social_links" | "directory" | "institutional" | "fixture";
export type SourceStatus = "ok" | "blocked_robots" | "blocked_destination" | "error" | "skipped" | "not_html";

/** Fournisseurs dont les données ne peuvent PAS être réutilisées (décision juridique D-013 ouverte). */
export const RESTRICTED_PROVIDERS = ["google_places"] as const;

export interface SourceRecord {
  /** Référence locale au dossier (ex. `s1`), utilisée par les preuves. */
  ref: string;
  provider: ProviderId;
  kind: SourceKind;
  url: string | null;
  title: string | null;
  fetchedAt: string;
  httpStatus: number | null;
  contentSha256: string | null;
  bytes: number | null;
  status: SourceStatus;
  note: string | null;
  /** Fiabilité intrinsèque de la source, 0 à 1. */
  reliability: number;
}

/** Une valeur observée dans une source. Toujours accompagnée d'un extrait qui sert de preuve. */
export interface Observation {
  key: string;
  value: string | null;
  valueJson?: unknown;
  sourceRef: string;
  evidenceType: EvidenceType;
  /** Extrait exact (ou donnée structurée) d'où la valeur est tirée. */
  snippet: string;
  /** Affirmation commerciale de l'entreprise : observée, pas vérifiée. */
  selfDeclared?: boolean;
  /** Remplace la confiance par défaut de la source si elle est plus précise. */
  confidence?: number;
}

export interface Evidence {
  sourceRef: string;
  evidenceType: EvidenceType;
  snippet: string;
  observedValue: string | null;
  confidence: number;
  collectedAt: string;
}

export interface Fact {
  /** Identifiant local au dossier (`f1`, `f2`…). */
  id: string;
  key: string;
  value: string | null;
  valueJson: unknown;
  normalized: string | null;
  status: FactStatus;
  confidence: number;
  selfDeclared: boolean;
  /** Fondements d'une hypothèse : `fact:<clé>` ou `source:<réf>`. */
  basis: string[];
  unknownReason: string | null;
  conflict: boolean;
  evidence: Evidence[];
}

export interface Inference {
  key: string;
  value: string;
  valueJson?: unknown;
  basis: string[];
  confidence: number;
  rationale: string;
}

/** Signaux statistiques tirés du texte des pages publiques (aucun texte brut n'est conservé au-delà des extraits). */
export interface ContentSignals {
  pagesAnalyzed: number;
  words: number;
  formality: "vous" | "tu" | "mixte" | "indéterminé";
  exclamationsPer1000: number;
  emojiCount: number;
  avgSentenceWords: number;
  qualityTerms: number;
  priceTerms: number;
  craftTerms: number;
  warmthTerms: number;
  /** Nombre de couleurs de marque distinctes repérées (hors gris, blanc, noir). */
  paletteSize: number;
  fontFamilies: string[];
}

export const EMPTY_SIGNALS: ContentSignals = {
  pagesAnalyzed: 0, words: 0, formality: "indéterminé", exclamationsPer1000: 0, emojiCount: 0, avgSentenceWords: 0, qualityTerms: 0, priceTerms: 0,
  craftTerms: 0, warmthTerms: 0, paletteSize: 0, fontFamilies: [],
};

/** Ce que la recherche sait déjà de l'entreprise, issu des phases précédentes (hors sources restreintes). */
export interface ResearchSubject {
  businessId: string;
  name: string;
  city: string | null;
  countryCode: string;
  sector: string;
  sectorConfidence: number;
  websiteUrl: string | null;
  /** Origine des données du prospect : `google_places` impose de ne réutiliser aucune valeur (D-013). */
  prospectSource: string;
  phoneE164: string | null;
  address: string | null;
  facebookUrl: string | null;
  contacts: { channel: string; value: string }[];
  /** Faits déjà collectés par le Prospector, avec leur origine. */
  priorFacts: { key: string; value: string; sourceKind: string; sourceUrl: string | null }[];
  audit: AuditSummary | null;
}

export interface AuditSummary {
  auditId: string;
  classification: string;
  commercialPriority: string;
  overallScore: number | null;
  url: string | null;
  categoryScores: Record<string, { score: number | null; evaluated: boolean }>;
  findings: { id: string; severity: string; title: string }[];
}
