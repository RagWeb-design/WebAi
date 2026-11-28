/** Une entreprise telle que renvoyée par une source, avant normalisation. */
export interface PlaceCandidate {
  source: "fixture" | "google_places" | "openstreetmap" | "manual";
  sourceId: string;
  name: string;
  /** Catégories brutes de la source (types Google, par exemple). */
  types: string[];
  address?: string | undefined;
  city?: string | undefined;
  countryCode: string;
  lat?: number | undefined;
  lng?: number | undefined;
  phone?: string | undefined;
  websiteUrl?: string | undefined;
}

export interface SearchQuery {
  /** Secteur recherché (`any` = tous). */
  sector: string;
  city: string;
  countryCode: string;
  limit: number;
}

/** Une source de données d'entreprises. Les erreurs suivent `src/core/errors.ts`. */
export interface PlacesProvider {
  readonly name: PlaceCandidate["source"];
  search(query: SearchQuery): Promise<PlaceCandidate[]>;
}

export interface RunCounters {
  found: number;
  created: number;
  duplicates: number;
  suppressed: number;
  invalid: number;
  errors: number;
}
