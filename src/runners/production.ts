import { REQUIRES_BALANCE, REQUIRES_DEPOSIT, type LeadStatus } from "@/core/status";

/**
 * Runner de la zone P3 (production). Exécuteur séparé, avec ses propres secrets.
 *
 * Phase 1 : seules les gardes pures existent. Le provisionnement réel (accès temporaires
 * chez le client, création de projets dans ses comptes) n'est PAS implémenté et ne le sera
 * qu'après validation explicite.
 */

export class PaymentBarrierError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaymentBarrierError";
  }
}

export interface PaymentSnapshot {
  /** Prix de création convenu, en GNF (domaine et frais fournisseurs exclus). */
  priceGnf: number;
  /** Somme des paiements au statut « confirmé ». */
  confirmedGnf: number;
}

/** Part minimale du prix à confirmer avant toute création d'infrastructure de production. */
export const DEPOSIT_RATIO = 0.5;

export function depositRequiredGnf(priceGnf: number): number {
  if (!Number.isFinite(priceGnf) || priceGnf <= 0) throw new PaymentBarrierError("Prix de création invalide.");
  return Math.ceil(priceGnf * DEPOSIT_RATIO);
}

export function isDepositConfirmed(p: PaymentSnapshot): boolean {
  return p.priceGnf > 0 && p.confirmedGnf >= depositRequiredGnf(p.priceGnf);
}

export function isFullyPaid(p: PaymentSnapshot): boolean {
  return p.priceGnf > 0 && p.confirmedGnf >= p.priceGnf;
}

/**
 * À appeler avant CHAQUE étape de provisionnement. Refuse tant que l'acompte n'est pas confirmé,
 * et refuse la mise en ligne définitive tant que le solde n'est pas confirmé.
 */
export function assertMayProvision(status: LeadStatus, payment: PaymentSnapshot): void {
  if (REQUIRES_DEPOSIT.has(status) && !isDepositConfirmed(payment)) {
    throw new PaymentBarrierError(
      `Acompte non confirmé : ${payment.confirmedGnf} GNF sur ${depositRequiredGnf(payment.priceGnf)} GNF requis.`,
    );
  }
  if (REQUIRES_BALANCE.has(status) && !isFullyPaid(payment)) {
    throw new PaymentBarrierError(`Solde non confirmé : ${payment.confirmedGnf} GNF sur ${payment.priceGnf} GNF.`);
  }
}
