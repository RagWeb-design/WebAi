import type { OnboardingHandoff } from "./handoff";
import { INFO_KEYS, INFO_STATUSES, type InfoItem, type InfoKey, type InfoSource, type InfoStatus } from "./types";

/**
 * Collecte des informations : ce que le projet VENDU exige, rien de plus. Une information n'existe que si sa source est connue : jamais d'invention.
 * Les informations déjà confirmées dans le dossier commercial sont reprises « reçu, à vérifier » (un humain les vérifie) ; les autres sont « manquant ».
 */

export interface PlannedItem {
  key: InfoKey; label: string; required: boolean; status: Extract<InfoStatus, "missing" | "to_verify" | "not_applicable">;
  value: unknown | null; sourceKind: InfoSource | null; sourceRef: string | null; note: string | null; applicabilityReason: string | null;
}

interface CatalogEntry { label: string; required: boolean; applicable?: (d: OnboardingHandoff) => string | null /* motif de « non applicable » */ }

const has = (d: OnboardingHandoff, re: RegExp): boolean => d.brief.features.some((f) => re.test(f)) || d.services.some((s) => re.test(s.label));
const BOOKING = /(r[ée]servation|commande|panier|paiement en ligne|prise de rendez-vous|booking)/i;
const PRICES = /(prix|tarif|menu|carte|catalogue|boutique|e-?commerce)/i;

export const INFO_CATALOG: Record<InfoKey, CatalogEntry> = {
  commercial_name: { label: "Nom commercial", required: true },
  logo: { label: "Logo", required: false },
  brand_identity: { label: "Couleurs et identité visuelle", required: false },
  company_presentation: { label: "Présentation de l'entreprise", required: true },
  products_services: { label: "Produits et services", required: true },
  prices: {
    label: "Tarifs", required: false,
    applicable: (d) => (["ecommerce", "catalog", "restaurant", "hotel", "booking"].includes(d.brief.projectType) || has(d, PRICES) ? null : "Aucun tarif à publier dans le projet vendu."),
  },
  media: { label: "Photos et vidéos", required: false },
  contacts: { label: "Coordonnées de contact", required: true },
  address: { label: "Adresse", required: true },
  opening_hours: {
    label: "Horaires d'ouverture", required: false,
    applicable: (d) => (["restaurant", "hotel", "services", "professional", "showcase", "booking"].includes(d.brief.projectType) ? null : "Pas d'horaires à publier pour ce type de projet."),
  },
  social_networks: { label: "Réseaux sociaux", required: false },
  booking_order_info: {
    label: "Informations de réservation / commande", required: true,
    applicable: (d) => (["ecommerce", "booking", "hotel"].includes(d.brief.projectType) || has(d, BOOKING) ? null : "Aucune réservation ni commande dans le projet vendu."),
  },
  wanted_pages: { label: "Pages souhaitées", required: true },
  languages: { label: "Langues du site", required: true },
  legal_mentions: { label: "Mentions légales et informations réglementaires", required: true },
};

/** Plan de collecte pour un dossier validé. Aucune valeur n'est inventée : seules les informations du dossier commercial sont reprises. */
export function planInfoItems(d: OnboardingHandoff, handoffId: string): PlannedItem[] {
  const ref = `handoff:${handoffId}`;
  const fromHandoff = (key: InfoKey, value: unknown): Pick<PlannedItem, "status" | "value" | "sourceKind" | "sourceRef"> => ({ status: "to_verify", value, sourceKind: "sales_handoff", sourceRef: ref });
  return INFO_KEYS.map((key): PlannedItem => {
    const c = INFO_CATALOG[key];
    const base = { key, label: c.label, required: c.required, note: null, applicabilityReason: null };
    const na = c.applicable?.(d) ?? null;
    if (na) return { ...base, required: false, status: "not_applicable", value: null, sourceKind: null, sourceRef: null, applicabilityReason: na };
    const missing: PlannedItem = { ...base, status: "missing", value: null, sourceKind: null, sourceRef: null };
    switch (key) {
      case "commercial_name": return { ...base, ...fromHandoff(key, d.client.companyName) };
      case "contacts": return { ...base, ...fromHandoff(key, d.client.channels) };
      case "languages": return { ...base, ...fromHandoff(key, d.brief.languages) };
      case "wanted_pages": return { ...missing, note: `Le projet vendu comprend ${d.brief.pageCount} page(s) : les titres sont à confirmer avec le client.` };
      case "booking_order_info": return { ...missing, note: "Fonctionnalité vendue : collecter le fonctionnement souhaité (réservation ou commande)." };
      default: return missing;
    }
  });
}

/** Fusion idempotente : on n'ajoute que les clés absentes, on ne réécrit JAMAIS ce qu'un humain a saisi ou vérifié. */
export function itemsToCreate(existing: readonly Pick<InfoItem, "key">[], planned: readonly PlannedItem[]): PlannedItem[] {
  const have = new Set(existing.map((e) => e.key));
  return planned.filter((p) => !have.has(p.key));
}

export interface Completeness {
  counts: Record<InfoStatus, number>; total: number; requiredMissing: InfoKey[]; requiredToVerify: InfoKey[]; ready: boolean; percentReceived: number;
}
/** « Prêt » = aucune information indispensable manquante (miroir de la condition de passage au cahier des charges). */
export function completeness(items: readonly Pick<InfoItem, "key" | "status" | "required">[]): Completeness {
  const counts = Object.fromEntries(INFO_STATUSES.map((s) => [s, 0])) as Record<InfoStatus, number>;
  for (const i of items) counts[i.status]++;
  const requiredMissing = items.filter((i) => i.required && i.status === "missing").map((i) => i.key);
  const requiredToVerify = items.filter((i) => i.required && i.status === "to_verify").map((i) => i.key);
  const applicable = items.filter((i) => i.status !== "not_applicable").length;
  const received = counts.verified + counts.to_verify;
  return { counts, total: items.length, requiredMissing, requiredToVerify, ready: items.length > 0 && requiredMissing.length === 0, percentReceived: applicable === 0 ? 100 : Math.round((received / applicable) * 100) };
}

/** Contacts du dossier commercial : repris tels quels. */
export function plannedContacts(d: OnboardingHandoff): { name: string; role: string | null; channel: string; value: string; isPrimary: boolean }[] {
  const known = new Set(["whatsapp", "email", "phone", "in_person", "other"]);
  return d.client.channels.map((c, i) => ({ name: d.client.contactName ?? d.client.companyName, role: d.client.contactName ? "Contact principal" : null, channel: known.has(c.channel) ? c.channel : "other", value: c.value, isPrimary: i === 0 }));
}
