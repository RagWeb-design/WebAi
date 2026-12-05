import type { DetectionResult, SiteCapture } from "./capture";
import { countDistinctSerious, positiveVerdictBlock } from "./finding-roots";
import { performanceChecks } from "./checks/performance";
import { designChecks } from "./checks/design";
import { mobileChecks } from "./checks/mobile";
import { seoChecks } from "./checks/seo";
import { trustChecks } from "./checks/trust";
import {
  CATEGORIES, type AuditSubject, type CategoryId, type CategoryResult, type CheckOutcome, type Classification, type Confidence, type Finding,
  type PriorityLevel, type PriorityResult, type Severity,
} from "./types";

/**
 * Notation DÉTERMINISTE sur 100 : mêmes observations, même note, toujours.
 * Règle d'or : un contrôle « unknown » (non vérifiable) est EXCLU du calcul. Il ne devient jamais une mauvaise note.
 */

/** 1.1.0 : verrous de classification (page quasi vide, problèmes graves distincts). Les audits 1.0.0 déjà enregistrés ne sont jamais recalculés. */
export const RUBRIC_VERSION = "audit-rubric-1.1.0";
/** 1.1.0 : un fait racine et ses constats dérivés comptent pour un seul problème. */
export const PRIORITY_FORMULA_VERSION = "priority-1.1.0";

export const CATEGORY_WEIGHTS: Record<CategoryId, number> = { design: 25, mobile: 20, performance: 20, seo: 15, trust: 20 };
/** Une catégorie n'est notée que si au moins 40 % de ses poids ont pu être vérifiés. */
export const MIN_CATEGORY_COVERAGE = 0.4;
/**
 * Une note globale n'existe que si au moins 35 points de pondération ont été évalués. Entre 35 et 70, la note est
 * donnée avec une confiance « faible » : mieux vaut une note prudente et signalée comme telle que « analyse impossible »
 * pour un site pourtant lu.
 */
export const MIN_EVALUATED_WEIGHT = 35;

const STATUS_VALUE = { pass: 1, partial: 0.5, fail: 0 } as const;
const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, major: 1, minor: 2, info: 3 };

export function scoreCategory(category: CategoryId, outcomes: CheckOutcome[]): CategoryResult {
  const total = outcomes.reduce((a, o) => a + o.weight, 0);
  const evaluable = outcomes.filter((o) => o.status !== "unknown");
  const evaluableWeight = evaluable.reduce((a, o) => a + o.weight, 0);
  const coverage = total === 0 ? 0 : evaluableWeight / total;
  const earned = evaluable.reduce((a, o) => a + o.weight * STATUS_VALUE[o.status as keyof typeof STATUS_VALUE], 0);
  const evaluated = coverage >= MIN_CATEGORY_COVERAGE && evaluableWeight > 0;
  const confidence: Confidence = !evaluated ? "low" : coverage >= 0.85 ? "high" : coverage >= 0.6 ? "medium" : "low";
  const findings: Finding[] = outcomes
    .filter((o): o is CheckOutcome & { finding: NonNullable<CheckOutcome["finding"]> } => o.finding !== undefined)
    .map((o) => ({ id: o.id, category, ...o.finding }));
  return {
    category,
    weight: CATEGORY_WEIGHTS[category],
    score: evaluated ? Math.round((earned / evaluableWeight) * 100) : null,
    evaluated,
    coverage: Math.round(coverage * 100) / 100,
    confidence,
    checks: outcomes.map((o) => ({ id: o.id, status: o.status, weight: o.weight })),
    findings,
  };
}

export function scoreCategories(capture: SiteCapture): Record<CategoryId, CategoryResult> {
  const byCategory: Record<CategoryId, CheckOutcome[]> = {
    design: designChecks(capture), mobile: mobileChecks(capture), performance: performanceChecks(capture), seo: seoChecks(capture), trust: trustChecks(capture),
  };
  return Object.fromEntries(CATEGORIES.map((c) => [c, scoreCategory(c, byCategory[c])])) as Record<CategoryId, CategoryResult>;
}

export interface OverallScore {
  score: number | null;
  evaluatedWeight: number;
  confidence: Confidence;
}

export function overallScore(categories: Record<CategoryId, CategoryResult>): OverallScore {
  const evaluated = CATEGORIES.map((c) => categories[c]).filter((c) => c.evaluated && c.score !== null);
  const evaluatedWeight = evaluated.reduce((a, c) => a + c.weight, 0);
  if (evaluatedWeight < MIN_EVALUATED_WEIGHT) return { score: null, evaluatedWeight, confidence: "low" };
  const score = Math.round(evaluated.reduce((a, c) => a + (c.score as number) * c.weight, 0) / evaluatedWeight);
  const confidence: Confidence = evaluatedWeight >= 90 && evaluated.every((c) => c.confidence !== "low") ? "high" : evaluatedWeight >= 55 ? "medium" : "low"; // < 55 : trop peu de catégories vérifiées
  return { score, evaluatedWeight, confidence };
}

export function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.id.localeCompare(b.id));
}

// ---------- Classification commerciale ----------

const UNREACHABLE_STATUSES = new Set(["unreachable", "http_error", "blocked_robots", "blocked_destination", "not_html"]);

export function classify(detection: DetectionResult, overall: number | null, findings: Finding[], confidence: Confidence = "high", wordCount: number | null = null): Classification {
  if (detection.status === "no_website" || detection.status === "social_only") return "NO_WEBSITE";
  if (UNREACHABLE_STATUSES.has(detection.status) || overall === null) return "UNREACHABLE";
  let cls: Classification = overall >= 85 ? "EXCELLENT" : overall >= 70 ? "GOOD" : overall >= 45 ? "NEEDS_IMPROVEMENT" : "POOR";
  // Un verdict POSITIF exige des preuves : avec une confiance faible (peu de critères vérifiables, page rendue par JavaScript),
  // on ne peut pas affirmer qu'un site est bon. Un verdict négatif, lui, repose sur des problèmes constatés.
  if ((cls === "EXCELLENT" || cls === "GOOD") && confidence === "low") return "UNREACHABLE";
  // Un problème critique (site non sécurisé, non indexable, sans viewport) empêche de dire qu'un site est « performant ».
  if ((cls === "EXCELLENT" || cls === "GOOD") && findings.some((f) => f.severity === "critical")) cls = "NEEDS_IMPROVEMENT";
  // Une page quasi vide, ou accablée de problèmes graves distincts, n'est pas « bonne » même si les contrôles vérifiables sont réussis.
  if ((cls === "EXCELLENT" || cls === "GOOD") && positiveVerdictBlock(findings, wordCount) !== null) cls = "NEEDS_IMPROVEMENT";
  return cls;
}

/** Erreurs qui prouvent un site cassé (opportunité certaine) par opposition à une analyse simplement impossible. */
const CONFIRMED_BROKEN = new Set(["dns_not_found", "ssl_error", "connection_refused", "http_4xx", "http_5xx", "too_many_redirects"]);

export function commercialPriority(args: {
  classification: Classification;
  detection: DetectionResult;
  findings: Finding[];
  subject: Pick<AuditSubject, "hasContactChannel" | "phoneE164" | "sectorConfidence">;
}): PriorityResult {
  const { classification, detection, findings, subject } = args;
  const reasons: string[] = [];
  let score: number;
  // Un fait racine et ses constats dérivés comptent pour UN problème (le détail reste dans le rapport).
  const serious = countDistinctSerious(findings);
  const seriousTotal = findings.filter((f) => f.severity === "critical" || f.severity === "major").length;
  const grouped = seriousTotal - serious;
  const regroupe = grouped > 0 ? `, ${grouped} constat(s) dérivé(s) regroupé(s) avec un problème principal` : "";

  switch (classification) {
    case "NO_WEBSITE":
      score = 90;
      reasons.push(detection.status === "social_only" ? "Aucun site : seulement une page de réseau social." : "Aucun site Internet détecté dans les données collectées.");
      break;
    case "POOR":
      score = 80;
      reasons.push(`Site très insuffisant, ${serious} problème(s) distinct(s) majeur(s) ou critique(s)${regroupe}.`);
      break;
    case "NEEDS_IMPROVEMENT":
      score = 50 + Math.min(20, 5 * serious); // seuls les sites très insuffisants ou absents atteignent « très élevée »
      reasons.push(`Plusieurs problèmes constatés (${serious} problème(s) distinct(s) majeur(s) ou critique(s)${regroupe}).`);
      break;
    case "GOOD":
      score = 20;
      reasons.push("Site globalement correct : peu d'argument commercial.");
      break;
    case "EXCELLENT":
      score = 5;
      reasons.push("Site déjà performant : aucune refonte à proposer.");
      break;
    case "UNREACHABLE":
      if (detection.errorKind !== null && CONFIRMED_BROKEN.has(detection.errorKind)) {
        score = 70;
        reasons.push("Le site est cassé ou injoignable de façon constatée : opportunité de réparation ou de refonte.");
      } else {
        score = 15;
        reasons.push("Analyse impossible (délai, accès refusé ou erreur temporaire) : le site n'est PAS jugé mauvais. À revérifier.");
      }
      break;
  }
  if (!subject.hasContactChannel) {
    score -= 25;
    reasons.push("Aucun moyen de contact public connu : prospect difficile à joindre.");
  } else if (subject.phoneE164) {
    score += 5;
    reasons.push("Numéro de téléphone public disponible.");
  }
  if (subject.sectorConfidence < 0.7) {
    score -= 10;
    reasons.push("Secteur d'activité incertain : la démonstration sera moins ciblée.");
  }
  score = Math.max(0, Math.min(100, score));
  const level: PriorityLevel = score >= 80 ? "very_high" : score >= 60 ? "high" : score >= 35 ? "medium" : "low";
  return { level, score, reasons };
}
