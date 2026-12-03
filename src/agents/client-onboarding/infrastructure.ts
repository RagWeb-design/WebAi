import type { AccessMode, AgencyRole, TechKind } from "./types";

/**
 * Contrats d'infrastructure : comptes DU CLIENT (domaine, Vercel, Supabase seulement si le projet exige une base). L'agence est collaboratrice, avec un accès
 * limité, temporaire et révocable, obtenu par INVITATION officielle. Aucun mot de passe n'est jamais demandé ni stocké.
 *
 * Ce module ne crée aucun compte, n'achète aucun domaine, n'appelle aucune API externe, ne déploie rien. L'interface `InfrastructureGateway` décrit ce qu'une
 * future activation (après validation explicite) devra fournir ; la seule implémentation fournie refuse tout appel.
 */

export class ExternalCallsDisabledError extends Error {
  constructor(operation: string) {
    super(`Appel externe désactivé (« ${operation} ») : cette phase construit les contrats, elle n'active aucun compte ni service.`);
    this.name = "ExternalCallsDisabledError";
  }
}

export interface InfrastructureGateway {
  inviteCollaborator(kind: TechKind, req: { projectRef: string; role: AgencyRole; expiresOn: string }): Promise<never>;
  verifyDomainOwnership(domain: string): Promise<never>;
  checkHttps(url: string): Promise<never>;
  createProject(kind: TechKind): Promise<never>;
  deploy(env: "preview" | "production"): Promise<never>;
}
/** Seule implémentation livrée : refuse tout. Les modules d'onboarding n'en reçoivent pas d'autre. */
export class DisabledInfrastructureGateway implements InfrastructureGateway {
  inviteCollaborator(): Promise<never> { return Promise.reject(new ExternalCallsDisabledError("inviteCollaborator")); }
  verifyDomainOwnership(): Promise<never> { return Promise.reject(new ExternalCallsDisabledError("verifyDomainOwnership")); }
  checkHttps(): Promise<never> { return Promise.reject(new ExternalCallsDisabledError("checkHttps")); }
  createProject(): Promise<never> { return Promise.reject(new ExternalCallsDisabledError("createProject")); }
  deploy(): Promise<never> { return Promise.reject(new ExternalCallsDisabledError("deploy")); }
}

// ------------------------------------------------------------ secrets

const SECRET_KEY = /^(pass(word|wd|phrase)?|secret|token|api[_-]?key|private[_-]?key|service[_-]?role|access[_-]?key|client[_-]?secret|credentials?)$/i;
const SECRET_VALUE = [
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\b(sk|rk)_(live|test)_[A-Za-z0-9]{8,}/i,
  /\b(sb_secret_|ghp_|gho_|github_pat_|xox[bap]-|AKIA[0-9A-Z]{12})/, /postgres(ql)?:\/\/[^"\s/]+:[^"\s@]+@/i,
];
/** Miroir de agency.onb_json_has_secret : une configuration ne contient ni clé « secrète », ni valeur qui ressemble à un secret. */
export function containsSecret(value: unknown): boolean {
  if (typeof value === "string") return SECRET_VALUE.some((r) => r.test(value));
  if (Array.isArray(value)) return value.some(containsSecret);
  if (value && typeof value === "object") return Object.entries(value).some(([k, v]) => SECRET_KEY.test(k) || containsSecret(v));
  return false;
}
export function assertNoSecrets(value: unknown, where: string): void {
  if (containsSecret(value)) throw new Error(`Secret détecté dans ${where} : les secrets restent chez le client (coffre du fournisseur), jamais dans ce dossier.`);
}

// ------------------------------------------------------------ accès de l'agence

export const MAX_ACCESS_DAYS = 90;
export interface AccessRequest { mode: string; role: string; expiresOn: string | null }
/** L'accès de l'agence est une invitation officielle, limité (jamais propriétaire), temporaire (≤ 90 jours) et révocable. */
export function validateAccess(a: AccessRequest, today: string): string[] {
  const problems: string[] = [];
  if (!["official_invitation", "client_operated"].includes(a.mode)) problems.push("Mode d'accès non autorisé : seule l'invitation officielle est admise (jamais un mot de passe).");
  if (a.mode === "client_operated") return problems;
  if (!["viewer", "collaborator"].includes(a.role)) problems.push("Rôle non autorisé : collaborateur ou lecture seule uniquement, jamais propriétaire ni administrateur.");
  if (!a.expiresOn) problems.push("Une date d'expiration est exigée (accès temporaire).");
  else {
    const days = Math.round((Date.parse(a.expiresOn) - Date.parse(today)) / 86_400_000);
    if (!(days >= 1)) problems.push("La date d'expiration doit être dans le futur.");
    if (days > MAX_ACCESS_DAYS) problems.push(`Accès trop long : ${MAX_ACCESS_DAYS} jours au plus.`);
  }
  return problems;
}
export const asAccessMode = (m: string): AccessMode => (m === "official_invitation" || m === "client_operated" ? m : "none");

// ------------------------------------------------------------ plans de configuration (contrats)

export interface EnvVarSpec { name: string; scope: "preview" | "production" | "both"; sensitive: boolean; required: boolean; source: "client_vault" | "public_config"; description: string }
/** Les variables d'environnement sont décrites par leur NOM : jamais par leur valeur. */
export function vercelPlan(p: { reference: string; needsDatabase: boolean; domain?: string | null }): Record<string, unknown> {
  const env: EnvVarSpec[] = [
    { name: "NEXT_PUBLIC_SITE_URL", scope: "both", sensitive: false, required: true, source: "public_config", description: "Adresse publique du site (domaine du client)." },
    ...(p.needsDatabase ? [
      { name: "NEXT_PUBLIC_SUPABASE_URL", scope: "both" as const, sensitive: false, required: true, source: "public_config" as const, description: "Adresse du projet Supabase du client." },
      { name: "NEXT_PUBLIC_SUPABASE_ANON_KEY", scope: "both" as const, sensitive: false, required: true, source: "public_config" as const, description: "Clé publique (soumise aux règles RLS)." },
      { name: "SUPABASE_SERVICE_ROLE_KEY", scope: "production" as const, sensitive: true, required: false, source: "client_vault" as const, description: "Clé serveur : saisie par le client dans son coffre Vercel, jamais communiquée à l'agence." },
    ] : []),
  ];
  return {
    framework: "nextjs", accountOwnership: "client", projectName: p.reference.toLowerCase(),
    environments: [
      { name: "preview", purpose: "Validation du client (prévisualisation)", branch: "branches de travail", visibility: "protégée" },
      { name: "production", purpose: "Site public du client", branch: "main", promotion: "approbation humaine requise" },
    ],
    deployStrategy: { type: "preview_puis_promotion_manuelle", productionApproval: "human", rollback: "redéploiement de la version précédente" },
    envVars: env, domain: p.domain ?? null, httpsRequired: true,
    note: "Contrat uniquement : aucun projet Vercel n'est créé par l'onboarding.",
  };
}
export function supabasePlan(p: { reference: string }): Record<string, unknown> {
  return {
    isolation: "dedicated_client_project", accountOwnership: "client", schema: "propre au projet (aucune table partagée avec un autre client)",
    migrations: { policy: "écrites et testées en local, relues, appliquées par le client ou sous son autorisation expresse", remoteApply: "interdit sans validation humaine explicite" },
    rls: "obligatoire sur toutes les tables", backups: "procédure documentée à la livraison", projectLabel: p.reference.toLowerCase(),
    note: "Contrat uniquement : aucun projet Supabase n'est créé ni modifié par l'onboarding.",
  };
}
export const DNS_PLACEHOLDER = "À copier depuis l'écran « Domains » du projet Vercel du client (valeurs affichées par Vercel).";
export function domainPlan(domain: string | null): Record<string, unknown> {
  const d = domain && isDomain(domain) ? domain.toLowerCase() : null;
  return {
    requestedDomain: d, ownershipMethods: ["Enregistrement DNS TXT de vérification", "Capture du tableau de bord du registrar au nom du client", "Autorisation écrite du propriétaire"],
    dnsInstructions: d ? dnsInstructions(d) : [], https: { managedBy: "Vercel (certificat automatique)", verification: "Contrôle manuel du cadenas et de la redirection HTTP → HTTPS" },
    purchase: "Le domaine est acheté par le client (ou avec son autorisation écrite) : l'agence n'achète rien.",
  };
}
const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
export const isDomain = (d: string): boolean => DOMAIN_RE.test(d.trim());
/** Instructions DNS à communiquer au client. Les cibles exactes sont celles que Vercel affiche pour son projet : elles ne sont jamais devinées ici. */
export function dnsInstructions(domain: string): { type: string; host: string; value: string; note: string }[] {
  return [
    { type: "A", host: "@", value: DNS_PLACEHOLDER, note: `Domaine principal ${domain}` },
    { type: "CNAME", host: "www", value: DNS_PLACEHOLDER, note: `www.${domain}` },
    { type: "TXT", host: "_vercel", value: "Valeur de vérification affichée par Vercel", note: "Prouve que le client contrôle le domaine" },
  ];
}
export function ownershipProblems(o: { status: string | null; evidence: string | null }): string[] {
  const p: string[] = [];
  if (o.status !== "verified" && o.status !== "authorized") p.push("La propriété du domaine n'est ni vérifiée ni explicitement autorisée.");
  if (!o.evidence || o.evidence.trim().length === 0) p.push("Aucune preuve de propriété ou d'autorisation.");
  return p;
}

/** Les projets externes protégés (ex. autre produit de l'organisation) ne sont jamais liés à un client. */
export function assertNotProtected(ref: string, protectedRefs: readonly string[]): void {
  if (protectedRefs.some((r) => r.toLowerCase() === ref.toLowerCase())) throw new Error("Ce projet externe est protégé : il ne peut être lié à un client.");
}
