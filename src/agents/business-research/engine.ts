import { computeCompleteness } from "./completeness";
import { DOSSIER_SCHEMA_VERSION, validateDossier, type Dossier } from "./dossier";
import { computeSignals } from "./extract";
import { inferFacts, unknownReasons, WANTED_KEYS } from "./inference";
import { buildBuilderOutput, buildProfile } from "./profile";
import { planProviders, type ProviderPlan } from "./providers/registry";
import type { FetcherLike, ProviderOutput } from "./providers/types";
import { addInferences, addUnknowns, listConflicts, mergeObservations, validateFacts } from "./reliability";
import { EMPTY_SIGNALS, type Fact, type Observation, type ResearchSubject, type SourceRecord } from "./types";

/**
 * Moteur de recherche d'UNE entreprise : observe (fournisseurs, réseau borné et sûr), puis calcule (fonctions pures).
 * Il ne touche pas à la base de données : il reçoit un sujet et rend un dossier validé.
 */

export interface ResearchOptions {
  maxPages: number;
  maxStylesheets: number;
  maxHtmlBytes: number;
  /** Budget de temps de toute la recherche. */
  totalTimeoutMs: number;
  providers: readonly string[];
}

export const DEFAULT_RESEARCH_OPTIONS: ResearchOptions = {
  maxPages: 5, maxStylesheets: 3, maxHtmlBytes: 1_500_000, totalTimeoutMs: 90_000, providers: ["internal", "website"],
};

export interface ResearchDeps {
  fetcher: FetcherLike;
  options?: Partial<ResearchOptions>;
  jobId?: string | null;
  previousDossierId?: string | null;
  now?: () => Date;
  clock?: () => number;
}

export interface ResearchResult {
  dossier: Dossier;
  /** Un échec réseau passager a empêché de lire un site connu : une nouvelle tentative a du sens. */
  transientFailure: boolean;
  restrictedExcluded: string[];
}

export async function researchBusiness(subject: ResearchSubject, deps: ResearchDeps): Promise<ResearchResult> {
  const opts = { ...DEFAULT_RESEARCH_OPTIONS, ...deps.options };
  const now = deps.now ?? (() => new Date());
  const clock = deps.clock ?? (() => Date.now());
  const started = clock();
  const plan: ProviderPlan = planProviders(opts.providers);
  let n = 0;
  const allocRef = () => `s${++n}`;
  const outputs: { id: string; label: string; out: ProviderOutput }[] = [];
  for (const p of plan.providers) {
    let out: ProviderOutput;
    try {
      out = await p.run({
        subject, fetcher: deps.fetcher, now, deadline: started + opts.totalTimeoutMs,
        limits: { maxPages: opts.maxPages, maxStylesheets: opts.maxStylesheets, maxHtmlBytes: opts.maxHtmlBytes }, allocRef,
      });
    } catch (e) {
      // un fournisseur en panne ne fait pas échouer toute la recherche : la limite est consignée, jamais passée sous silence
      out = { sources: [], observations: [], texts: [], colorCounts: {}, fonts: [], limitations: [`Fournisseur « ${p.label} » en erreur : ${(e as Error).message}`], unexplored: [], transient: true };
    }
    outputs.push({ id: p.id, label: p.label, out });
  }

  const sources: SourceRecord[] = outputs.flatMap((o) => o.out.sources);
  const observations: Observation[] = outputs.flatMap((o) => o.out.observations);
  const limitations = [...new Set(outputs.flatMap((o) => o.out.limitations))];
  const collectedAt = now().toISOString();
  const merged = mergeObservations(observations, sources, collectedAt);

  const colorCounts: Record<string, number> = {};
  for (const o of outputs) for (const [h, c] of Object.entries(o.out.colorCounts)) colorCounts[h] = (colorCounts[h] ?? 0) + c;
  const fonts = [...new Set(outputs.flatMap((o) => o.out.fonts))];
  const texts = outputs.flatMap((o) => o.out.texts);
  const signals = texts.length > 0 ? computeSignals(texts, colorCounts, fonts) : EMPTY_SIGNALS;

  const refs = new Set(sources.map((s) => s.ref));
  const inferred = addInferences(merged.facts, inferFacts({ facts: merged.facts, sources, subject, signals }), refs);
  const withInferences: Fact[] = [...merged.facts, ...inferred.facts];

  const siteSources = sources.filter((s) => s.provider === "website");
  const reason = unknownReasons({
    websiteRead: siteSources.some((s) => s.status === "ok"), websiteUrlKnown: subject.websiteUrl !== null,
    unexplored: outputs.reduce((a, o) => a + o.out.unexplored.length, 0), siteBlocked: siteSources.length > 0 && !siteSources.some((s) => s.status === "ok") || outputs.some((o) => o.out.transient === true),
    subjectRestricted: subject.prospectSource === "google_places",
  });
  const facts: Fact[] = [...withInferences, ...addUnknowns(withInferences, WANTED_KEYS.map((w) => ({ key: w.key, reason: reason(w.key) })))];
  validateFacts(facts, refs); // une violation est une erreur de programmation : le dossier n'est pas produit

  const completeness = computeCompleteness(facts);
  const conflicts = listConflicts(facts);
  const conflictText = conflicts.map((c) => `${c.label} : ${c.values.map((v) => `« ${v.value} » (${v.sources.join(", ")})`).join(" / ")}`);
  const profileInput = { subject, facts, sources, signals, completeness, limitations, conflicts: conflictText };

  const dossier = validateDossier({
    schema_version: DOSSIER_SCHEMA_VERSION,
    generated_at: collectedAt,
    business: { id: subject.businessId, name: subject.name, city: subject.city, country_code: subject.countryCode, prospect_source: subject.prospectSource },
    research: {
      job_id: deps.jobId ?? null,
      providers: outputs.map((o) => ({ id: o.id, label: o.label, sources: o.out.sources.length, observations: o.out.observations.length })),
      excluded_providers: plan.excluded,
      restricted_excluded: [...new Set([...plan.restricted, ...(subject.prospectSource === "google_places" ? ["google_places"] : [])])],
      limitations,
      rejected_observations: merged.rejected.map((r) => ({ key: r.observation.key, reason: r.reason })),
      dropped_inferences: inferred.dropped.map((d) => ({ key: d.inference.key, reason: d.reason })),
      duration_ms: Math.max(0, clock() - started),
      previous_dossier_id: deps.previousDossierId ?? null,
    },
    completeness: { score: completeness.score, status: completeness.status, formula: completeness.formula, missing_core: completeness.missingCore, fields: completeness.fields },
    sources, facts, conflicts, signals,
    audit: subject.audit ? { audit_id: subject.audit.auditId, classification: subject.audit.classification, commercial_priority: subject.audit.commercialPriority, overall_score: subject.audit.overallScore } : null,
    profile: buildProfile(profileInput),
    builder_output: buildBuilderOutput(profileInput),
  });
  return { dossier, transientFailure: outputs.some((o) => o.out.transient === true) && !sources.some((s) => s.provider === "website" && s.status === "ok"), restrictedExcluded: dossier.research.restricted_excluded };
}
