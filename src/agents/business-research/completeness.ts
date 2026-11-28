import type { Fact } from "./types";

/**
 * Complétude du dossier : la QUANTITÉ d'informations fiables disponibles pour construire le site.
 * Ce n'est PAS un jugement sur la qualité de l'entreprise : une entreprise excellente mais discrète en ligne aura un dossier peu complet.
 */

export const COMPLETENESS_FORMULA = "completeness-1.0.0";

export interface CompletenessField {
  id: string;
  label: string;
  weight: number;
  /** Au moins un de ces faits suffit à remplir le champ. */
  keys: string[];
  /** Champ indispensable pour déclarer le dossier « complet ». */
  core?: boolean;
}

export const COMPLETENESS_FIELDS: CompletenessField[] = [
  { id: "name", label: "Nom commercial", weight: 8, keys: ["identity.commercial_name"], core: true },
  { id: "sector", label: "Secteur d'activité", weight: 8, keys: ["identity.sector"] },
  { id: "description", label: "Présentation de l'entreprise", weight: 10, keys: ["identity.description"] },
  { id: "offer", label: "Services ou produits", weight: 14, keys: ["offer.service", "offer.product"], core: true },
  { id: "price", label: "Tarifs publics", weight: 4, keys: ["offer.price"] },
  { id: "phone", label: "Téléphone", weight: 10, keys: ["contact.phone"] },
  { id: "address", label: "Adresse", weight: 8, keys: ["identity.location.address"] },
  { id: "digital_contact", label: "E-mail ou WhatsApp", weight: 6, keys: ["contact.email", "contact.whatsapp"] },
  { id: "hours", label: "Horaires", weight: 4, keys: ["contact.hours"] },
  { id: "visual", label: "Couleurs ou logo", weight: 5, keys: ["brand.colors", "brand.logo"] },
  { id: "promise", label: "Promesse commerciale", weight: 5, keys: ["brand.promise"] },
  { id: "audience", label: "Clientèle cible", weight: 4, keys: ["market.customers"] },
  { id: "differentiator", label: "Éléments de différenciation", weight: 4, keys: ["offer.differentiator"] },
  { id: "testimonials", label: "Témoignages publics", weight: 3, keys: ["content.testimonial"] },
  { id: "faq", label: "Questions fréquentes", weight: 2, keys: ["content.faq"] },
  { id: "social", label: "Réseaux sociaux", weight: 3, keys: ["contact.facebook", "contact.instagram", "contact.linkedin"] },
  { id: "legal", label: "Nom officiel", weight: 2, keys: ["identity.legal_name"] },
];

/** Contact joignable : au moins un moyen confirmé, indispensable pour une démonstration contactable. */
const CORE_CONTACT_KEYS = ["contact.phone", "contact.email", "contact.whatsapp"];

/** Crédit selon la fiabilité : confirmé 1, confirmé mais contredit 0,5, hypothèse 0,3, inconnu 0. */
export const CREDIT = { confirmed: 1, conflicted: 0.5, inferred: 0.3, unknown: 0 } as const;
export const COMPLETE_THRESHOLD = 65;

export interface FieldCompleteness {
  id: string;
  label: string;
  weight: number;
  credit: number;
  state: "confirmed" | "conflicted" | "inferred" | "unknown";
}

export interface Completeness {
  score: number;
  status: "complete" | "incomplete";
  formula: string;
  fields: FieldCompleteness[];
  /** Éléments indispensables qui manquent (vide si le dossier est complet). */
  missingCore: string[];
}

function creditFor(facts: Fact[], keys: string[]): { credit: number; state: FieldCompleteness["state"] } {
  const hits = facts.filter((f) => keys.includes(f.key) && f.status !== "UNKNOWN");
  if (hits.some((f) => f.status === "CONFIRMED" && !f.conflict)) return { credit: CREDIT.confirmed, state: "confirmed" };
  if (hits.some((f) => f.status === "CONFIRMED" && f.conflict)) return { credit: CREDIT.conflicted, state: "conflicted" };
  if (hits.some((f) => f.status === "INFERRED")) return { credit: CREDIT.inferred, state: "inferred" };
  return { credit: CREDIT.unknown, state: "unknown" };
}

export function computeCompleteness(facts: Fact[]): Completeness {
  const fields: FieldCompleteness[] = COMPLETENESS_FIELDS.map((f) => {
    const { credit, state } = creditFor(facts, f.keys);
    return { id: f.id, label: f.label, weight: f.weight, credit, state };
  });
  const score = Math.round(fields.reduce((a, f) => a + f.weight * f.credit, 0));
  const missingCore: string[] = [];
  for (const f of COMPLETENESS_FIELDS.filter((x) => x.core)) {
    if (creditFor(facts, f.keys).state !== "confirmed") missingCore.push(f.label);
  }
  if (creditFor(facts, CORE_CONTACT_KEYS).state !== "confirmed") missingCore.push("Moyen de contact confirmé");
  return { score, status: score >= COMPLETE_THRESHOLD && missingCore.length === 0 ? "complete" : "incomplete", formula: COMPLETENESS_FORMULA, fields, missingCore };
}
