import type { PublicationState } from "@/agents/demo-publisher/rules";
import { PUB_LABEL, SHARE_LABEL, type ShareState } from "./data";

export { ReviewChip, VerdictChip, frDate } from "../builder/ui";

const SHARE_CLS: Record<ShareState, string> = { none: "chip-unknown", authorized: "chip-excellent", expired: "chip-needs_improvement", revoked: "chip-poor" };
export function ShareChip({ state }: { state: ShareState }) {
  return <span className={`chip ${SHARE_CLS[state]}`}>{SHARE_LABEL[state]}</span>;
}

const PUB_CLS: Record<PublicationState | "none", string> = { none: "chip-unknown", active: "chip-excellent", expired: "chip-needs_improvement", deactivated: "chip-poor", superseded: "chip-no_website" };
export function PublicationChip({ state }: { state: PublicationState | "none" }) {
  return <span className={`chip ${PUB_CLS[state]}`}>{PUB_LABEL[state]}</span>;
}

export function bytesFr(n: number): string {
  return n < 1024 ? `${n} o` : n < 1_048_576 ? `${(n / 1024).toFixed(1)} Ko` : `${(n / 1_048_576).toFixed(1)} Mo`;
}
