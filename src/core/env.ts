import { z } from "zod";

/**
 * Garde-fous d'environnement : séparation stricte prospection / production.
 *
 * Le runner de prospection (zones P1 et P2) refuse de démarrer s'il détecte une clé capable
 * de créer de l'infrastructure payante. C'est une défense en profondeur : en pratique ces
 * variables ne doivent même pas exister dans son environnement d'exécution.
 */

/** Noms exacts ou motifs de variables interdits côté prospection. */
export const INFRA_SECRET_PATTERNS: readonly RegExp[] = [
  /^VERCEL_(API_)?TOKEN$/,
  /^VERCEL_ORG_ID$/,
  /^SUPABASE_ACCESS_TOKEN$/,
  /^SUPABASE_MANAGEMENT_(API_)?TOKEN$/,
  /^REGISTRAR_.+/,
  /^CLIENT_[A-Z0-9_]*(TOKEN|KEY|SECRET)$/,
  /^STRIPE_.+/,
  // Identifiants de base qui contourneraient la séparation des rôles : la prospection n'utilise que DATABASE_URL
  // (rôle app_prospecting). La clé service_role ignore la RLS et tous les privilèges.
  /^DATABASE_URL_(ADMIN|PRODUCTION)$/,
  /^SUPABASE_SERVICE_ROLE_KEY$/,
];

export class ForbiddenEnvironmentError extends Error {
  constructor(public readonly names: string[]) {
    super(
      `Le runner de prospection ne doit pas posséder de clé d'infrastructure. Variables interdites détectées : ${names.join(", ")}`,
    );
    this.name = "ForbiddenEnvironmentError";
  }
}

/** Lève une erreur si une clé d'infrastructure est présente (valeur non vide). */
export function assertNoInfraSecrets(env: Record<string, string | undefined>): void {
  const found = Object.entries(env)
    .filter(([name, value]) => value !== undefined && value !== "")
    .map(([name]) => name)
    .filter((name) => INFRA_SECRET_PATTERNS.some((re) => re.test(name)));
  if (found.length > 0) throw new ForbiddenEnvironmentError(found.sort());
}

const emptyToUndefined = (v: unknown) => (v === "" ? undefined : v);

const emptyToFalse = (v: unknown) => (v === "true" || v === true ? true : v === undefined || v === "" || v === "false" || v === false ? false : v);

const prospectingSchema = z.object({
  // Website Auditor. PageSpeed Insights : désactivé tant que `true` et une clé ne sont pas fournis explicitement.
  AUDITOR_PSI_ENABLED: z.preprocess(emptyToFalse, z.boolean()),
  PAGESPEED_API_KEY: z.preprocess(emptyToUndefined, z.string().min(10).optional()),
  AUDITOR_BROWSER_ENABLED: z.preprocess((v) => (v === "false" || v === false ? false : true), z.boolean()),
  AUDITOR_MAX_PAGES: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(8).default(4)),
  AUDITOR_FRESHNESS_HOURS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(0).max(24 * 30).default(24)),
  // Business Research. Seuls les fournisseurs gratuits locaux sont actifs par défaut ; google_places est refusé (décision D-013).
  RESEARCH_PROVIDERS: z.preprocess(emptyToUndefined, z.string().max(200).default("internal,website")),
  RESEARCH_MAX_PAGES: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(8).default(5)),
  RESEARCH_FRESHNESS_HOURS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(0).max(24 * 30).default(24)),
  RESEARCH_TIMEOUT_SECONDS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(10).max(300).default(90)),
  // Website Builder : démonstrations LOCALES (aucun hébergement, aucune clé).
  BUILDER_DEMO_TTL_DAYS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(90).default(30)),
  BUILDER_BROWSER_ENABLED: z.preprocess((v) => (v === "false" || v === false ? false : true), z.boolean()),
  BUILDER_BROWSER_TIMEOUT_SECONDS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(20).max(600).default(120)),
  // Demo Publisher : export ZIP LOCAL. L'hébergement distant est DÉSACTIVÉ par défaut et aucun fournisseur n'existe : activer l'interrupteur ne suffit pas.
  PUBLISHER_EXPORT_TTL_DAYS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(30).default(14)),
  PUBLISHER_SHARE_DAYS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(30).default(14)),
  PUBLISHER_HOSTING_ENABLED: z.preprocess(emptyToFalse, z.boolean()),
  PUBLISHER_HOSTING_PROVIDER: z.preprocess(emptyToUndefined, z.string().regex(/^[a-z0-9-]{1,40}$/).optional()),
  // Outreach : identité de l'expéditeur des brouillons (jamais inventée : absente = emplacement à compléter par un humain). Aucun envoi, aucun compte externe.
  OUTREACH_AGENCY_NAME: z.preprocess(emptyToUndefined, z.string().max(80).optional()),
  OUTREACH_SENDER_NAME: z.preprocess(emptyToUndefined, z.string().max(80).optional()),
  DATABASE_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  GOOGLE_PLACES_API_KEY: z.preprocess(emptyToUndefined, z.string().min(10).optional()),
  PROSPECTOR_PROVIDER: z.preprocess(emptyToUndefined, z.enum(["fixture", "google_places", "openstreetmap"]).default("fixture")),
  // OpenStreetMap (Overpass), GRATUIT : plafonds et cache. Instance(s) publique(s) à politique d'usage équitable ; liste d'instances séparées par des virgules (https).
  OVERPASS_ENDPOINTS: z.preprocess(emptyToUndefined, z.string().max(400).optional()),
  OVERPASS_DAILY_REQUEST_CAP: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(100).default(20)),
  OVERPASS_CACHE_DAYS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(60).default(7)),
  OSM_CONTACT_URL: z.preprocess(emptyToUndefined, z.string().url().max(200).optional()),
  PROSPECTOR_MAX_RESULTS_PER_RUN: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(200).default(40)),
});

export type ProspectingEnv = z.infer<typeof prospectingSchema>;

/** Valide l'environnement de prospection et refuse toute clé d'infrastructure. */
export function loadProspectingEnv(env: Record<string, string | undefined> = process.env): ProspectingEnv {
  assertNoInfraSecrets(env);
  return prospectingSchema.parse(env);
}
