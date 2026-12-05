import Link from "next/link";
import { AGENTS } from "@/agents";
import { INCIDENT_SOURCES, INCIDENT_SOURCE_LABEL, INCIDENT_STATUSES, INCIDENT_STATUS_LABEL, SEVERITIES, SEVERITY_LABEL, STEP_LABEL, type IncidentSource, type IncidentStatus, type Severity } from "@/agents/agency-orchestrator/types";
import { JOB_STEPS, type JobStep } from "@/core/jobs";
import { openIncident } from "../actions";
import { allowed, session } from "../data";
import { Card, Denied, Empty, IncidentChip, Notice, PageHeader, Section, SeverityChip, border, btn, field, frDate, muted, table } from "../ui";
import { SubmitButton } from "@/components/ui/submit-button";
import { DataTable } from "@/components/ui/data-table";

const pick = <T extends string>(v: string | undefined, list: readonly T[]): T | undefined => ((list as readonly string[]).includes(v ?? "") ? (v as T) : undefined);

export default async function MonitoringPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const s = await session();
  if (!allowed(s, "incidents.view")) return <Denied permission="incidents.view" role={s.me.role} />;
  const f = { status: pick<IncidentStatus>(sp.status, INCIDENT_STATUSES), severity: pick<Severity>(sp.severity, SEVERITIES), source: pick<IncidentSource>(sp.source, INCIDENT_SOURCES), q: (sp.q ?? "").slice(0, 100) || undefined, agentId: AGENTS.find((a) => a.id === sp.agent)?.id, assignedTo: sp.assigned };
  const [list, members] = await Promise.all([s.read.incidents({ ...f, limit: 200 }), s.read.members()]);
  const open = list.filter((i) => i.status !== "resolved").length;
  const manage = allowed(s, "incidents.manage");
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <PageHeader title="Incidents et supervision">Erreurs d&apos;agents, échecs, tâches bloquées, délais dépassés, dépendances manquantes, incohérences, opérations interdites. Un incident n&apos;est <strong>jamais fermé automatiquement</strong> ni masqué parce qu&apos;une nouvelle tentative a réussi : seul un humain le résout, avec une note ; l&apos;historique est conservé.</PageHeader>
      <Notice ok={sp.ok} error={sp.error} />
      <form method="get" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" aria-label="Filtres des incidents">
        <label className="col-span-2 grid gap-1 text-sm"><span className="text-muted">Recherche</span><input name="q" defaultValue={f.q ?? ""} placeholder="Code, titre, détail" className={field} style={border} /></label>
        <Select name="status" label="Statut" value={f.status} options={INCIDENT_STATUSES.map((v) => [v, INCIDENT_STATUS_LABEL[v]])} />
        <Select name="severity" label="Gravité" value={f.severity} options={SEVERITIES.map((v) => [v, SEVERITY_LABEL[v]])} />
        <Select name="source" label="Origine" value={f.source} options={INCIDENT_SOURCES.map((v) => [v, INCIDENT_SOURCE_LABEL[v]])} />
        <Select name="agent" label="Agent" value={f.agentId} options={AGENTS.map((a) => [a.id, a.name])} />
        <Select name="assigned" label="Responsable" value={f.assignedTo} options={members.map((m) => [m.userId, m.displayName])} />
        <div className="flex items-end"><SubmitButton variant="secondary">Filtrer</SubmitButton></div>
      </form>
      <Section id="list" title={`Incidents (${list.length}, dont ${open} non résolus)`}>
        {list.length === 0 ? <Empty>Aucun incident ne correspond.</Empty> : (
          <DataTable><thead><tr><th className="p-3">Code</th><th className="p-3">Gravité</th><th className="p-3">Statut</th><th className="p-3">Incident</th><th className="p-3">Agent</th><th className="p-3 text-right">Occ.</th><th className="p-3">Dernière fois</th><th className="p-3">Responsable</th></tr></thead><tbody>
            {list.map((i) => (
              <tr key={i.id} className="last:border-0">
                <td data-label="Code" className="p-3 font-mono"><Link className="underline" href={`/command-center/monitoring/${i.id}`}>{i.code}</Link></td><td data-label="Gravité" className="p-3"><SeverityChip severity={i.severity} /></td><td data-label="Statut" className="p-3"><IncidentChip status={i.status} />{i.reopenCount > 0 && <div className="text-xs text-muted">rouvert {i.reopenCount}×</div>}</td>
                <td data-label="Incident" className="p-3">{i.title}<div className="text-xs text-muted">{INCIDENT_SOURCE_LABEL[i.source]}{i.step ? ` · ${STEP_LABEL[i.step as JobStep]}` : ""}</div></td>
                <td data-label="Agent" className="p-3">{AGENTS.find((a) => a.id === i.agentId)?.name ?? "—"}</td><td data-label="Occ." className="p-3 text-right tabular-nums">{i.occurrences}</td><td data-label="Dernière fois" className="p-3">{frDate(i.lastSeen)}</td><td data-label="Responsable" className="p-3">{i.assignedName ?? "—"}</td>
              </tr>
            ))}
          </tbody></DataTable>
        )}
      </Section>
      {manage && (
        <Section id="new" title="Signaler un incident" hint="Signalement manuel (observation humaine).">
          <Card><form action={openIncident} className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1 text-sm sm:col-span-2"><span className="text-muted">Titre</span><input name="title" required minLength={3} maxLength={200} className={field} style={border} /></label>
            <label className="grid gap-1 text-sm sm:col-span-2"><span className="text-muted">Détail</span><textarea name="detail" rows={2} maxLength={2000} className={field} style={border} /></label>
            <Select name="severity" label="Gravité" value="medium" options={SEVERITIES.map((v) => [v, SEVERITY_LABEL[v]])} required />
            <Select name="step" label="Étape concernée" value={undefined} options={JOB_STEPS.filter((x) => x !== "provision").map((v) => [v, STEP_LABEL[v]])} />
            <div className="sm:col-span-2"><SubmitButton variant="secondary">Ouvrir l&apos;incident</SubmitButton></div>
          </form></Card>
        </Section>
      )}
    </div>
  );
}
function Select({ name, label, value, options, required }: { name: string; label: string; value: string | undefined; options: (readonly [string, string])[]; required?: boolean }) {
  return (
    <label className="grid gap-1 text-sm"><span className="text-muted">{label}</span>
      <select name={name} defaultValue={value ?? ""} required={required} className={field} style={border}>{!required && <option value="">Tous</option>}{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
  );
}
