import { classifySector } from "./classify";
import { normalizeName } from "./normalize";
import type { PlaceCandidate, PlacesProvider, SearchQuery } from "./types";

/**
 * Données de test 100 % FICTIVES. Aucune entreprise réelle : noms « Exemple », domaines en `.example`
 * (réservé par la RFC 2606, ne résout jamais), numéros inventés. Elles couvrent volontairement les cas
 * difficiles : doublon, chaîne, page Facebook seule, site en http, donnée invalide.
 */
export const FIXTURE_CANDIDATES: readonly PlaceCandidate[] = [
  { source: "fixture", sourceId: "fx-001", name: "Restaurant Exemple Le Palmier", types: ["restaurant"], city: "Conakry", countryCode: "GN",
    address: "Rue exemple 1, Conakry (fictif)", lat: 9.5370, lng: -13.6773, phone: "600 00 01 01" },
  // doublon du précédent : autre identifiant, nom abrégé, même téléphone
  { source: "fixture", sourceId: "fx-002", name: "Resto Exemple Le Palmier", types: ["meal_takeaway"], city: "Conakry", countryCode: "GN",
    lat: 9.53701, lng: -13.67731, phone: "+224 600 00 01 01" },
  { source: "fixture", sourceId: "fx-003", name: "Garage Exemple Auto Plus", types: ["car_repair"], city: "Conakry", countryCode: "GN",
    address: "Route exemple 12, Conakry (fictif)", lat: 9.5500, lng: -13.6700, phone: "600 00 01 03", websiteUrl: "https://garage-exemple.example" },
  { source: "fixture", sourceId: "fx-004", name: "Pharmacie Exemple Centrale", types: ["pharmacy"], city: "Conakry", countryCode: "GN",
    lat: 9.5410, lng: -13.6800, phone: "600 00 01 04", websiteUrl: "https://www.facebook.com/pharmacie.exemple" },
  { source: "fixture", sourceId: "fx-005", name: "Clinique Exemple Santé", types: ["doctor", "health"], city: "Conakry", countryCode: "GN",
    lat: 9.5450, lng: -13.6650, phone: "600 00 01 05", websiteUrl: "http://clinique-exemple.example" },
  { source: "fixture", sourceId: "fx-006", name: "Boutique Exemple Mode", types: ["clothing_store"], city: "Conakry", countryCode: "GN",
    lat: 9.5300, lng: -13.6900 },
  { source: "fixture", sourceId: "fx-007", name: "Salon Exemple Beauté", types: ["beauty_salon"], city: "Conakry", countryCode: "GN",
    lat: 9.5600, lng: -13.6600, phone: "600 00 01 07" },
  { source: "fixture", sourceId: "fx-008", name: "Hôtel Exemple Kaloum", types: ["lodging"], city: "Conakry", countryCode: "GN",
    lat: 9.5100, lng: -13.7100, phone: "600 00 01 08", websiteUrl: "https://hotel-exemple.example/accueil" },
  { source: "fixture", sourceId: "fx-009", name: "Ets Exemple BTP SARL", types: ["general_contractor"], city: "Conakry", countryCode: "GN",
    lat: 9.5800, lng: -13.6500, phone: "600 00 01 09" },
  { source: "fixture", sourceId: "fx-010", name: "École Exemple Horizon", types: ["school"], city: "Conakry", countryCode: "GN",
    lat: 9.5200, lng: -13.6950, phone: "600 00 01 10" },
  // chaîne : même nom dans deux villes, même téléphone — pas un doublon
  { source: "fixture", sourceId: "fx-011", name: "Café Exemple Express", types: ["cafe"], city: "Conakry", countryCode: "GN",
    lat: 9.5390, lng: -13.6780, phone: "600 00 01 11" },
  { source: "fixture", sourceId: "fx-012", name: "Café Exemple Express", types: ["cafe"], city: "Kindia", countryCode: "GN",
    lat: 10.0600, lng: -12.8600, phone: "600 00 01 11" },
  // téléphone inexploitable : conservé sans téléphone
  { source: "fixture", sourceId: "fx-013", name: "Atelier Exemple Couture", types: ["clothing_store"], city: "Conakry", countryCode: "GN",
    lat: 9.5250, lng: -13.7000, phone: "123" },
  // inexploitable : nom vide
  { source: "fixture", sourceId: "fx-014", name: "   ", types: ["store"], city: "Conakry", countryCode: "GN" },
  // prospect qui s'est opposé (sert aux tests d'exclusion)
  { source: "fixture", sourceId: "fx-015", name: "Librairie Exemple Opposée", types: ["store"], city: "Conakry", countryCode: "GN",
    lat: 9.5330, lng: -13.6820, phone: "600 00 09 99" },
];

const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

export class FixtureProvider implements PlacesProvider {
  readonly name = "fixture" as const;

  async search(query: SearchQuery): Promise<PlaceCandidate[]> {
    const wanted = query.sector === "any" ? null : query.sector;
    return FIXTURE_CANDIDATES.filter((c) => fold(c.city ?? "") === fold(query.city) && c.countryCode === query.countryCode)
      .filter((c) => wanted === null || classifySector(c.types, normalizeName(c.name)).sector === wanted)
      .slice(0, query.limit)
      .map((c) => ({ ...c }));
  }
}
