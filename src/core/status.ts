/**
 * Statuts commerciaux d'un prospect et règles de transition.
 *
 * Cette table est la référence unique côté code. Phase 2 la reproduit côté base de données
 * (déclencheur + fonctions de garde) : le code seul ne doit jamais être la dernière ligne de défense
 * pour les barrières de paiement.
 */

export type Actor = "agent" | "human";

/** Chaîne principale, dans l'ordre. */
export const PIPELINE = [
  "detected",
  "analyzed",
  "demo_created",
  "proposal_presented",
  "interested",
  "accepted",
  "package_ready",
  "deposit_confirmed",
  "client_accounts_ready",
  "domain_purchased",
  "vercel_ready",
  "supabase_ready",
  "staging_deployed",
  "staging_validated",
  "balance_confirmed",
  "live",
  "delivered",
] as const;

/** États latéraux (hors chaîne). */
export const SIDE_STATES = [
  "refused",
  "demo_expired",
  "dormant",
  "excluded",
  "errored",
  "suspended",
  "maintenance",
] as const;

export const LEAD_STATUSES = [...PIPELINE, ...SIDE_STATES] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
type PipelineStatus = (typeof PIPELINE)[number];

/** Libellés français pour l'interface. */
export const STATUS_LABEL_FR: Record<LeadStatus, string> = {
  detected: "Détecté",
  analyzed: "Analysé",
  demo_created: "Démonstration créée",
  proposal_presented: "Proposition présentée",
  interested: "Client intéressé",
  accepted: "Accepté",
  package_ready: "Paquet de production prêt",
  deposit_confirmed: "Acompte confirmé",
  client_accounts_ready: "Comptes client prêts",
  domain_purchased: "Domaine acheté (par le client)",
  vercel_ready: "Projet Vercel prêt",
  supabase_ready: "Projet Supabase prêt",
  staging_deployed: "Recette déployée",
  staging_validated: "Recette validée",
  balance_confirmed: "Solde confirmé",
  live: "En ligne",
  delivered: "Livré",
  refused: "Refusé",
  demo_expired: "Démonstration expirée",
  dormant: "En sommeil",
  excluded: "Exclu (opposition)",
  errored: "En erreur",
  suspended: "Suspendu",
  maintenance: "En maintenance",
};

/** Seuls les humains peuvent faire entrer un prospect dans ces statuts. */
export const HUMAN_ONLY: ReadonlySet<LeadStatus> = new Set<LeadStatus>([
  "proposal_presented",
  "interested",
  "accepted",
  "deposit_confirmed",
  "staging_validated",
  "balance_confirmed",
  "delivered",
]);

/**
 * Statuts qui supposent un acompte confirmé : toute infrastructure de production
 * (comptes client, Vercel, Supabase, déploiement) n'existe qu'à partir d'ici.
 */
export const REQUIRES_DEPOSIT: ReadonlySet<LeadStatus> = new Set<LeadStatus>(
  PIPELINE.slice(PIPELINE.indexOf("client_accounts_ready")),
);

/** Statuts qui supposent le solde confirmé : mise en ligne du domaine et livraison définitive. */
export const REQUIRES_BALANCE: ReadonlySet<LeadStatus> = new Set<LeadStatus>(
  PIPELINE.slice(PIPELINE.indexOf("balance_confirmed")),
);

/** États que l'on peut quitter en reprenant uniquement là où l'on s'était arrêté. */
const RESUMABLE: ReadonlySet<LeadStatus> = new Set<LeadStatus>(["errored", "suspended", "dormant"]);

/** États depuis lesquels on peut basculer vers un état latéral d'arrêt. */
const STOPPABLE = new Set<LeadStatus>(PIPELINE);

/** Un prospect refusé ou exclu ne revient jamais dans le pipeline. `delivered` n'a qu'une suite : la maintenance. */
const TERMINAL: ReadonlySet<LeadStatus> = new Set<LeadStatus>(["refused", "excluded", "demo_expired"]);

const STOP_TARGETS: ReadonlySet<LeadStatus> = new Set<LeadStatus>([
  "refused",
  "excluded",
  "errored",
  "suspended",
  "dormant",
  "demo_expired",
]);

export interface TransitionContext {
  /** Dernier statut de la chaîne avant un arrêt (errored, suspended, dormant). */
  previous?: LeadStatus | undefined;
}

export interface TransitionResult {
  ok: boolean;
  reason?: string;
}

function nextInPipeline(from: PipelineStatus): PipelineStatus | undefined {
  return PIPELINE[PIPELINE.indexOf(from) + 1];
}

/**
 * Indique si `actor` peut faire passer un prospect de `from` à `to`.
 * Règles : avancer d'une étape à la fois, jamais sauter une barrière, réserver certains
 * statuts aux humains, reprendre un arrêt uniquement au statut précédent.
 */
export function canTransition(
  from: LeadStatus,
  to: LeadStatus,
  actor: Actor,
  ctx: TransitionContext = {},
): TransitionResult {
  if (from === to) return { ok: false, reason: "Le statut est déjà celui-là." };
  if (TERMINAL.has(from)) return { ok: false, reason: `${from} est un état final.` };
  if (from === "delivered") {
    return to === "maintenance" ? { ok: true } : { ok: false, reason: "Après la livraison, seule la maintenance est possible." };
  }

  if (HUMAN_ONLY.has(to) && actor !== "human") {
    return { ok: false, reason: `Seul un humain peut passer au statut ${to}.` };
  }

  // Reprise après arrêt : uniquement au statut précédent.
  if (RESUMABLE.has(from)) {
    if (to === ctx.previous) return { ok: true };
    if (STOP_TARGETS.has(to)) return { ok: true };
    return { ok: false, reason: `Reprise possible uniquement au statut précédent (${ctx.previous ?? "inconnu"}).` };
  }

  // Arrêt (refus, opposition, erreur, suspension, sommeil) depuis la chaîne.
  if (STOP_TARGETS.has(to)) {
    if (!STOPPABLE.has(from)) return { ok: false, reason: `Impossible d'arrêter depuis ${from}.` };
    if (to === "demo_expired" && !isBeforeAcceptance(from)) {
      return { ok: false, reason: "Une démonstration n'expire plus après l'acceptation." };
    }
    return { ok: true };
  }

  if (from === "maintenance") return { ok: false, reason: "La maintenance est gérée hors pipeline." };
  if (to === "maintenance") return { ok: false, reason: "La maintenance suit uniquement la livraison." };

  if (!(PIPELINE as readonly string[]).includes(from) || !(PIPELINE as readonly string[]).includes(to)) {
    return { ok: false, reason: `Transition ${from} → ${to} inconnue.` };
  }
  const expected = nextInPipeline(from as PipelineStatus);
  if (to !== expected) {
    return { ok: false, reason: `Étape suivante attendue : ${expected ?? "aucune"}. Une barrière ne se saute pas.` };
  }
  return { ok: true };
}

export function isBeforeAcceptance(status: LeadStatus): boolean {
  const i = (PIPELINE as readonly string[]).indexOf(status);
  return i !== -1 && i < PIPELINE.indexOf("accepted");
}
