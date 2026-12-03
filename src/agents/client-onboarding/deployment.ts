import { depositFloor } from "./eligibility";

/**
 * Mise en production et livraison : conditions FINANCIÈRES (miroir des barrières de la base).
 *  - mise en production : accord commercial enregistré ET acompte ≥ 50 % confirmé par un humain ;
 *  - livraison finale : solde complet confirmé par un humain.
 * Un paiement DÉCLARÉ n'est jamais un paiement confirmé ; l'agent ne peut pas confirmer un paiement.
 */
export interface MoneySnapshot { total: number; depositRequired: number; confirmed: number; declaredUnconfirmed: number; agreementRecorded: boolean; quoteMatches: boolean }

export function launchProblems(m: MoneySnapshot): string[] {
  const p: string[] = [];
  if (!m.agreementRecorded) p.push("L'accord commercial n'est pas enregistré.");
  if (!m.quoteMatches) p.push("Le devis accepté ne correspond plus à la version enregistrée.");
  if (m.depositRequired < depositFloor(m.total)) p.push("L'acompte exigé est inférieur à 50 % du prix.");
  if (m.confirmed < m.depositRequired) p.push(`Acompte non confirmé : ${m.confirmed} sur ${m.depositRequired} (les paiements déclarés ne comptent pas).`);
  return p;
}
export function deliveryFinancialProblems(m: MoneySnapshot): string[] {
  const p = launchProblems(m);
  if (m.confirmed < m.total) p.push(`Solde non confirmé : ${m.confirmed} sur ${m.total} (les paiements déclarés ne comptent pas).`);
  return p;
}
export const balanceRemaining = (m: Pick<MoneySnapshot, "total" | "confirmed">): number => Math.max(0, m.total - m.confirmed);

export interface Strategy { environments: { name: "preview" | "production"; purpose: string; gate: string }[]; steps: string[] }
/** Stratégie de déploiement DÉCRITE (aucun déploiement n'est exécuté ici). */
export function deploymentStrategy(): Strategy {
  return {
    environments: [
      { name: "preview", purpose: "Version de prévisualisation soumise à la validation du client", gate: "Cahier des charges validé et approuvé" },
      { name: "production", purpose: "Site public sur le domaine du client", gate: "Validations du client, rapport de tests sans problème bloquant, configurations prêtes, acompte confirmé" },
    ],
    steps: [
      "Publier la prévisualisation dans l'espace du client et faire valider.", "Exécuter la liste de contrôles ; corriger les points bloquants.", "Vérifier le domaine (propriété) et le HTTPS.",
      "Faire approuver la mise en production par un humain (acompte confirmé).", "Promouvoir la version approuvée ; surveiller ; conserver la version précédente pour un retour arrière.",
      "Livrer après confirmation du solde, validation finale et signature du procès-verbal.",
    ],
  };
}
