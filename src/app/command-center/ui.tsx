import Link from "next/link";
import type { AgentView } from "@/agents/agency-orchestrator/registry";
import {
  HEALTH_LABEL, INCIDENT_STATUS_LABEL, OPERATIONAL_LABEL, SEVERITY_LABEL, TASK_STATUS_LABEL,
  type HealthState, type IncidentStatus, type OperationalState, type Severity,
} from "@/agents/agency-orchestrator/types";
import type { JobStatus } from "@/core/jobs";

export { frDate } from "../builder/ui";
export { money } from "../onboarding/ui";
export const border = { borderColor: "var(--line)" } as const;
export const muted = { color: "var(--muted)" } as const;
export const surface = { borderColor: "var(--line)", background: "var(--surface)" } as const;
export const field = "w-full min-w-0 rounded-md border bg-transparent px-2 py-2 text-sm";
export const btn = "rounded-md border px-3 py-1.5 text-sm font-medium";
export const btnStrong = "rounded-md border px-3 py-1.5 text-sm font-semibold";
export const table = "w-full min-w-[40rem] text-left text-sm";

export function fmtDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}
export const fmtPct = (r: number | null): string => (r === null ? "—" : `${Math.round(r * 100)} %`);

const SEV_CLS: Record<Severity, string> = { critical: "chip-poor", high: "chip-poor", medium: "chip-needs_improvement", low: "chip-good", info: "chip-unknown" };
export const SeverityChip = ({ severity }: { severity: Severity }) => <span className={`chip ${SEV_CLS[severity]}`}>{SEVERITY_LABEL[severity]}</span>;
const INC_CLS: Record<IncidentStatus, string> = { open: "chip-poor", acknowledged: "chip-needs_improvement", resolved: "chip-excellent" };
export const IncidentChip = ({ status }: { status: IncidentStatus }) => <span className={`chip ${INC_CLS[status]}`}>{INCIDENT_STATUS_LABEL[status]}</span>;
const JOB_CLS: Record<JobStatus | "held", string> = { queued: "chip-unknown", running: "chip-good", done: "chip-excellent", failed: "chip-poor", needs_human: "chip-no_website", cancelled: "chip-unreachable", held: "chip-needs_improvement" };
export const TaskChip = ({ status, held }: { status: JobStatus; held?: boolean }) => { const s = held ? "held" : status; return <span className={`chip ${JOB_CLS[s]}`}>{TASK_STATUS_LABEL[s]}</span>; };
const OP_CLS: Record<OperationalState, string> = { working: "chip-good", waiting: "chip-needs_improvement", available: "chip-excellent", not_wired: "chip-unreachable" };
export const OperationalChip = ({ state }: { state: OperationalState }) => <span className={`chip ${OP_CLS[state]}`}>{OPERATIONAL_LABEL[state]}</span>;
const HEALTH_CLS: Record<HealthState, string> = { healthy: "chip-excellent", degraded: "chip-needs_improvement", failing: "chip-poor", unknown: "chip-unknown" };
export const HealthChip = ({ state }: { state: HealthState }) => <span className={`chip ${HEALTH_CLS[state]}`}>{HEALTH_LABEL[state]}</span>;

export function Notice({ ok, error }: { ok?: string | undefined; error?: string | undefined }) {
  return (
    <>
      {error && <p role="alert" className="rounded-md border border-rose-600/50 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">{error}</p>}
      {ok && <p role="status" className="rounded-md border border-emerald-600/40 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">{ok}</p>}
    </>
  );
}
export function PageHeader({ title, children, actions }: { title: string; children?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold">{title}</h1>
        {children && <p className="mt-1 max-w-2xl text-sm" style={muted}>{children}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}
export function Section({ id, title, hint, children, aside }: { id: string; title: string; hint?: string | undefined; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="grid min-w-0 [&>*]:min-w-0 gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div><h2 id={id} className="text-lg font-semibold">{title}</h2>{hint && <p className="text-sm" style={muted}>{hint}</p>}</div>
        {aside}
      </div>
      {children}
    </section>
  );
}
export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm" style={{ ...border, ...muted }}>{children}</p>;
}
export function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-lg border p-4 ${className}`} style={surface}>{children}</div>;
}
export function Stat({ label, value, note, href, tone }: { label: string; value: React.ReactNode; note?: string | undefined; href?: string | undefined; tone?: "bad" | "warn" | "good" | undefined }) {
  const color = tone === "bad" ? "var(--c-poor)" : tone === "warn" ? "var(--c-needs)" : tone === "good" ? "var(--c-excellent)" : "var(--fg)";
  const body = (
    <>
      <dt className="text-sm" style={muted}>{label}</dt>
      <dd className="mt-0.5 text-2xl font-semibold tabular-nums" style={{ color }}>{value}</dd>
      {note && <dd className="text-xs" style={muted}>{note}</dd>}
    </>
  );
  return href ? <Link href={href} className="block min-w-0 rounded-lg border p-3 transition hover:shadow-sm focus-visible:outline focus-visible:outline-2" style={surface}>{body}</Link> : <div className="min-w-0 rounded-lg border p-3" style={surface}>{body}</div>;
}
export const StatGrid = ({ children }: { children: React.ReactNode }) => <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">{children}</dl>;

/** Barres horizontales en SVG : chaque barre porte son libellé ET sa valeur en texte (lisible sans la couleur, compatible lecteur d'écran). */
export function Bars({ rows, label }: { rows: { label: string; value: number }[]; label: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul aria-label={label} className="grid gap-1.5">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[minmax(6rem,38%)_1fr_3rem] items-center gap-2 text-sm">
          <span className="truncate" title={r.label}>{r.label}</span>
          <svg role="presentation" viewBox="0 0 100 6" preserveAspectRatio="none" className="h-2.5 w-full"><rect width="100" height="6" rx="3" fill="var(--line)" /><rect width={Math.max(r.value === 0 ? 0 : 2, (r.value / max) * 100)} height="6" rx="3" fill="var(--accent)" /></svg>
          <span className="text-right tabular-nums">{r.value}</span>
        </li>
      ))}
    </ul>
  );
}
export function AgentLine({ v }: { v: AgentView }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Link href={`/command-center/agents/${v.def.id}`} className="font-medium underline-offset-2 hover:underline">{v.def.name}</Link>
      <OperationalChip state={v.operational} /><HealthChip state={v.health} />
    </div>
  );
}
export function Denied({ permission, role }: { permission: string; role: string | null }) {
  return (
    <div role="alert" className="rounded-lg border border-rose-600/50 p-5 text-sm">
      <p className="font-semibold">Accès refusé</p>
      <p className="mt-1" style={muted}>Cette page demande le droit « {permission} ». Rôle actuel : {role ?? "aucun (non inscrit ou désactivé)"}. La tentative est consignée.</p>
    </div>
  );
}
export function Confirm({ text }: { text: string }) {
  return (
    <label className="flex items-start gap-2 text-xs" style={muted}>
      <input type="checkbox" name="confirm" value="yes" className="mt-0.5" required /><span>{text}</span>
    </label>
  );
}
