import { PermanentError, TransientError } from "@/core/errors";
import { httpError, realFetch, request, retryAfterMs, type FetchLike } from "@/integrations/http";
import type { PlaceCandidate, PlacesProvider, SearchQuery } from "./types";

/**
 * Source GRATUITE : OpenStreetMap via l'API Overpass. Aucune clé, aucun compte.
 *
 * Respect des instances publiques (politique d'usage équitable) :
 *  - une seule requête par recherche, jamais en parallèle ; aucune nouvelle tentative automatique ;
 *  - User-Agent qui identifie l'application (jamais celui par défaut) ;
 *  - 429 / 504 : arrêt propre (le serveur dit d'attendre : on n'insiste pas) ; instance suivante seulement si elle est configurée ;
 *  - plafond quotidien et cache de requête appliqués par `GuardedProvider` (voir guarded-provider.ts).
 * Limites : l'instance publique principale demande de réserver l'usage commercial/intensif à une instance auto-hébergée ou payante ;
 * la couverture des téléphones et sites web est inégale. Le fournisseur est interchangeable (`PlacesProvider`).
 * La requête n'a pas pu être validée contre un serveur réel depuis l'environnement de développement (réseau restreint) : la première exécution réelle est à vérifier.
 * Données © les contributeurs d'OpenStreetMap, licence ODbL : attribution affichée dans l'interface.
 */
export const DEFAULT_OVERPASS_ENDPOINT = "https://overpass-api.de/api/interpreter";
const TIMEOUT_S = 25;

/** Filtres OSM par secteur Prospector. */
const FILTERS: Record<string, string[]> = {
  restaurant: ['["amenity"~"^(restaurant|cafe|bar|fast_food|pub)$"]', '["shop"~"^(bakery|pastry)$"]'],
  hotel: ['["tourism"~"^(hotel|guest_house|hostel|motel|apartment)$"]'],
  health: ['["amenity"~"^(pharmacy|clinic|doctors|dentist|hospital)$"]', '["healthcare"]'],
  auto: ['["shop"~"^(car|car_repair|car_parts|tyres)$"]', '["amenity"="car_wash"]'],
  retail: ['["shop"]'],
  beauty: ['["shop"~"^(hairdresser|beauty|barber)$"]', '["leisure"="spa"]'],
  construction: ['["craft"~"^(carpenter|builder|electrician|plumber|painter|roofer|stonemason|hvac)$"]', '["office"="construction_company"]'],
  education: ['["amenity"~"^(school|kindergarten|college|university|language_school|driving_school)$"]'],
  real_estate: ['["office"="estate_agent"]'],
  professional_services: ['["office"~"^(lawyer|accountant|consulting|notary|financial|insurance|company)$"]'],
};
const ANY = ['["shop"]', '["office"]', '["craft"]', '["tourism"~"^(hotel|guest_house)$"]', '["amenity"~"^(restaurant|pharmacy|clinic|school|bank)$"]'];
/** Type « Google » équivalent, pour que le classement de secteur de Prospector reconnaisse le résultat. */
const SECTOR_TYPE: Record<string, string> = { restaurant: "restaurant", hotel: "lodging", health: "health", auto: "car_repair", retail: "store", beauty: "beauty_salon", construction: "general_contractor", education: "school", real_estate: "real_estate_agency", professional_services: "lawyer" };

/** Échappe pour une expression régulière, puis pour une chaîne Overpass QL (barre oblique inverse et guillemet doublés/échappés). */
const escRegex = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&").replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/** Requête Overpass QL : zone de la ville (limite administrative ou lieu) ∩ zone du pays, éléments nommés du secteur. */
export function buildOverpassQuery(q: SearchQuery): string {
  const city = escRegex(q.city.trim());
  const filters = q.sector === "any" ? ANY : (FILTERS[q.sector] ?? ANY);
  const body = filters.map((f) => `  nwr(area.a)(area.c)${f}["name"];`).join("\n");
  return [
    `[out:json][timeout:${TIMEOUT_S}];`,
    `area["boundary"="administrative"]["admin_level"="2"]["ISO3166-1"="${q.countryCode.toUpperCase()}"]->.c;`,
    `(area["boundary"="administrative"]["name"~"^${city}$",i]; area["place"~"^(city|town|village|suburb)$"]["name"~"^${city}$",i];)->.a;`,
    "(", body, ");",
    `out tags center ${Math.min(200, Math.max(10, q.limit * 2))};`,
  ].join("\n");
}

interface OsmElement { type?: string; id?: number; lat?: number; lon?: number; center?: { lat?: number; lon?: number }; tags?: Record<string, string> }
const first = (v: string | undefined): string | undefined => { const x = v?.split(";")[0]?.trim(); return x ? x : undefined; };

/** Transforme la réponse Overpass en candidats. Les éléments sans nom sont ignorés ; ceux qui ont un contact passent en premier. */
export function parseOverpass(json: unknown, q: SearchQuery): PlaceCandidate[] {
  const body = json as { elements?: OsmElement[]; remark?: string } | null;
  // Overpass répond HTTP 200 avec une « remark » quand la requête dépasse le temps ou la mémoire : ce n'est PAS un résultat vide (et ne doit pas être mis en cache).
  if (typeof body?.remark === "string" && /runtime error|timed out|out of memory|too busy/i.test(body.remark)) throw new TransientError(`Overpass : requête interrompue (${body.remark.replace(/\s+/g, " ").slice(0, 120)}).`);
  const els = body?.elements;
  if (!Array.isArray(els)) throw new TransientError("Overpass : réponse inattendue.");
  const out: PlaceCandidate[] = [];
  for (const e of els) {
    const t = e.tags ?? {};
    const name = t["name"]?.trim();
    if (!name || !e.type || e.id === undefined) continue;
    const lat = e.lat ?? e.center?.lat;
    const lon = e.lon ?? e.center?.lon;
    const kinds = ["amenity", "shop", "office", "craft", "tourism", "healthcare", "leisure"].map((k) => t[k]).filter((v): v is string => !!v && v !== "yes");
    const street = [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ");
    const address = [street, t["addr:city"]].filter(Boolean).join(", ");
    out.push({
      source: "openstreetmap", sourceId: `${e.type}/${e.id}`, name,
      types: [...(SECTOR_TYPE[q.sector] ? [SECTOR_TYPE[q.sector]!] : []), ...kinds],
      ...(address ? { address } : {}), city: t["addr:city"] ?? q.city, countryCode: q.countryCode.toUpperCase(),
      ...(lat !== undefined && lon !== undefined ? { lat, lng: lon } : {}),
      ...(first(t["phone"] ?? t["contact:phone"] ?? t["mobile"] ?? t["contact:mobile"]) ? { phone: first(t["phone"] ?? t["contact:phone"] ?? t["mobile"] ?? t["contact:mobile"])! } : {}),
      ...(first(t["website"] ?? t["contact:website"] ?? t["url"]) ? { websiteUrl: first(t["website"] ?? t["contact:website"] ?? t["url"])! } : {}),
    });
  }
  const score = (c: PlaceCandidate) => (c.phone ? 2 : 0) + (c.websiteUrl ? 1 : 0);
  return out.sort((a, b) => score(b) - score(a)).slice(0, q.limit);
}

export interface OverpassOptions { endpoints?: readonly string[]; contactUrl?: string | undefined; timeoutMs?: number; fetchImpl?: FetchLike }

export class OverpassProvider implements PlacesProvider {
  readonly name = "openstreetmap" as const;
  private readonly endpoints: string[];
  private readonly fetchImpl: FetchLike;
  private readonly ua: string;
  private readonly timeoutMs: number;
  constructor(opts: OverpassOptions = {}) {
    this.endpoints = (opts.endpoints?.length ? [...opts.endpoints] : [DEFAULT_OVERPASS_ENDPOINT]);
    for (const e of this.endpoints) if (!/^https:\/\//.test(e)) throw new PermanentError("Les instances Overpass doivent être en https.");
    this.fetchImpl = opts.fetchImpl ?? realFetch;
    this.ua = `WebAI-Prospector/1.0${opts.contactUrl ? ` (+${opts.contactUrl})` : ""}`;
    this.timeoutMs = opts.timeoutMs ?? (TIMEOUT_S + 10) * 1000;
  }

  async search(query: SearchQuery): Promise<PlaceCandidate[]> {
    const body = `data=${encodeURIComponent(buildOverpassQuery(query))}`;
    let lastError: unknown;
    for (const endpoint of this.endpoints) { // séquentiel : jamais deux requêtes à la fois
      try {
        const res = await request(this.fetchImpl, endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": this.ua, accept: "application/json" }, body }, this.timeoutMs);
        if (res.status === 429 || res.status === 504) {
          lastError = new TransientError(`Overpass (${new URL(endpoint).host}) demande de patienter (HTTP ${res.status}) : aucune nouvelle tentative immédiate.`, retryAfterMs(res) ?? 60_000);
          continue; // instance suivante seulement si l'agence en a configuré une autre
        }
        if (res.status === 400) {
          // erreur de syntaxe de la requête : le message d'Overpass (ligne, nature) aide à corriger ; il ne contient aucune donnée personnelle
          const detail = (await res.text().catch(() => "")).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
          throw new PermanentError(`Overpass : requête refusée (HTTP 400)${detail ? ` : ${detail}` : ""}.`);
        }
        if (!res.ok) throw httpError("Overpass", res);
        return parseOverpass(await res.json(), query);
      } catch (e) {
        if (e instanceof PermanentError) throw e;
        lastError = e;
      }
    }
    throw lastError instanceof Error ? lastError : new TransientError("Overpass indisponible.");
  }
}
