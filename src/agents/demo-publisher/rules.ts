/**
 * Règles de publication : fonctions PURES, sans accès à la base ni au réseau. Toute publication (export ZIP, hébergement futur) doit les
 * satisfaire TOUTES. La validation humaine et l'autorisation de partage sont deux conditions DISTINCTES : l'une ne remplace jamais l'autre.
 * La base SQL (migration 11) impose les mêmes règles : défense en profondeur.
 */

export type Channel = "zip" | "hosted";

export type RefusalCode =
  | "prospect_stopped"
  | "builder_running"
  | "build_not_verified"
  | "blocking_errors"
  | "not_validated"
  | "no_share_authorization"
  | "share_unavailable"
  | "demo_expired"
  | "superseded"
  | "hosting_disabled";

export interface Refusal {
  code: RefusalCode;
  message: string;
}

export interface PublishContext {
  channel: Channel;
  now: Date;
  prospectStatus: string;
  build: {
    verdict: string;
    reviewStatus: string;
    reviewedBy: string | null;
    isLatest: boolean;
    /** Erreurs bloquantes du rapport de validation (version partageable comprise). */
    validationErrors: string[];
    shareVerdict: string | null;
    hasShareFiles: boolean;
  };
  /** Une génération du Website Builder est-elle en file ou en cours pour ce prospect ? */
  builderRunning: boolean;
  config: { status: string; expiresAt: string | null };
  /** Autorisation de partage ACTIVE couvrant le canal (non révoquée, non expirée), ou null. */
  share: { id: string; status: string; expiresAt: string } | null;
  hosting: { enabled: boolean; providerConfigured: boolean };
}

const STOPPED = new Set(["excluded", "refused", "demo_expired"]);

export function evaluateGates(c: PublishContext): { ok: boolean; refusals: Refusal[] } {
  const r: Refusal[] = [];
  const add = (code: RefusalCode, message: string) => r.push({ code, message });
  if (STOPPED.has(c.prospectStatus)) add("prospect_stopped", "Le prospect est arrêté (opposition, refus ou démonstration expirée) : aucune publication.");
  if (c.builderRunning) add("builder_running", "Le Website Builder n'a pas terminé : une génération est en file ou en cours pour ce prospect.");
  if (c.build.verdict !== "passed" && c.build.verdict !== "passed_with_warnings") {
    add("build_not_verified", `La vérification automatique n'a pas réussi (résultat : ${c.build.verdict}) : relancez la génération.`);
  }
  if (c.build.validationErrors.length > 0 || c.build.shareVerdict === "failed") {
    add("blocking_errors", `La démonstration contient des erreurs bloquantes (${c.build.validationErrors.length}) : ${c.build.validationErrors.slice(0, 2).join(" ; ") || "version partageable en échec"}.`);
  }
  if (c.build.reviewStatus !== "validated" || c.build.reviewedBy === null) add("not_validated", "Cette version n'a pas été validée par un humain.");
  if (!c.build.isLatest) add("superseded", "Une version plus récente existe : seule la dernière version peut être publiée.");
  if (!c.build.hasShareFiles) add("share_unavailable", "La version partageable n'est pas disponible.");
  if (c.config.status === "purged" || (c.config.expiresAt !== null && new Date(c.config.expiresAt) <= c.now)) add("demo_expired", "La démonstration a expiré.");
  if (!c.share) add("no_share_authorization", "Aucune autorisation de partage explicite (accordée, non révoquée, non expirée) ne couvre cette publication.");
  else if (c.share.status !== "authorized" || new Date(c.share.expiresAt) <= c.now) add("no_share_authorization", "L'autorisation de partage est révoquée ou expirée.");
  if (c.channel === "hosted" && !(c.hosting.enabled && c.hosting.providerConfigured)) {
    add("hosting_disabled", "L'hébergement distant est désactivé : aucun fournisseur n'est choisi ni autorisé (export ZIP local uniquement).");
  }
  return { ok: r.length === 0, refusals: r };
}

/** Date d'expiration d'une publication : la plus proche entre l'autorisation, la démonstration et la durée maximale d'un export. */
export function publicationExpiry(now: Date, shareExpiresAt: string, configExpiresAt: string | null, ttlDays: number): string {
  const limits = [now.getTime() + ttlDays * 86_400_000, new Date(shareExpiresAt).getTime(), ...(configExpiresAt ? [new Date(configExpiresAt).getTime()] : [])];
  return new Date(Math.min(...limits)).toISOString();
}

export type PublicationState = "active" | "deactivated" | "expired" | "superseded";

/** État effectif d'une publication : la désactivation et l'expiration prévalent ; une version plus récente la rend obsolète. */
export function effectiveState(p: { status: string; expiresAt: string }, opts: { isLatest: boolean; now: Date }): PublicationState {
  if (p.status === "deactivated") return "deactivated";
  if (p.status === "expired" || new Date(p.expiresAt) <= opts.now) return "expired";
  if (!opts.isLatest) return "superseded";
  return "active";
}
