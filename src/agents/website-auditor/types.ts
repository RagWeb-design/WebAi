/** Types partagés du Website Auditor. Les libellés destinés à l'utilisateur sont en français. */

export const CATEGORIES = ["design", "mobile", "performance", "seo", "trust"] as const;
export type CategoryId = (typeof CATEGORIES)[number];

export const CATEGORY_LABEL_FR: Record<CategoryId, string> = {
  design: "Design et expérience utilisateur",
  mobile: "Adaptation mobile",
  performance: "Performance",
  seo: "Référencement (SEO)",
  trust: "Confiance et informations commerciales",
};

export type Severity = "critical" | "major" | "minor" | "info";
export type Confidence = "high" | "medium" | "low";

/**
 * Résultat d'un contrôle :
 *  pass = conforme ; partial = en partie conforme ; fail = non conforme ;
 *  unknown = impossible à vérifier (JAMAIS converti en mauvaise note : exclu du calcul).
 */
export type CheckStatus = "pass" | "partial" | "fail" | "unknown";

/** `detection` : constats sur l'existence et l'accessibilité du site, hors des cinq catégories notées. */
export type FindingCategory = CategoryId | "detection";

export interface Finding {
  /** Code stable, ex. `seo.title.missing`. */
  id: string;
  category: FindingCategory;
  severity: Severity;
  title: string;
  /** Ce qui a été réellement observé. */
  evidence: string;
  recommendation: string;
  confidence: Confidence;
  /**
   * Présent seulement sur un constat DÉRIVÉ : identifiant du constat principal dont il découle (voir finding-roots.ts).
   * Le constat reste affiché ; il n'est simplement plus compté comme un problème supplémentaire. Absent des anciens audits.
   */
  rootId?: string;
}

export interface CheckOutcome {
  id: string;
  category: CategoryId;
  /** Poids du contrôle dans sa catégorie (la somme des poids d'une catégorie vaut 100). */
  weight: number;
  status: CheckStatus;
  /** Présent quand le contrôle révèle un problème, ou une information utile (severity `info`). */
  finding?: Omit<Finding, "id" | "category">;
}

export interface CategoryResult {
  category: CategoryId;
  weight: number;
  /** Null : catégorie non évaluée (pas assez d'éléments vérifiables). */
  score: number | null;
  evaluated: boolean;
  /** Part des poids de la catégorie réellement vérifiée (0 à 1). */
  coverage: number;
  confidence: Confidence;
  checks: { id: string; status: CheckStatus; weight: number }[];
  findings: Finding[];
}

export type Classification = "EXCELLENT" | "GOOD" | "NEEDS_IMPROVEMENT" | "POOR" | "NO_WEBSITE" | "UNREACHABLE";
export type PriorityLevel = "low" | "medium" | "high" | "very_high";

export const CLASSIFICATION_LABEL_FR: Record<Classification, string> = {
  EXCELLENT: "Site performant",
  GOOD: "Quelques améliorations",
  NEEDS_IMPROVEMENT: "Plusieurs problèmes",
  POOR: "Site très insuffisant",
  NO_WEBSITE: "Aucun site détecté",
  UNREACHABLE: "Inaccessible ou analyse impossible",
};

export const PRIORITY_LABEL_FR: Record<PriorityLevel, string> = {
  low: "Faible",
  medium: "Moyenne",
  high: "Élevée",
  very_high: "Très élevée",
};

export interface PriorityResult {
  level: PriorityLevel;
  /** Score d'opportunité 0 à 100 (déterministe). */
  score: number;
  reasons: string[];
}

export interface ScreenshotRef {
  viewport: "mobile" | "desktop";
  /** Chemin relatif au dossier de stockage. */
  path: string;
  bytes: number;
}

/** Ce que l'auditeur sait du prospect (jamais de donnée inventée). */
export interface AuditSubject {
  businessId: string;
  name: string;
  websiteUrl: string | null;
  facebookUrl: string | null;
  phoneE164: string | null;
  sector: string;
  sectorConfidence: number;
  hasContactChannel: boolean;
}
