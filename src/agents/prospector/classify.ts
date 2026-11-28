/**
 * Classification du secteur d'activité. Les secteurs correspondent aux modèles de la bibliothèque de sites.
 * Règle : mieux vaut « unknown » qu'un secteur faux. En dessous du seuil, un humain tranche.
 */

export const SECTORS = [
  "restaurant", "health", "auto", "hotel", "retail", "beauty", "construction", "education", "real_estate",
  "professional_services", "unknown",
] as const;
export type Sector = (typeof SECTORS)[number];

export const SECTOR_LABEL_FR: Record<Sector, string> = {
  restaurant: "Restaurant et café", health: "Santé", auto: "Automobile", hotel: "Hôtel et hébergement", retail: "Commerce",
  beauty: "Beauté et coiffure", construction: "BTP et artisans", education: "École et formation", real_estate: "Immobilier",
  professional_services: "Services professionnels", unknown: "Secteur incertain",
};

/** Seuil de confiance sous lequel le secteur est incertain (revue humaine ou design original). */
export const SECTOR_CONFIDENCE_THRESHOLD = 0.7;

const BY_TYPE: Record<string, Sector> = {
  restaurant: "restaurant", cafe: "restaurant", bakery: "restaurant", meal_takeaway: "restaurant", bar: "restaurant",
  fast_food_restaurant: "restaurant", coffee_shop: "restaurant",
  hospital: "health", doctor: "health", dentist: "health", pharmacy: "health", health: "health", physiotherapist: "health",
  medical_lab: "health", drugstore: "health",
  car_repair: "auto", car_dealer: "auto", car_wash: "auto", auto_parts_store: "auto", gas_station: "auto",
  lodging: "hotel", hotel: "hotel", guest_house: "hotel", resort_hotel: "hotel",
  store: "retail", clothing_store: "retail", shoe_store: "retail", supermarket: "retail", convenience_store: "retail",
  electronics_store: "retail", furniture_store: "retail",
  beauty_salon: "beauty", hair_care: "beauty", hair_salon: "beauty", spa: "beauty", barber_shop: "beauty",
  general_contractor: "construction", plumber: "construction", electrician: "construction", roofing_contractor: "construction",
  school: "education", primary_school: "education", secondary_school: "education", university: "education",
  real_estate_agency: "real_estate",
  lawyer: "professional_services", accounting: "professional_services", insurance_agency: "professional_services",
  travel_agency: "professional_services",
};

const BY_KEYWORD: [RegExp, Sector][] = [
  [/\b(restaurant|resto|maquis|cafe|cafeteria|boulangerie|patisserie|grill|snack)\b/, "restaurant"],
  [/\b(clinique|pharmacie|cabinet medical|dispensaire|centre de sante|laboratoire|hopital|dentaire)\b/, "health"],
  [/\b(garage|mecanique|auto|pneus|carrosserie|lavage)\b/, "auto"],
  [/\b(hotel|residence|auberge|motel)\b/, "hotel"],
  [/\b(boutique|quincaillerie|magasin|superette|mode)\b/, "retail"],
  [/\b(salon|coiffure|beaute|esthetique|barbier|spa)\b/, "beauty"],
  [/\b(btp|construction|batiment|plomberie|electricite|menuiserie)\b/, "construction"],
  [/\b(ecole|college|lycee|universite|institut|formation)\b/, "education"],
  [/\b(immobilier|agence immobiliere|promoteur)\b/, "real_estate"],
  [/\b(avocat|cabinet comptable|comptabilite|assurance|notaire|consulting)\b/, "professional_services"],
];

export interface SectorGuess {
  sector: Sector;
  confidence: number;
}

/** Type reconnu : confiance forte ; mot-clé du nom seulement : confiance moyenne ; sinon inconnu. */
export function classifySector(types: readonly string[], normalizedName: string): SectorGuess {
  const typed = types.map((t) => BY_TYPE[t]).filter((s): s is Sector => s !== undefined);
  const byName = BY_KEYWORD.find(([re]) => re.test(normalizedName))?.[1];
  if (typed.length > 0) {
    const first = typed[0]!;
    // un type précis et un nom qui le confirme : très fiable ; un nom qui le contredit : on baisse.
    if (byName === undefined || byName === first) return { sector: first, confidence: byName === first ? 0.95 : 0.85 };
    return { sector: first, confidence: 0.6 };
  }
  if (byName !== undefined) return { sector: byName, confidence: 0.6 };
  return { sector: "unknown", confidence: 0 };
}
