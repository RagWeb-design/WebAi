import { MESSAGE_STATUS_LABEL, OUTREACH_STATUS_LABEL, type MessageStatus, type OutreachStatus } from "@/agents/outreach/types";

export { frDate } from "../builder/ui";

const STATUS_CLS: Record<OutreachStatus, string> = {
  new: "chip-unknown", message_prepared: "chip-needs_improvement", awaiting_validation: "chip-needs_improvement", validated: "chip-good", sent_manually: "chip-excellent",
  reply_received: "chip-excellent", interested: "chip-excellent", to_follow_up: "chip-needs_improvement", refused: "chip-poor", do_not_contact: "chip-poor", converted: "chip-excellent",
};
export function StatusChip({ status }: { status: OutreachStatus }) {
  return <span className={`chip ${STATUS_CLS[status]}`}>{OUTREACH_STATUS_LABEL[status]}</span>;
}

const MSG_CLS: Record<MessageStatus, string> = { pending_validation: "chip-needs_improvement", validated: "chip-good", rejected: "chip-poor", sent_manually: "chip-excellent", superseded: "chip-unknown" };
export function MessageChip({ status }: { status: MessageStatus }) {
  return <span className={`chip ${MSG_CLS[status]}`}>{MESSAGE_STATUS_LABEL[status]}</span>;
}
