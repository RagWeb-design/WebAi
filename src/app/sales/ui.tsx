import { formatMoney } from "@/agents/sales-manager/money";
import {
  PAYMENT_STATUS_LABEL, STATUS_LABEL, VERSION_STATUS_LABEL, type Currency, type PaymentStatus, type SalesStatus, type VersionStatus,
} from "@/agents/sales-manager/types";

export { frDate } from "../builder/ui";

const STATUS_CLS: Record<SalesStatus, string> = {
  interested_new: "chip-unknown", qualifying: "chip-needs_improvement", needs_identified: "chip-needs_improvement", proposal_to_prepare: "chip-needs_improvement", proposal_sent: "chip-good",
  negotiation: "chip-good", accepted: "chip-excellent", deposit_expected: "chip-needs_improvement", deposit_partial: "chip-needs_improvement", deposit_confirmed: "chip-excellent",
  ready_for_onboarding: "chip-excellent", balance_expected: "chip-needs_improvement", paid_in_full: "chip-excellent", sale_done: "chip-excellent", lost: "chip-poor", cancelled: "chip-poor",
};
export function StatusChip({ status }: { status: SalesStatus }) {
  return <span className={`chip ${STATUS_CLS[status]}`}>{STATUS_LABEL[status]}</span>;
}
const VERSION_CLS: Record<VersionStatus, string> = { draft: "chip-needs_improvement", validated: "chip-good", sent_manually: "chip-good", accepted: "chip-excellent", refused: "chip-poor", superseded: "chip-unknown", withdrawn: "chip-unknown" };
export function VersionChip({ status }: { status: VersionStatus }) {
  return <span className={`chip ${VERSION_CLS[status]}`}>{VERSION_STATUS_LABEL[status]}</span>;
}
const PAY_CLS: Record<PaymentStatus, string> = { declared: "chip-needs_improvement", confirmed: "chip-excellent", rejected: "chip-poor" };
export function PaymentChip({ status }: { status: PaymentStatus }) {
  return <span className={`chip ${PAY_CLS[status]}`}>{PAYMENT_STATUS_LABEL[status]}</span>;
}

/** Montant formaté dans SA devise (aucune conversion, aucune somme entre devises). */
export const money = (amount: number, currencies: readonly Currency[], code: string): string => formatMoney(amount, currencies.find((c) => c.code === code), code);
/** « 1 000 000 GNF · 250,00 $ » : un montant par devise, jamais additionnés. */
export function moneyByCurrency(m: Record<string, number>, currencies: readonly Currency[]): string {
  const parts = Object.entries(m).filter(([, v]) => v !== 0).map(([c, v]) => money(v, currencies, c));
  return parts.length === 0 ? "0" : parts.join(" · ");
}
export const border = { borderColor: "var(--line)" } as const;
export const field = "w-full min-w-0 rounded-md border bg-transparent px-2 py-2 text-sm";
export const btn = "rounded-md border px-3 py-1.5 text-sm font-medium";
export const btnStrong = "rounded-md border px-3 py-1.5 text-sm font-semibold";
