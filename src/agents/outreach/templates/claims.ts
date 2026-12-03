/**
 * Affirmations de POLITIQUE COMMERCIALE autorisées : liste fermée, vraies d'après le modèle de l'agence (démonstration → accord → acompte → développement → solde →
 * mise en ligne ; le client possède son domaine et ses comptes). Un message ne peut affirmer sur l'agence que ces phrases. Aucun prix, aucun délai, aucun résultat.
 */
export const CLAIMS = {
  no_commitment: "La démonstration ne vous engage à rien.",
  no_advance: "Rien n'est demandé avant que vous ayez vu la démonstration et donné votre accord.",
  ownership: "Votre nom de domaine et vos comptes restent votre propriété.",
  conditions_on_request: "Je vous précise les conditions et les tarifs lors d'un échange, sans engagement.",
  public_sources: "Mes observations reposent sur des pages publiques de votre entreprise.",
  nothing_published: "Rien n'est publié sans votre accord.",
} as const;
export type ClaimId = keyof typeof CLAIMS;

/** Mention de désinscription : obligatoire dans tout message de prospection. */
export const OPT_OUT = {
  default: "Si vous ne souhaitez pas être recontacté, dites-le-moi simplement : je ne vous écrirai plus.",
  sms: "Répondez STOP pour ne plus être contacté.",
} as const;

/** Phrases d'identité de l'agence (jamais un nom inventé : les noms viennent de la configuration, sinon un emplacement à compléter). */
export const PLACEHOLDER = { agency: "{{NOM_DE_L_AGENCE}}", sender: "{{VOTRE_NOM}}" } as const;
