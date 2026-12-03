/**
 * Architecture d'hébergement mutualisé des démonstrations — PRÉPARÉE, DÉSACTIVÉE.
 *
 * Aucun fournisseur n'est choisi, aucun domaine acheté, aucun projet créé, aucun service payant activé. Le registre est VOLONTAIREMENT vide :
 * brancher un fournisseur demande une décision humaine (conditions commerciales vérifiées, autorisation explicite) puis une revue de code.
 * Même alors, une publication hébergée exige : l'interrupteur PUBLISHER_HOSTING_ENABLED, un fournisseur nommé dans le registre, une autorisation de
 * partage de périmètre « hosted_preview » (distincte de l'export ZIP), une version validée par un humain, et une expiration.
 */

export interface HostedSite {
  /** URL HTTPS de la page hébergée. */
  url: string;
  /** Référence interne du fournisseur, pour pouvoir retirer la page. */
  ref: string;
}

export interface HostingPackage {
  zip: Buffer;
  sha256: string;
  expiresAt: string;
}

/** Contrat d'un hébergement mutualisé : publier, retirer. Rien d'autre (jamais de domaine, de projet individuel ni de paiement). */
export interface HostingProvider {
  readonly id: string;
  publish(pkg: HostingPackage): Promise<HostedSite>;
  unpublish(ref: string): Promise<void>;
}

/** Fournisseurs connus. Vide : aucun hébergement n'est autorisé à ce stade. */
export const HOSTING_PROVIDERS: Readonly<Record<string, HostingProvider>> = Object.freeze({});

export interface HostingSettings {
  enabled: boolean;
  providerId: string | null;
}

export interface HostingResolution {
  enabled: boolean;
  provider: HostingProvider | null;
  reason: string;
}

export function resolveHosting(settings: HostingSettings, registry: Readonly<Record<string, HostingProvider>> = HOSTING_PROVIDERS): HostingResolution {
  if (!settings.enabled) return { enabled: false, provider: null, reason: "Hébergement distant désactivé (PUBLISHER_HOSTING_ENABLED non activé)." };
  if (!settings.providerId) return { enabled: false, provider: null, reason: "Aucun fournisseur d'hébergement choisi : le choix est une décision humaine." };
  const provider = registry[settings.providerId];
  if (!provider) return { enabled: false, provider: null, reason: `Fournisseur « ${settings.providerId} » inconnu : aucun fournisseur n'est autorisé à ce stade.` };
  return { enabled: true, provider, reason: "Hébergement distant activé." };
}

/** Une URL d'hébergement doit être en HTTPS, sans identifiants ni fragment. */
export function assertHostedUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error("URL d'hébergement invalide.");
  }
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.hash !== "") throw new Error("URL d'hébergement refusée : HTTPS sans identifiants ni fragment exigé.");
  return u.toString();
}
