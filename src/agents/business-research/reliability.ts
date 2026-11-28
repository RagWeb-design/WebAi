import { RESTRICTED_PROVIDERS, type Evidence, type EvidenceType, type Fact, type Inference, type Observation, type SourceRecord } from "./types";
import { KNOWN_KEYS, normalizeValue, specOf } from "./keys";

/**
 * Système de fiabilité. Règles :
 *  - un fait CONFIRMED est une valeur OBSERVÉE dans une source, avec un extrait comme preuve ;
 *  - un fait INFERRED cite ses fondements, a une confiance plafonnée (0,75) et ne remplace jamais un fait confirmé ;
 *  - un fait UNKNOWN n'a pas de valeur : une information inconnue n'est jamais inventée ;
 *  - deux valeurs différentes pour une information à valeur unique sont une CONTRADICTION : les deux sont conservées,
 *    avec leurs sources, et signalées.
 */

export class InvalidFactError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidFactError";
  }
}

export const MAX_INFERRED_CONFIDENCE = 0.75;
const MAX_SNIPPET = 400;
const CONFLICT_PENALTY = 0.8;

/** Fiabilité maximale selon le type de preuve (une donnée structurée vaut plus qu'un texte libre). */
export const EVIDENCE_CONFIDENCE: Record<EvidenceType, number> = {
  structured_data: 0.95, meta_tag: 0.85, official_text: 0.85, published_link: 0.9, internal_record: 0.7, directory_listing: 0.6, stylesheet: 0.8,
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

/** Confiance de plusieurs preuves INDÉPENDANTES : deux sources qui concordent valent plus qu'une seule. */
export function combineConfidence(values: number[]): number {
  if (values.length === 0) return 0;
  return round2(Math.min(0.99, 1 - values.reduce((p, c) => p * (1 - clamp01(c)), 1)));
}

export function isRestrictedProvider(provider: string): boolean {
  return (RESTRICTED_PROVIDERS as readonly string[]).includes(provider);
}

/**
 * Les pages d'un MÊME site ne sont pas des témoins indépendants : on ne garde que la meilleure preuve par origine
 * (nom d'hôte pour le web, fournisseur sinon). Seules des origines différentes (ex. site officiel + annuaire) se renforcent.
 */
function originOf(src: SourceRecord | undefined): string {
  if (!src) return "?";
  if (src.url) {
    try {
      return new URL(src.url).hostname.replace(/^www\./, "").toLowerCase();
    } catch {
      /* URL invalide : repli sur le fournisseur */
    }
  }
  return src.provider;
}
function independentConfidences(evidence: Evidence[], bySource: Map<string, SourceRecord>): number[] {
  const best = new Map<string, number>();
  for (const e of evidence) {
    const o = originOf(bySource.get(e.sourceRef));
    best.set(o, Math.max(best.get(o) ?? 0, e.confidence));
  }
  return [...best.values()];
}

const PLACEHOLDER_TEXT = /(lorem ipsum|dolor sit amet|\bx{3,}\b|à (définir|compléter|venir|renseigner)|\ba (definir|completer|renseigner)\b|votre (adresse|nom|texte|t[eé]l[eé]phone|e-?mail|slogan|activit[eé])\b|nom de (l['’]|la )?(entreprise|soci[eé]t[eé])|texte (par d[eé]faut|d['’]exemple)|coming soon|bient[oô]t disponible|\bn\/?a\b|non renseign[eé]|your (name|address|email|company)|\bTBD\b|insérer (le|votre|un)|ins[eé]rez)/i;
const PLACEHOLDER_EMAIL = /(@(example\.(com|org|net)|domain\.|domaine\.|email\.com|test\.com|votresite|votredomaine|yourdomain|monsite)|^(votre|email|e-?mail|nom|name|test|exemple|example|prenom\.nom|john\.doe)@)/i;

/**
 * Valeur factice : texte de remplissage de modèle de site (lorem ipsum, « votre adresse ici »), numéro bidon (0000000, 123456789),
 * e-mail d'exemple. Une valeur factice n'est PAS une information : elle est refusée, jamais enregistrée comme un fait.
 */
export function isPlaceholder(key: string, value: string): boolean {
  const v = value.trim();
  if (key === "contact.phone" || key === "contact.whatsapp") {
    const d = v.replace(/\D/g, "").replace(/^(00)?224/, "");
    return d.length < 6 || /^(\d)\1+$/.test(d) || "0123456789".includes(d) || "9876543210".includes(d) || /^0+$/.test(d);
  }
  if (key === "contact.email") return PLACEHOLDER_EMAIL.test(v);
  if (key === "brand.colors" || key === "brand.logo" || key.startsWith("contact.")) return false;
  return PLACEHOLDER_TEXT.test(v);
}

export interface RejectedObservation {
  observation: Observation;
  reason: string;
}

export interface MergeResult {
  facts: Fact[];
  rejected: RejectedObservation[];
}

/**
 * Fusionne les observations en faits : normalise, dédoublonne (même valeur = un seul fait, plusieurs preuves),
 * combine la confiance et détecte les contradictions. Toute observation sans preuve valable est REJETÉE, pas corrigée.
 */
export function mergeObservations(observations: Observation[], sources: SourceRecord[], collectedAt: string): MergeResult {
  const bySource = new Map(sources.map((s) => [s.ref, s]));
  const rejected: RejectedObservation[] = [];
  const groups = new Map<string, { key: string; normalized: string; value: string; valueJson: unknown; evidence: Evidence[]; selfDeclared: boolean[] }>();

  for (const o of observations) {
    const reject = (reason: string) => void rejected.push({ observation: o, reason });
    if (!KNOWN_KEYS.includes(o.key)) {
      reject("clé inconnue");
      continue;
    }
    const src = bySource.get(o.sourceRef);
    if (!src) {
      reject("source inconnue");
      continue;
    }
    if (isRestrictedProvider(src.provider)) {
      reject("source restreinte (décision D-013)");
      continue;
    }
    if (src.status !== "ok") {
      reject(`source non exploitable (${src.status})`);
      continue;
    }
    const value = (o.value ?? "").trim();
    const snippet = o.snippet.replace(/\s+/g, " ").trim().slice(0, MAX_SNIPPET);
    if (value === "") {
      reject("valeur vide");
      continue;
    }
    if (snippet === "") {
      reject("aucune preuve (extrait vide)");
      continue;
    }
    if (isPlaceholder(o.key, value)) {
      reject("valeur factice (texte de remplissage ou donnée d'exemple)");
      continue;
    }
    const normalized = normalizeValue(o.key, value);
    if (normalized === "") {
      reject("valeur inexploitable après normalisation");
      continue;
    }
    const gk = `${o.key}\u0000${normalized}`;
    const g = groups.get(gk) ?? { key: o.key, normalized, value, valueJson: o.valueJson ?? null, evidence: [], selfDeclared: [] };
    if (!g.evidence.some((e) => e.sourceRef === o.sourceRef)) {
      g.evidence.push({
        sourceRef: o.sourceRef, evidenceType: o.evidenceType, snippet, observedValue: value, collectedAt,
        confidence: round2(Math.min(o.confidence ?? EVIDENCE_CONFIDENCE[o.evidenceType], src.reliability)),
      });
      g.selfDeclared.push(o.selfDeclared === true);
    }
    groups.set(gk, g);
  }

  // Valeurs compatibles d'une clé à valeur unique (l'une complète l'autre) : fusionnées, ce n'est pas une contradiction.
  const merged: typeof groups = new Map();
  for (const [gk, g] of groups) {
    const compatible = specOf(g.key).compatible;
    const twin = compatible ? [...merged.values()].find((m) => m.key === g.key && compatible(m.normalized, g.normalized)) : undefined;
    if (!twin) {
      merged.set(gk, g);
      continue;
    }
    for (const e of g.evidence) if (!twin.evidence.some((x) => x.sourceRef === e.sourceRef)) twin.evidence.push(e);
    twin.selfDeclared.push(...g.selfDeclared);
    const shortest = specOf(g.key).prefer === "shortest";
    if (shortest ? g.value.length < twin.value.length : g.value.length > twin.value.length) {
      twin.value = g.value;
      twin.normalized = g.normalized;
    }
  }

  const facts: Fact[] = [];
  let n = 0;
  for (const g of merged.values()) {
    facts.push({
      id: `f${++n}`, key: g.key, value: g.value, valueJson: g.valueJson, normalized: g.normalized, status: "CONFIRMED",
      confidence: combineConfidence(independentConfidences(g.evidence, bySource)), selfDeclared: g.selfDeclared.every(Boolean), basis: [], unknownReason: null,
      conflict: false, evidence: g.evidence,
    });
  }

  // Contradictions : plusieurs valeurs normalisées différentes pour une clé à valeur unique
  const byKey = new Map<string, Fact[]>();
  for (const f of facts) byKey.set(f.key, [...(byKey.get(f.key) ?? []), f]);
  for (const [key, list] of byKey) {
    if (specOf(key).cardinality === "single" && list.length > 1) {
      for (const f of list) {
        f.conflict = true;
        f.confidence = round2(f.confidence * CONFLICT_PENALTY);
      }
    }
  }
  return { facts, rejected };
}

export interface InferenceResult {
  facts: Fact[];
  dropped: { inference: Inference; reason: string }[];
}

/** Ajoute des hypothèses fondées. Une hypothèse sans fondement valide, ou qui contredirait un fait confirmé, est écartée. */
export function addInferences(existing: Fact[], inferences: Inference[], sourceRefs: Set<string>): InferenceResult {
  const out: Fact[] = [];
  const dropped: InferenceResult["dropped"] = [];
  let n = existing.length;
  for (const inf of inferences) {
    const drop = (reason: string) => void dropped.push({ inference: inf, reason });
    if (!KNOWN_KEYS.includes(inf.key)) {
      drop("clé inconnue");
      continue;
    }
    if (inf.basis.length === 0) {
      drop("aucun fondement");
      continue;
    }
    const validBasis = inf.basis.every((b) => (b.startsWith("fact:") ? existing.some((f) => f.status === "CONFIRMED" && f.key === b.slice(5)) : b.startsWith("source:") && sourceRefs.has(b.slice(7))));
    if (!validBasis) {
      drop("fondement introuvable");
      continue;
    }
    const normalized = normalizeValue(inf.key, inf.value);
    const sameKeyConfirmed = existing.filter((f) => f.key === inf.key && f.status === "CONFIRMED");
    // un fait vérifié n'est jamais remplacé par une supposition
    if (specOf(inf.key).cardinality === "single" ? sameKeyConfirmed.length > 0 : sameKeyConfirmed.some((f) => f.normalized === normalized)) {
      drop("un fait confirmé existe déjà");
      continue;
    }
    out.push({
      id: `f${++n}`, key: inf.key, value: inf.value, valueJson: inf.valueJson ?? { rationale: inf.rationale }, normalized, status: "INFERRED",
      confidence: round2(Math.min(inf.confidence, MAX_INFERRED_CONFIDENCE)), selfDeclared: false, basis: inf.basis, unknownReason: null, conflict: false, evidence: [],
    });
  }
  return { facts: out, dropped };
}

/** Pour chaque information attendue sans valeur, crée un fait UNKNOWN avec la raison. Jamais de valeur de remplissage. */
export function addUnknowns(existing: Fact[], wanted: { key: string; reason: string }[]): Fact[] {
  const out: Fact[] = [];
  let n = existing.length;
  for (const w of wanted) {
    if (existing.some((f) => f.key === w.key && f.status !== "UNKNOWN")) continue;
    if (out.some((f) => f.key === w.key)) continue;
    out.push({ id: `f${++n}`, key: w.key, value: null, valueJson: null, normalized: null, status: "UNKNOWN", confidence: 0, selfDeclared: false, basis: [], unknownReason: w.reason, conflict: false, evidence: [] });
  }
  return out;
}

/** Vérifie les invariants. Une violation est une erreur de programmation : le dossier n'est pas enregistré. */
export function validateFacts(facts: Fact[], sourceRefs: Set<string>): void {
  const ids = new Set<string>();
  for (const f of facts) {
    if (ids.has(f.id)) throw new InvalidFactError(`Identifiant en double : ${f.id}`);
    ids.add(f.id);
    if (!KNOWN_KEYS.includes(f.key)) throw new InvalidFactError(`Clé inconnue : ${f.key}`);
    if (f.status === "CONFIRMED") {
      if (f.value === null || f.value.trim() === "") throw new InvalidFactError(`${f.key} : fait confirmé sans valeur`);
      if (f.evidence.length === 0) throw new InvalidFactError(`${f.key} : fait confirmé sans preuve`);
      for (const e of f.evidence) {
        if (!sourceRefs.has(e.sourceRef)) throw new InvalidFactError(`${f.key} : source introuvable (${e.sourceRef})`);
        if (e.snippet.trim() === "") throw new InvalidFactError(`${f.key} : preuve sans extrait`);
      }
    } else if (f.status === "INFERRED") {
      if (f.basis.length === 0) throw new InvalidFactError(`${f.key} : hypothèse sans fondement`);
      if (f.confidence > MAX_INFERRED_CONFIDENCE) throw new InvalidFactError(`${f.key} : hypothèse trop sûre d'elle (${f.confidence})`);
      if (f.value === null) throw new InvalidFactError(`${f.key} : hypothèse sans valeur`);
    } else {
      if (f.value !== null || f.valueJson !== null) throw new InvalidFactError(`${f.key} : information inconnue avec une valeur`);
      if (f.evidence.length > 0) throw new InvalidFactError(`${f.key} : information inconnue avec des preuves`);
      if (!f.unknownReason) throw new InvalidFactError(`${f.key} : information inconnue sans raison`);
    }
    if (f.conflict && specOf(f.key).cardinality !== "single") throw new InvalidFactError(`${f.key} : contradiction sur une clé multivaluée`);
  }
}

export interface Conflict {
  key: string;
  label: string;
  values: { factId: string; value: string; confidence: number; sources: string[] }[];
}

export function listConflicts(facts: Fact[]): Conflict[] {
  const out: Conflict[] = [];
  for (const key of new Set(facts.filter((f) => f.conflict).map((f) => f.key))) {
    out.push({
      key, label: specOf(key).label,
      values: facts.filter((f) => f.key === key && f.conflict).map((f) => ({ factId: f.id, value: f.value ?? "", confidence: f.confidence, sources: f.evidence.map((e) => e.sourceRef) })),
    });
  }
  return out;
}
