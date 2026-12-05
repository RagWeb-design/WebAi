import { formatMoney } from "@/agents/sales-manager/money";
import {
  DECISION_LABEL, INFO_STATUS_LABEL, PROJECT_STATUS_LABEL, SPEC_STATUS_LABEL, TASK_STATUS_LABEL, TEST_RESULT_LABEL,
  type Decision, type InfoStatus, type ProjectStatus, type SpecStatus, type TaskStatus, type TestResult,
} from "@/agents/client-onboarding/types";

export { frDate } from "../builder/ui";

/** Montant formaté dans SA devise (aucune conversion). Les devises usuelles suffisent ici : unités mineures connues. */
const MINOR: Record<string, { symbol: string; minorUnits: number }> = { GNF: { symbol: "GNF", minorUnits: 0 }, USD: { symbol: "$", minorUnits: 2 }, EUR: { symbol: "€", minorUnits: 2 }, XOF: { symbol: "F CFA", minorUnits: 0 } };
export const money = (amount: number, code: string): string => formatMoney(amount, { code, ...(MINOR[code] ?? { symbol: code, minorUnits: 0 }) }, code);

const PROJECT_CLS: Record<ProjectStatus, string> = {
  intake: "chip-unknown", collecting: "chip-needs_improvement", specification: "chip-needs_improvement", development: "chip-good", testing: "chip-good", client_validation: "chip-good",
  launch_ready: "chip-excellent", launched: "chip-excellent", delivered: "chip-excellent", cancelled: "chip-poor",
};
export const StatusChip = ({ status }: { status: ProjectStatus }) => <span className={`chip ${PROJECT_CLS[status]}`}>{PROJECT_STATUS_LABEL[status]}</span>;
const INFO_CLS: Record<InfoStatus, string> = { verified: "chip-excellent", to_verify: "chip-needs_improvement", missing: "chip-poor", not_applicable: "chip-unknown" };
export const InfoChip = ({ status }: { status: InfoStatus }) => <span className={`chip ${INFO_CLS[status]}`}>{INFO_STATUS_LABEL[status]}</span>;
const SPEC_CLS: Record<SpecStatus, string> = { draft: "chip-needs_improvement", validated: "chip-excellent", superseded: "chip-unknown", rejected: "chip-poor" };
export const SpecChip = ({ status }: { status: SpecStatus }) => <span className={`chip ${SPEC_CLS[status]}`}>{SPEC_STATUS_LABEL[status]}</span>;
const TASK_CLS: Record<TaskStatus, string> = { todo: "chip-unknown", in_progress: "chip-needs_improvement", blocked: "chip-poor", in_review: "chip-good", done: "chip-excellent", cancelled: "chip-unknown" };
export const TaskChip = ({ status }: { status: TaskStatus }) => <span className={`chip ${TASK_CLS[status]}`}>{TASK_STATUS_LABEL[status]}</span>;
const DEC_CLS: Record<Decision, string> = { approved: "chip-excellent", changes_requested: "chip-needs_improvement", rejected: "chip-poor" };
export const DecisionChip = ({ decision }: { decision: Decision }) => <span className={`chip ${DEC_CLS[decision]}`}>{DECISION_LABEL[decision]}</span>;
const RES_CLS: Record<TestResult, string> = { pending: "chip-unknown", pass: "chip-excellent", fail: "chip-poor", not_applicable: "chip-unknown", waived: "chip-needs_improvement" };
export const ResultChip = ({ result }: { result: TestResult }) => <span className={`chip ${RES_CLS[result]}`}>{TEST_RESULT_LABEL[result]}</span>;

export const border = { borderColor: "var(--line)" } as const;
export const muted = { color: "var(--muted)" } as const;
export const field = "w-full min-w-0 rounded-md border bg-transparent px-2 py-2 text-sm";
export const btn = "rounded-md border px-3 py-1.5 text-sm font-medium";
export const btnStrong = "rounded-md border px-3 py-1.5 text-sm font-semibold";

/** Bandeau de confirmation commun : tout acte engageant exige une case explicite. */
export function Confirm({ text }: { text: string }) {
  return (
    <label className="flex items-start gap-2 text-xs" style={muted}>
      <input type="checkbox" name="confirm" value="yes" className="check mt-0.5" required />
      <span>{text}</span>
    </label>
  );
}
export function Section({ id, title, hint, children }: { id: string; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section id={id} className="grid min-w-0 [&>*]:min-w-0 gap-3 scroll-mt-4">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        {hint && <p className="text-sm" style={muted}>{hint}</p>}
      </div>
      {children}
    </section>
  );
}
