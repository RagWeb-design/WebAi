import { createHash } from "node:crypto";
import { QuotaExhaustedError, type QueryCache, type QuotaGuard } from "@/integrations/quota";
import type { PlaceCandidate, PlacesProvider, SearchQuery } from "./types";

/**
 * Habille n'importe quelle source externe gratuite : CACHE de requête (une même recherche refaite dans le délai n'appelle pas le service ;
 * ses résultats sont déjà enregistrés en base) et PLAFOND de requêtes (arrêt propre quand il est atteint). Changer de source ne change rien ici.
 */
export const OVERPASS_REQUESTS = "overpass.requests";
export type SearchMeta = { cached: true; previousCount: number } | { cached: false };

export const queryKey = (provider: string, q: SearchQuery, prefix = ""): string =>
  createHash("sha256").update(JSON.stringify([...(prefix ? [prefix] : []), provider, q.sector.trim().toLowerCase(), q.city.trim().toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, ""), q.countryCode.toUpperCase(), q.limit])).digest("hex").slice(0, 32);

export class GuardedProvider implements PlacesProvider {
  readonly name: PlacesProvider["name"];
  /** Dernière exécution : lue par `runDiscovery` pour journaliser l'usage du cache. */
  lastMeta: SearchMeta = { cached: false };
  constructor(private readonly inner: PlacesProvider, private readonly deps: { guard: QuotaGuard; cache: QueryCache; service: string; ttlMs: number; emptyTtlMs?: number; /** Espace de noms du cache (l'auto-test ne partage jamais les clés des recherches réelles). */ keyPrefix?: string }) { this.name = inner.name; }

  async search(q: SearchQuery): Promise<PlaceCandidate[]> {
    const key = queryKey(this.inner.name, q, this.deps.keyPrefix);
    const prev = await this.deps.cache.recent(key, this.deps.ttlMs);
    // une recherche à 0 résultat n'est « fraîche » que peu de temps (requête mal formée ou données récemment ajoutées)
    if (prev !== null && (prev > 0 || (await this.deps.cache.recent(key, this.deps.emptyTtlMs ?? 86_400_000)) !== null)) {
      this.lastMeta = { cached: true, previousCount: prev };
      return [];
    }
    this.lastMeta = { cached: false };
    await this.deps.guard.reserve(this.deps.service, 1); // lève QuotaExhaustedError : aucune requête envoyée
    const out = await this.inner.search(q);
    await this.deps.cache.mark(key, this.inner.name, out.length);
    return out;
  }
}
export { QuotaExhaustedError };
