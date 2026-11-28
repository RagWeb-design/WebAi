import { normalizeName, normalizePhone } from "../prospector/normalize";

/**
 * Taxonomie des informations recherchées. Chaque clé précise sa cardinalité :
 *  single : une seule valeur est possible (deux valeurs différentes = CONTRADICTION à signaler) ;
 *  multi  : plusieurs valeurs coexistent (services, téléphones…), sans contradiction possible.
 */

export type KeyGroup = "identity" | "offer" | "brand" | "market" | "contact" | "content";

export interface KeySpec {
  label: string;
  group: KeyGroup;
  cardinality: "single" | "multi";
  normalize: (v: string) => string;
  /**
   * Deux valeurs normalisées différentes mais COMPATIBLES (l'une complète l'autre, ex. « Rue A, Conakry » et « Rue A, Conakry, GN »)
   * ne sont pas une contradiction : elles sont fusionnées. Réservé aux clés à valeur unique.
   */
  compatible?: (a: string, b: string) => boolean;
  /** Valeur retenue quand deux valeurs compatibles sont fusionnées : la plus complète (adresse) ou la plus courte (nom). */
  prefer?: "longest" | "shortest";
}

/** Vrai si tous les mots de la plus courte valeur figurent dans la plus longue. */
const containment = (a: string, b: string) => {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const st = short.split(" ").filter((t) => t.length > 0);
  const lt = new Set(long.split(" "));
  return st.length > 0 && st.every((t) => lt.has(t));
};

const text = (v: string) =>
  v.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const digits = (v: string) => v.replace(/\D/g, "");
const url = (v: string) => {
  try {
    const u = new URL(v);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return text(v);
  }
};

export const KEY_SPECS: Record<string, KeySpec> = {
  "identity.commercial_name": { label: "Nom commercial", group: "identity", cardinality: "single", normalize: (v) => normalizeName(v), compatible: containment, prefer: "shortest" },
  "identity.legal_name": { label: "Nom officiel", group: "identity", cardinality: "single", normalize: (v) => normalizeName(v), compatible: containment, prefer: "shortest" },
  "identity.registration_number": { label: "Numéro d'immatriculation", group: "identity", cardinality: "single", normalize: (v) => v.replace(/[^A-Za-z0-9]/g, "").toUpperCase() },
  "identity.sector": { label: "Secteur d'activité", group: "identity", cardinality: "single", normalize: text },
  "identity.subsector": { label: "Sous-secteur", group: "identity", cardinality: "single", normalize: text },
  "identity.location.city": { label: "Ville", group: "identity", cardinality: "single", normalize: text },
  "identity.location.address": { label: "Adresse", group: "identity", cardinality: "single", normalize: text, compatible: containment },
  "identity.founding_year": { label: "Année de création", group: "identity", cardinality: "single", normalize: digits },
  "identity.description": { label: "Présentation", group: "identity", cardinality: "multi", normalize: text },
  "identity.size": { label: "Taille approximative", group: "identity", cardinality: "single", normalize: text },
  "offer.service": { label: "Service", group: "offer", cardinality: "multi", normalize: text },
  "offer.product": { label: "Produit", group: "offer", cardinality: "multi", normalize: text },
  "offer.category": { label: "Catégorie", group: "offer", cardinality: "multi", normalize: text },
  "offer.price": { label: "Tarif public", group: "offer", cardinality: "multi", normalize: text },
  "offer.special_offer": { label: "Offre particulière", group: "offer", cardinality: "multi", normalize: text },
  "offer.differentiator": { label: "Élément de différenciation", group: "offer", cardinality: "multi", normalize: text },
  "brand.promise": { label: "Promesse commerciale", group: "brand", cardinality: "multi", normalize: text },
  "brand.tone": { label: "Ton de communication", group: "brand", cardinality: "single", normalize: text },
  "brand.positioning": { label: "Positionnement apparent", group: "brand", cardinality: "single", normalize: text },
  "brand.style": { label: "Style visuel", group: "brand", cardinality: "single", normalize: text },
  "brand.colors": { label: "Couleurs de marque", group: "brand", cardinality: "multi", normalize: (v) => v.toLowerCase() },
  "brand.logo": { label: "Logo", group: "brand", cardinality: "multi", normalize: url },
  "brand.reassurance": { label: "Élément de réassurance", group: "brand", cardinality: "multi", normalize: text },
  "market.customers": { label: "Clientèle cible", group: "market", cardinality: "multi", normalize: text },
  "market.needs": { label: "Besoins adressés", group: "market", cardinality: "multi", normalize: text },
  "market.problems_solved": { label: "Problèmes résolus", group: "market", cardinality: "multi", normalize: text },
  "market.arguments": { label: "Arguments commerciaux", group: "market", cardinality: "multi", normalize: text },
  "market.competition": { label: "Positionnement concurrentiel", group: "market", cardinality: "multi", normalize: text },
  "contact.phone": { label: "Téléphone professionnel", group: "contact", cardinality: "multi", normalize: (v) => normalizePhone(v) ?? digits(v) },
  "contact.email": { label: "E-mail professionnel", group: "contact", cardinality: "multi", normalize: (v) => v.trim().toLowerCase() },
  "contact.whatsapp": { label: "WhatsApp professionnel", group: "contact", cardinality: "multi", normalize: (v) => normalizePhone(v) ?? digits(v) },
  "contact.website": { label: "Site Internet", group: "contact", cardinality: "single", normalize: url },
  "contact.facebook": { label: "Facebook", group: "contact", cardinality: "multi", normalize: url },
  "contact.instagram": { label: "Instagram", group: "contact", cardinality: "multi", normalize: url },
  "contact.linkedin": { label: "LinkedIn", group: "contact", cardinality: "multi", normalize: url },
  "contact.other_channel": { label: "Autre canal public", group: "contact", cardinality: "multi", normalize: url },
  "contact.hours": { label: "Horaires", group: "contact", cardinality: "multi", normalize: text },
  "content.faq": { label: "Question fréquente", group: "content", cardinality: "multi", normalize: text },
  "content.testimonial": { label: "Témoignage public", group: "content", cardinality: "multi", normalize: text },
};

export const KNOWN_KEYS = Object.keys(KEY_SPECS);

export function specOf(key: string): KeySpec {
  const s = KEY_SPECS[key];
  if (!s) throw new Error(`Clé d'information inconnue : ${key}`);
  return s;
}

export function normalizeValue(key: string, value: string): string {
  return specOf(key).normalize(value.trim());
}
