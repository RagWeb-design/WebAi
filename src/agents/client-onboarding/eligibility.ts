import type { OnboardingHandoff } from "./handoff";
import { parseHandoff } from "./handoff";

/**
 * Conditions d'entrée de l'onboarding. Miroir de agency.onb_entry_problems : la base a le dernier mot, ce code explique et anticipe.
 * Refus si : devis non accepté ; accord non enregistré ; acompte confirmé < 50 % ; paiement non confirmé par un humain ; dossier incomplet ;
 * devis accepté différent de la version enregistrée.
 */

/** Part minimale de l'acompte, en points de base : plancher inscrit aussi dans la base commerciale. */
export const MIN_DEPOSIT_BPS = 5000;
export const depositFloor = (total: number): number => Math.ceil((total * MIN_DEPOSIT_BPS) / 10000);

export interface EligibilityInput {
  handoff: { id: string; status: string; contractVersion: string; dossier: unknown } | null;
  opportunity: { status: string; acceptedQuoteVersionId: string | null; total: number | null; depositRequired: number | null } | null;
  /** Version du devis enregistrée dans le dossier (lue en base commerciale). */
  quote: { id: string; status: string; contentHash: string | null } | null;
  decision: { decision: string; contentHash: string } | null;
  payments: readonly { status: string; confirmedAmount: number | null; confirmedByHuman: boolean }[];
}
export interface Eligibility { ok: boolean; reasons: string[]; dossier: OnboardingHandoff | null }

export function checkEligibility(i: EligibilityInput): Eligibility {
  const reasons: string[] = [];
  if (!i.handoff) return { ok: false, reasons: ["Dossier commercial introuvable."], dossier: null };
  if (i.handoff.status !== "validated") reasons.push("Le dossier commercial n'est pas validé par un humain.");
  const parsed = parseHandoff(i.handoff.dossier);
  if (!parsed.ok) reasons.push(`Le dossier commercial est incomplet ou d'une version non prise en charge (${parsed.reasons.slice(0, 3).join(" ; ")}).`);
  const o = i.opportunity;
  if (!o) reasons.push("Opportunité commerciale introuvable.");
  else {
    if (o.status === "lost" || o.status === "cancelled") reasons.push("L'opportunité commerciale est perdue ou annulée.");
    if (!o.acceptedQuoteVersionId) reasons.push("Aucun devis accepté.");
    else if (i.quote && o.acceptedQuoteVersionId !== i.quote.id) reasons.push("Le devis accepté ne correspond plus à la version enregistrée dans le dossier.");
  }
  if (!i.quote || i.quote.status !== "accepted") reasons.push("Le devis n'est pas au statut accepté.");
  if (parsed.ok && i.quote && i.quote.contentHash !== parsed.dossier.quote.contentHash) reasons.push("Le contenu du devis ne correspond plus à celui du dossier (devis modifié).");
  if (!i.decision || i.decision.decision !== "accepted") reasons.push("L'accord commercial n'est pas enregistré.");
  else if (i.quote && i.decision.contentHash !== i.quote.contentHash) reasons.push("L'accord ne porte pas sur la version exacte du devis.");
  const paid = i.payments.filter((p) => p.status === "confirmed").reduce((s, p) => s + (p.confirmedAmount ?? 0), 0);
  const total = o?.total ?? null;
  const required = o?.depositRequired ?? null;
  if (total === null || required === null || required < depositFloor(total)) reasons.push("L'acompte exigé est inférieur à 50 % du prix.");
  if (required === null || paid < required) reasons.push(`Acompte confirmé insuffisant : ${paid} sur ${required ?? 0} (unités mineures).`);
  if (i.payments.some((p) => p.status === "confirmed" && !p.confirmedByHuman)) reasons.push("Un paiement n'est pas confirmé par un humain déclaré.");
  return { ok: reasons.length === 0, reasons, dossier: parsed.ok ? parsed.dossier : null };
}

/** Un paiement DÉCLARÉ ne compte jamais : seule la somme des paiements confirmés par un humain est retenue. */
export function confirmedTotal(payments: readonly { status: string; confirmedAmount: number | null }[]): number {
  return payments.filter((p) => p.status === "confirmed").reduce((s, p) => s + (p.confirmedAmount ?? 0), 0);
}
