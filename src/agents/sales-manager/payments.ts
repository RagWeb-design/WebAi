import { depositRequired, percent } from "./money";
import type { PaymentRow, SalesStatus } from "./types";

/**
 * Règles financières. AUCUN paiement n'est confirmé automatiquement et aucun argent n'est transféré par ce module : il ne fait que COMPTER ce qu'un humain a vérifié.
 * Une preuve de paiement déposée par un client n'est PAS une confirmation bancaire.
 */
export const PROOF_NOTICE =
  "Une preuve de paiement fournie par le client (capture, reçu, message) n'est pas une confirmation bancaire : seul le montant vérifié par un humain sur le relevé du compte ou de l'opérateur compte.";

export interface PaymentSummary {
  total: number;
  depositBps: number;
  depositRequired: number;
  /** Somme des montants CONFIRMÉS par un humain (jamais des montants déclarés). */
  confirmedPaid: number;
  /** Déclarés, en attente de vérification : jamais comptés. */
  pendingDeclared: number;
  percentPaid: number;
  remaining: number;
  depositRemaining: number;
  depositConfirmed: boolean;
  fullyPaid: boolean;
}

export function summarize(total: number, depositBps: number, payments: readonly Pick<PaymentRow, "status" | "amount" | "confirmedAmount">[]): PaymentSummary {
  const confirmedPaid = payments.filter((p) => p.status === "confirmed").reduce((s, p) => s + (p.confirmedAmount ?? 0), 0);
  const pendingDeclared = payments.filter((p) => p.status === "declared").reduce((s, p) => s + p.amount, 0);
  const required = total > 0 ? depositRequired(total, depositBps) : 0;
  return {
    total, depositBps, depositRequired: required, confirmedPaid, pendingDeclared,
    percentPaid: percent(confirmedPaid, total),
    remaining: Math.max(0, total - confirmedPaid),
    depositRemaining: Math.max(0, required - confirmedPaid),
    depositConfirmed: total > 0 && confirmedPaid >= required,
    fullyPaid: total > 0 && confirmedPaid >= total,
  };
}

/** Statuts dans lesquels un paiement peut être déclaré, selon sa nature (miroir de agency.sales_payments_guard). */
export const DEPOSIT_DECLARABLE: readonly SalesStatus[] = ["deposit_expected", "deposit_partial"];
export const BALANCE_DECLARABLE: readonly SalesStatus[] = ["deposit_confirmed", "ready_for_onboarding", "balance_expected"];

export interface DeclarationInput { kind: "deposit" | "balance"; currency: string; amount: number; reference: string; oppCurrency: string; oppStatus: SalesStatus; hasAcceptedVersion: boolean }
export function declarationIssues(i: DeclarationInput): string[] {
  const out: string[] = [];
  if (!i.hasAcceptedVersion) out.push("Aucun devis accepté : aucun paiement ne se rattache à l'opportunité.");
  if (i.currency !== i.oppCurrency) out.push(`Devise différente de celle du devis (${i.currency} ≠ ${i.oppCurrency}) : aucune conversion n'est faite.`);
  if (!Number.isSafeInteger(i.amount) || i.amount <= 0) out.push("Montant invalide.");
  if (i.reference.trim().length < 3) out.push("La référence du paiement est obligatoire (3 caractères au minimum).");
  const allowed = i.kind === "deposit" ? DEPOSIT_DECLARABLE : BALANCE_DECLARABLE;
  if (!allowed.includes(i.oppStatus)) out.push(i.kind === "deposit" ? "Un acompte se déclare quand il est attendu." : "Le solde se déclare après la confirmation de l'acompte.");
  return out;
}

/** Écart entre le montant déclaré et le montant attendu, à signaler à l'humain (jamais bloquant : un acompte peut être partiel). */
export function declarationNotes(amount: number, expected: number): string[] {
  const out: string[] = [];
  if (amount < expected) out.push("Montant inférieur à l'attendu : paiement partiel.");
  if (amount > expected) out.push("Montant supérieur à l'attendu : vérifiez avant de confirmer.");
  return out;
}

export function confirmationIssues(i: { confirmedAmount: number; alreadyConfirmed: number; total: number; status: string; hasMethod: boolean }): string[] {
  const out: string[] = [];
  if (i.status !== "declared") out.push("Ce paiement n'est plus en attente.");
  if (!Number.isSafeInteger(i.confirmedAmount) || i.confirmedAmount <= 0) out.push("Montant vérifié invalide.");
  if (!i.hasMethod) out.push("Indiquez comment vous avez vérifié le paiement (relevé, reçu opérateur…).");
  if (i.alreadyConfirmed + i.confirmedAmount > i.total) out.push("Le cumul confirmé dépasserait le total du devis.");
  return out;
}
