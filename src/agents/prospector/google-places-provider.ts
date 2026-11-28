import { PermanentError, TransientError } from "@/core/errors";
import type { PlaceCandidate, PlacesProvider, SearchQuery } from "./types";

/**
 * Client de Google Places API (New), Text Search. Réservé aux appels autorisés par l'agence :
 * chaque requête est facturée par Google (les champs téléphone et site web relèvent d'un palier payant
 * plus élevé). Il n'est donc utilisé que si PROSPECTOR_PROVIDER=google_places ET une clé est configurée.
 *
 * ATTENTION, conditions d'utilisation : Google limite le stockage des contenus de Places (hors `place_id`).
 * Avant tout usage réel, faire valider ce que `businesses` et `facts` peuvent conserver, et pendant combien
 * de temps. Voir docs/DECISIONS.md (D-013).
 */

const ENDPOINT = "https://places.googleapis.com/v1/places:searchText";
const PAGE_SIZE_MAX = 20;

/** Masque de champs minimal : Google facture selon les champs demandés, on ne demande que le nécessaire. */
export const FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.location",
  "places.types",
  "places.internationalPhoneNumber",
  "places.nationalPhoneNumber",
  "places.websiteUri",
  "places.businessStatus",
  "nextPageToken",
].join(",");

interface GooglePlace {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  types?: string[];
  internationalPhoneNumber?: string;
  nationalPhoneNumber?: string;
  websiteUri?: string;
  businessStatus?: string;
}

interface SearchResponse {
  places?: GooglePlace[];
  nextPageToken?: string;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export class GooglePlacesProvider implements PlacesProvider {
  readonly name = "google_places" as const;

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
  ) {
    if (apiKey.length < 10) throw new PermanentError("Clé Google Places invalide.");
  }

  async search(query: SearchQuery): Promise<PlaceCandidate[]> {
    const out: PlaceCandidate[] = [];
    let pageToken: string | undefined;
    // au plus ceil(limit / 20) pages : chaque page est une requête facturée
    const maxPages = Math.ceil(query.limit / PAGE_SIZE_MAX);
    for (let page = 0; page < maxPages && out.length < query.limit; page++) {
      const body = {
        textQuery: `${query.sector === "any" ? "entreprise" : query.sector} ${query.city}`,
        languageCode: "fr",
        regionCode: query.countryCode,
        pageSize: Math.min(PAGE_SIZE_MAX, query.limit - out.length),
        ...(pageToken ? { pageToken } : {}),
      };
      const res = await this.post(body);
      for (const p of res.places ?? []) {
        if (p.businessStatus && p.businessStatus !== "OPERATIONAL") continue; // fermé définitivement ou temporairement
        const c = toCandidate(p, query);
        if (c) out.push(c);
      }
      pageToken = res.nextPageToken;
      if (!pageToken) break;
    }
    return out.slice(0, query.limit);
  }

  private async post(body: unknown): Promise<SearchResponse> {
    let res;
    try {
      res = await this.fetchImpl(ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": this.apiKey,
          "X-Goog-FieldMask": FIELD_MASK,
        },
        body: JSON.stringify(body),
      });
    } catch (e) {
      throw new TransientError("Réseau indisponible pour Google Places.", undefined, { cause: e });
    }
    if (res.status === 429 || res.status >= 500) throw new TransientError(`Google Places a répondu ${res.status}.`, 60_000);
    if (!res.ok) {
      // 400/403 : requête ou clé invalide. Le corps n'est jamais journalisé tel quel (il peut citer la clé).
      throw new PermanentError(`Google Places a refusé la requête (${res.status}).`);
    }
    return (await res.json()) as SearchResponse;
  }
}

function toCandidate(p: GooglePlace, query: SearchQuery): PlaceCandidate | null {
  const name = p.displayName?.text?.trim();
  if (!p.id || !name) return null;
  return {
    source: "google_places",
    sourceId: p.id,
    name,
    types: p.types ?? [],
    address: p.formattedAddress,
    city: query.city,
    countryCode: query.countryCode,
    lat: p.location?.latitude,
    lng: p.location?.longitude,
    phone: p.internationalPhoneNumber ?? p.nationalPhoneNumber,
    websiteUrl: p.websiteUri,
  };
}
