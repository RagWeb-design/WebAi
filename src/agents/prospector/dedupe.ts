import { distanceMeters, nameSimilarity } from "./normalize";

/** Ce que le dédoublonnage compare : un prospect déjà enregistré, ou un candidat normalisé. */
export interface Comparable {
  source: string;
  sourceId: string;
  normalizedName: string;
  city: string | null;
  phone: string | null;
  websiteDomain: string | null;
  lat: number | null;
  lng: number | null;
}

export type DuplicateReason = "same_source_id" | "same_name_and_city" | "same_phone" | "same_domain" | "same_location";

export interface DuplicateMatch<T extends Comparable> {
  existing: T;
  reason: DuplicateReason;
}

/**
 * Cherche un doublon parmi des prospects existants.
 *
 * Règles, de la plus sûre à la moins sûre :
 *  1. même source et même identifiant ;
 *  2. même nom normalisé dans la même ville (deux succursales d'une chaîne dans des villes différentes
 *     ne sont PAS des doublons) ;
 *  3. même téléphone et noms proches, sans ville différente ;
 *  4. même domaine de site et noms proches, sans ville différente ;
 *  5. à moins de 50 m et noms proches.
 * Un téléphone ou un domaine partagé seul ne suffit jamais : une chaîne partage les deux entre ses succursales.
 */
export function findDuplicate<T extends Comparable>(candidate: Comparable, existing: readonly T[]): DuplicateMatch<T> | null {
  for (const e of existing) {
    if (e.source === candidate.source && e.sourceId === candidate.sourceId) return { existing: e, reason: "same_source_id" };
  }
  for (const e of existing) {
    const sameCity = e.city !== null && candidate.city !== null && e.city.toLowerCase() === candidate.city.toLowerCase();
    if (sameCity && e.normalizedName === candidate.normalizedName) return { existing: e, reason: "same_name_and_city" };
  }
  for (const e of existing) {
    const sim = nameSimilarity(e.normalizedName, candidate.normalizedName);
    // villes toutes deux connues et différentes : deux succursales, jamais un doublon par téléphone ou domaine
    const otherCity = e.city !== null && candidate.city !== null && e.city.toLowerCase() !== candidate.city.toLowerCase();
    if (!otherCity && candidate.phone !== null && e.phone === candidate.phone && sim >= 0.5) {
      return { existing: e, reason: "same_phone" };
    }
    if (!otherCity && candidate.websiteDomain !== null && e.websiteDomain === candidate.websiteDomain && sim >= 0.6) {
      return { existing: e, reason: "same_domain" };
    }
    if (
      candidate.lat !== null && candidate.lng !== null && e.lat !== null && e.lng !== null &&
      sim >= 0.6 && distanceMeters(candidate.lat, candidate.lng, e.lat, e.lng) <= 50
    ) {
      return { existing: e, reason: "same_location" };
    }
  }
  return null;
}
