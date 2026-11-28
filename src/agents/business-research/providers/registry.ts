import { directoryProvider, FixtureDirectoryClient } from "./directory";
import { internalProvider } from "./internal";
import type { ResearchProvider } from "./types";
import { websiteProvider } from "./website";

/**
 * Registre des fournisseurs. Règles de sûreté :
 *  - `google_places` n'est JAMAIS un fournisseur de recherche (décision D-013) : le demander l'écarte et le consigne ;
 *  - un fournisseur qui exigerait une clé ou une dépense est DÉSACTIVÉ par défaut ; aucun n'existe pour l'instant ;
 *  - seuls `internal` et `website` sont actifs par défaut. L'annuaire FICTIF doit être demandé explicitement (tests, démonstration).
 */

export const DEFAULT_PROVIDERS = ["internal", "website"] as const;
export const KNOWN_PROVIDERS = ["internal", "website", "directory_fixture"] as const;
const RESTRICTED_NAMES = ["google_places", "google", "places"];

export interface ProviderPlan {
  providers: ResearchProvider[];
  /** Fournisseurs demandés mais écartés, avec la raison (affichés dans le dossier). */
  excluded: { id: string; reason: string }[];
  /** Identifiants restreints écartés (stockés dans `restricted_excluded`). */
  restricted: string[];
}

export function planProviders(requested: readonly string[] = DEFAULT_PROVIDERS): ProviderPlan {
  const providers: ResearchProvider[] = [];
  const excluded: ProviderPlan["excluded"] = [];
  const restricted: string[] = [];
  for (const raw of requested) {
    const id = raw.trim().toLowerCase();
    if (id === "") continue;
    if (RESTRICTED_NAMES.includes(id)) {
      excluded.push({ id, reason: "Réutilisation des données Google Places suspendue : décision juridique D-013 ouverte." });
      if (!restricted.includes("google_places")) restricted.push("google_places");
    } else if (id === "internal") providers.push(internalProvider);
    else if (id === "website") providers.push(websiteProvider);
    else if (id === "directory_fixture") providers.push(directoryProvider(new FixtureDirectoryClient()));
    else excluded.push({ id, reason: "Fournisseur inconnu ou non configuré : désactivé (aucun service payant n'est activé sans autorisation)." });
  }
  return { providers, excluded, restricted };
}
