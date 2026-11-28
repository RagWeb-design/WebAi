import { z } from "zod";
import { KNOWN_KEYS } from "./keys";
import { COMPLETENESS_FORMULA } from "./completeness";

/**
 * Format VERSIONNÉ du dossier de recherche (`schema_version`) et de l'objet remis au futur Website Builder (`builder_output.version`).
 * Toute évolution incompatible change la version majeure ; le Builder refuse une version majeure qu'il ne connaît pas.
 * Voir docs/RESEARCH-DOSSIER.md.
 */
export const DOSSIER_SCHEMA_VERSION = "1.0.0";
export const BUILDER_OUTPUT_VERSION = "1.0.0";

const status = z.enum(["CONFIRMED", "INFERRED", "UNKNOWN"]);
const evidenceType = z.enum(["structured_data", "official_text", "meta_tag", "published_link", "internal_record", "directory_listing", "stylesheet"]);
const origin = z.enum(["observed", "inferred", "generated", "suggested"]);
const conf = z.number().min(0).max(1);

export const sourceSchema = z.object({
  ref: z.string().regex(/^s\d+$/),
  provider: z.enum(["internal", "website", "social_links", "directory", "institutional", "fixture"]),
  kind: z.enum(["internal_record", "official_website", "social_link", "directory", "institutional"]),
  url: z.string().regex(/^https?:\/\//).nullable(),
  title: z.string().nullable(),
  fetchedAt: z.string(),
  httpStatus: z.number().int().nullable(),
  contentSha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  bytes: z.number().int().nullable(),
  status: z.enum(["ok", "blocked_robots", "blocked_destination", "error", "skipped", "not_html"]),
  note: z.string().nullable(),
  reliability: conf,
});

export const factSchema = z.object({
  id: z.string().regex(/^f\d+$/),
  key: z.string().refine((k) => KNOWN_KEYS.includes(k), "clé inconnue"),
  value: z.string().nullable(),
  valueJson: z.unknown(),
  normalized: z.string().nullable(),
  status,
  confidence: conf,
  selfDeclared: z.boolean(),
  basis: z.array(z.string()),
  unknownReason: z.string().nullable(),
  conflict: z.boolean(),
  evidence: z.array(z.object({ sourceRef: z.string(), evidenceType, snippet: z.string().min(1).max(400), observedValue: z.string().nullable(), confidence: conf, collectedAt: z.string() })),
});

const item = z.object({
  label: z.string(), value: z.string(), status, confidence: conf, fact_ids: z.array(z.string()), audit_refs: z.array(z.string()),
  self_declared: z.boolean(), conflict: z.boolean(), note: z.string().nullable(),
});
const section = z.object({ title: z.string(), summary: z.string().nullable(), items: z.array(item) });

const SECTION_IDS = [
  "general_presentation", "commercial_identity", "sector", "products_services", "target_clientele", "apparent_positioning", "visual_identity",
  "digital_presence", "observed_strengths", "missing_information", "commercial_opportunities", "site_recommendations",
] as const;
export type SectionId = (typeof SECTION_IDS)[number];
export { SECTION_IDS };

const verified = z.object({ key: z.string(), label: z.string(), value: z.string(), fact_id: z.string(), confidence: conf, self_declared: z.boolean(), source_refs: z.array(z.string()) });
const inferredOut = z.object({ key: z.string(), label: z.string(), value: z.string(), fact_id: z.string(), confidence: conf, basis: z.array(z.string()) });
const offer = z.object({ name: z.string(), description: z.string().nullable(), price: z.object({ amount: z.number(), currency: z.string() }).nullable(), fact_id: z.string(), self_declared: z.boolean() });

export const builderOutputSchema = z.object({
  version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+$/),
  readiness: z.object({ ready: z.boolean(), blocking: z.array(z.string()), completeness: z.number().min(0).max(100), notes: z.array(z.string()) }),
  business_profile: z.object({
    business_id: z.string(), name: z.string().nullable(), legal_name: z.string().nullable(), registration_number: z.string().nullable(), sector: z.string().nullable(), sector_status: status,
    city: z.string().nullable(), country_code: z.string(), founding_year: z.string().nullable(), size: z.string().nullable(),
  }),
  brand_identity: z.object({
    promise: z.string().nullable(), tone: z.string().nullable(), tone_status: status, positioning: z.string().nullable(), positioning_status: status,
    reassurance: z.array(z.string()), differentiators: z.array(z.string()), logo_url: z.string().nullable(),
  }),
  target_audience: z.object({ customers: z.array(z.string()), needs: z.array(z.string()), problems_solved: z.array(z.string()), customers_status: status }),
  products: z.array(offer),
  services: z.array(offer),
  business_description: z.object({ text: z.string().nullable(), origin: origin.nullable(), fact_ids: z.array(z.string()) }),
  contact_information: z.object({
    phones: z.array(z.string()), emails: z.array(z.string()), whatsapp: z.array(z.string()), address: z.string().nullable(), city: z.string().nullable(), hours: z.array(z.string()),
    website: z.string().nullable(), social: z.object({ facebook: z.array(z.string()), instagram: z.array(z.string()), linkedin: z.array(z.string()), other: z.array(z.string()) }),
    conflicts: z.array(z.string()),
  }),
  visual_direction: z.object({
    colors: z.array(z.string()), logo_url: z.string().nullable(), fonts: z.array(z.string()), style: z.string().nullable(), origin, notes: z.array(z.string()),
  }),
  website_content: z.object({
    headline: z.object({ text: z.string().nullable(), origin: origin.nullable() }),
    subheadline: z.object({ text: z.string().nullable(), origin: origin.nullable() }),
    about: z.object({ text: z.string().nullable(), origin: origin.nullable() }),
    highlights: z.array(z.object({ text: z.string(), origin, fact_id: z.string().nullable() })),
    testimonials: z.array(z.object({ quote: z.string(), attribution: z.string().nullable(), fact_id: z.string() })),
    faq: z.array(z.object({ question: z.string(), answer: z.string(), fact_id: z.string() })),
    notice: z.string(),
  }),
  recommended_pages: z.array(z.object({ slug: z.string(), title: z.string(), reason: z.string(), required: z.boolean() })),
  calls_to_action: z.array(z.object({ type: z.enum(["whatsapp", "phone", "email", "visit", "contact_form"]), label: z.string(), target: z.string().nullable(), fact_id: z.string().nullable(), primary: z.boolean() })),
  verified_facts: z.array(verified),
  inferred_facts: z.array(inferredOut),
  missing_information: z.array(z.object({ key: z.string(), label: z.string(), reason: z.string(), impact: z.enum(["blocking", "important", "minor"]) })),
  source_references: z.array(z.object({ ref: z.string(), url: z.string().nullable(), kind: z.string(), provider: z.string(), fetched_at: z.string(), status: z.string() })),
});
export type BuilderOutput = z.infer<typeof builderOutputSchema>;

export const dossierSchema = z.object({
  schema_version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+$/),
  generated_at: z.string(),
  business: z.object({ id: z.string(), name: z.string(), city: z.string().nullable(), country_code: z.string(), prospect_source: z.string() }),
  research: z.object({
    job_id: z.string().nullable(),
    providers: z.array(z.object({ id: z.string(), label: z.string(), sources: z.number().int(), observations: z.number().int() })),
    excluded_providers: z.array(z.object({ id: z.string(), reason: z.string() })),
    restricted_excluded: z.array(z.string()),
    limitations: z.array(z.string()),
    rejected_observations: z.array(z.object({ key: z.string(), reason: z.string() })),
    dropped_inferences: z.array(z.object({ key: z.string(), reason: z.string() })),
    duration_ms: z.number().int().nonnegative(),
    previous_dossier_id: z.string().nullable(),
  }),
  completeness: z.object({
    score: z.number().int().min(0).max(100), status: z.enum(["complete", "incomplete"]), formula: z.string(), missing_core: z.array(z.string()),
    fields: z.array(z.object({ id: z.string(), label: z.string(), weight: z.number(), credit: z.number(), state: z.enum(["confirmed", "conflicted", "inferred", "unknown"]) })),
  }),
  sources: z.array(sourceSchema),
  facts: z.array(factSchema),
  conflicts: z.array(z.object({ key: z.string(), label: z.string(), values: z.array(z.object({ factId: z.string(), value: z.string(), confidence: conf, sources: z.array(z.string()) })) })),
  signals: z.object({
    pagesAnalyzed: z.number(), words: z.number(), formality: z.string(), exclamationsPer1000: z.number(), emojiCount: z.number(), avgSentenceWords: z.number(),
    qualityTerms: z.number(), priceTerms: z.number(), craftTerms: z.number(), warmthTerms: z.number(), paletteSize: z.number(), fontFamilies: z.array(z.string()),
  }),
  audit: z.object({ audit_id: z.string(), classification: z.string(), commercial_priority: z.string(), overall_score: z.number().nullable() }).nullable(),
  profile: z.object(Object.fromEntries(SECTION_IDS.map((s) => [s, section])) as Record<SectionId, typeof section>),
  builder_output: builderOutputSchema,
});
export type Dossier = z.infer<typeof dossierSchema>;
export type ProfileItem = z.infer<typeof item>;
export type ProfileSection = z.infer<typeof section>;

export class InvalidDossierError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidDossierError";
  }
}

const major = (v: string) => Number(v.split(".")[0]);

/**
 * Valide un dossier : forme (zod) PUIS cohérence (toute référence existe, tout fait confirmé a sa preuve, rien d'inconnu n'a de valeur).
 * Utilisé avant l'enregistrement ET par le Builder à la lecture (un dossier invalide n'est jamais consommé).
 */
export function validateDossier(input: unknown): Dossier {
  const parsed = dossierSchema.safeParse(input);
  if (!parsed.success) throw new InvalidDossierError(`Dossier invalide : ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} (${i.message})`).join(" ; ")}`);
  const d = parsed.data;
  if (major(d.schema_version) !== major(DOSSIER_SCHEMA_VERSION)) throw new InvalidDossierError(`Version de dossier non prise en charge : ${d.schema_version}`);
  if (major(d.builder_output.version) !== major(BUILDER_OUTPUT_VERSION)) throw new InvalidDossierError(`Version de sortie Builder non prise en charge : ${d.builder_output.version}`);
  const refs = new Set(d.sources.map((s) => s.ref));
  if (refs.size !== d.sources.length) throw new InvalidDossierError("Références de source en double");
  const facts = new Map(d.facts.map((f) => [f.id, f]));
  if (facts.size !== d.facts.length) throw new InvalidDossierError("Identifiants de fait en double");
  for (const f of d.facts) {
    if (f.status === "CONFIRMED" && f.evidence.length === 0) throw new InvalidDossierError(`Fait confirmé sans preuve : ${f.key}`);
    if (f.status === "UNKNOWN" && (f.value !== null || !f.unknownReason)) throw new InvalidDossierError(`Fait inconnu incohérent : ${f.key}`);
    if (f.status === "INFERRED" && (f.basis.length === 0 || f.confidence > 0.75)) throw new InvalidDossierError(`Hypothèse incohérente : ${f.key}`);
    for (const e of f.evidence) if (!refs.has(e.sourceRef)) throw new InvalidDossierError(`Preuve vers une source inexistante : ${f.key} → ${e.sourceRef}`);
  }
  for (const id of SECTION_IDS) {
    for (const it of d.profile[id].items) for (const fid of it.fact_ids) if (!facts.has(fid)) throw new InvalidDossierError(`Section ${id} : fait inexistant ${fid}`);
  }
  for (const v of d.builder_output.verified_facts) {
    const f = facts.get(v.fact_id);
    if (!f || f.status !== "CONFIRMED") throw new InvalidDossierError(`Sortie Builder : « fait vérifié » qui n'est pas confirmé (${v.key})`);
  }
  for (const v of d.builder_output.inferred_facts) {
    const f = facts.get(v.fact_id);
    if (!f || f.status !== "INFERRED") throw new InvalidDossierError(`Sortie Builder : « hypothèse » qui n'en est pas une (${v.key})`);
  }
  for (const s of d.builder_output.source_references) if (!refs.has(s.ref)) throw new InvalidDossierError(`Sortie Builder : source inexistante ${s.ref}`);
  if (d.completeness.formula !== COMPLETENESS_FORMULA) throw new InvalidDossierError(`Formule de complétude inconnue : ${d.completeness.formula}`);
  return d;
}
