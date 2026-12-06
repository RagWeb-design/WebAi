import type { ProspectingEnv } from "@/core/env";
import { PermanentError, TransientError } from "@/core/errors";
import type { SqlClient } from "@/db/sql";
import { EventsQueryCache, EventsQuotaLedger, QuotaGuard } from "@/integrations/quota";
import { FixtureProvider } from "./fixture-provider";
import { GooglePlacesProvider } from "./google-places-provider";
import { GuardedProvider, OVERPASS_REQUESTS } from "./guarded-provider";
import { OverpassProvider } from "./overpass-provider";
import type { PlaceCandidate, PlacesProvider, SearchQuery } from "./types";

/**
 * REGISTRE DES SOURCES D'ENTREPRISES : le seul endroit à modifier pour ajouter, remplacer ou retirer une source (OpenStreetMap, une autre instance Overpass, Foursquare,
 * un registre national…). L'assistant, Prospector, la page Configuration et le garde de coût lisent ce registre : ils n'ont aucune connaissance d'une source en particulier.
 *
 * Pour AJOUTER une source :
 *  1. écrire une classe qui implémente `PlacesProvider` (voir overpass-provider.ts) : `search(query)` renvoie des `PlaceCandidate` normalisés ;
 *  2. ajouter son identifiant à l'énumération `PROSPECTOR_PROVIDER` de src/core/env.ts (un test vérifie que les deux listes sont identiques) ;
 *  3. déclarer ici son entrée (`label`, `kind`, `attribution`, `create`) ; les plafonds et le cache s'obtiennent en l'enveloppant dans `GuardedProvider`.
 * Une source de TEST (kind « test ») ne peut jamais être mélangée à une source réelle (voir `FallbackProvider`) : des données fictives ne sont jamais présentées comme réelles.
 */
export const PROVIDER_IDS = ["fixture", "google_places", "openstreetmap"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];
export type ProviderKind = "test" | "free" | "paid";

export interface ProviderEnv extends Pick<ProspectingEnv, "PROSPECTOR_PROVIDER" | "GOOGLE_PLACES_API_KEY">, Partial<Pick<ProspectingEnv, "OVERPASS_ENDPOINTS" | "OVERPASS_DAILY_REQUEST_CAP" | "OVERPASS_CACHE_DAYS" | "OSM_CONTACT_URL">> {}

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  kind: ProviderKind;
  /** Les entreprises renvoyées existent-elles réellement ? (faux pour la source de test) */
  realData: boolean;
  /** Mention de licence ou d'attribution à afficher avec les résultats. */
  attribution?: string;
  /** Avis à afficher après une recherche (français). */
  notice: string;
  /** Variables d'environnement à définir pour l'utiliser. */
  env: string[];
  /** Fabrique de la source ; `deps.db` sert au plafond et au cache des sources externes. */
  create(env: ProviderEnv, deps?: { db: SqlClient }): PlacesProvider;
}

export const REGISTRY: Record<ProviderId, ProviderInfo> = {
  "fixture": {
    id: "fixture", label: "données de test fictives", kind: "test", realData: false, env: ["PROSPECTOR_PROVIDER"],
    notice: "Source : DONNÉES DE TEST FICTIVES. Aucune source réelle n'est activée : ces entreprises ne sont pas réelles et le nombre demandé n'est pas garanti. Pour de vraies entreprises, importez un fichier CSV dans Prospector.",
    create: () => new FixtureProvider(),
  },
  google_places: {
    id: "google_places", label: "Google Places (payant)", kind: "paid", realData: true, env: ["PROSPECTOR_PROVIDER", "GOOGLE_PLACES_API_KEY"],
    notice: "Source : Google Places (PAYANT : chaque recherche est facturée). Les conditions de stockage de Google sont à valider avant tout usage durable.",
    create: (env) => {
      if (!env.GOOGLE_PLACES_API_KEY) throw new PermanentError("PROSPECTOR_PROVIDER=google_places exige GOOGLE_PLACES_API_KEY.");
      return new GooglePlacesProvider(env.GOOGLE_PLACES_API_KEY);
    },
  },
  openstreetmap: {
    id: "openstreetmap", label: "OpenStreetMap (gratuit)", kind: "free", realData: true, attribution: "© les contributeurs d'OpenStreetMap, licence ODbL", env: ["PROSPECTOR_PROVIDER", "OVERPASS_ENDPOINTS", "OVERPASS_DAILY_REQUEST_CAP", "OVERPASS_CACHE_DAYS"],
    notice: "Source : OpenStreetMap (gratuit). © les contributeurs d'OpenStreetMap, licence ODbL. Les téléphones et sites web sont souvent absents ; le nombre demandé n'est pas garanti.",
    create: (env, deps) => {
      if (!deps?.db) throw new PermanentError("PROSPECTOR_PROVIDER=openstreetmap exige l'accès base (plafond et cache).");
      const endpoints = (env.OVERPASS_ENDPOINTS ?? "").split(",").map((e) => e.trim()).filter(Boolean);
      const cap = env.OVERPASS_DAILY_REQUEST_CAP ?? 20;
      const guard = new QuotaGuard(new EventsQuotaLedger(deps.db), [{ service: OVERPASS_REQUESTS, period: "day", limit: cap, label: "requêtes OpenStreetMap (Overpass)", provider: "overpass", unitCostMicros: 0 }]);
      return new GuardedProvider(new OverpassProvider({ endpoints, contactUrl: env.OSM_CONTACT_URL }), { guard, cache: new EventsQueryCache(deps.db), service: OVERPASS_REQUESTS, ttlMs: (env.OVERPASS_CACHE_DAYS ?? 7) * 86_400_000 });
    },
  },
};

/** Libellé lisible de l'origine d'un prospect (colonne `businesses.source`). */
export const SOURCE_LABEL: Record<string, string> = { fixture: "Données de test (fictives)", manual: "Import / saisie (réel)", openstreetmap: "OpenStreetMap", google_places: "Google Places" };
export const sourceLabel = (source: string): string => SOURCE_LABEL[source] ?? source;

export const providerInfo = (id: string): ProviderInfo => REGISTRY[(PROVIDER_IDS as readonly string[]).includes(id) ? (id as ProviderId) : "fixture"];

/**
 * Chaîne de sources RÉELLES : essaie la suivante seulement après une erreur passagère (indisponibilité, limite de débit) de la précédente. Un quota atteint
 * (erreur permanente) ne bascule JAMAIS sur une autre source : ce serait contourner un plafond. Refuse toute source de test dans la chaîne.
 */
export class FallbackProvider implements PlacesProvider {
  readonly name: PlaceCandidate["source"];
  /** Source qui a répondu lors de la dernière recherche (pour l'attribution et le journal). */
  lastUsed: PlaceCandidate["source"] | null = null;
  constructor(private readonly chain: readonly PlacesProvider[]) {
    if (chain.length === 0) throw new PermanentError("Chaîne de sources vide.");
    if (chain.some((p) => p.name === "fixture")) throw new PermanentError("Une source de test ne peut pas faire partie d'une chaîne de sources réelles.");
    this.name = chain[0]!.name;
  }
  async search(q: SearchQuery): Promise<PlaceCandidate[]> {
    let last: unknown;
    for (const p of this.chain) {
      try {
        const out = await p.search(q);
        this.lastUsed = p.name;
        return out;
      } catch (e) {
        if (!(e instanceof TransientError)) throw e; // quota, erreur permanente : on s'arrête, on ne contourne rien
        last = e;
      }
    }
    throw last instanceof Error ? last : new TransientError("Aucune source disponible.");
  }
}
