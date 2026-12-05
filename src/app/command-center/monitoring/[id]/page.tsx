import Link from "next/link";
import { notFound } from "next/navigation";
import { AGENTS } from "@/agents";
import { INCIDENT_SOURCE_LABEL, STEP_LABEL } from "@/agents/agency-orchestrator/types";
import type { JobStep } from "@/core/jobs";
import { ackIncident, assignIncident, commentIncident, reopenIncident, resolveIncident } from "../../actions";
import { allowed, session } from "../../data";
import { Card, Denied, Empty, IncidentChip, Notice, PageHeader, Section, SeverityChip, border, btn, field, frDate, muted } from "../../ui";
import { SubmitButton } from "@/components/ui/submit-button";

const KIND: Record<string, string> = { opened: "Ouvert", occurrence: "Nouvelle occurrence", acknowledged: "Pris en compte", assigned: "Responsable modifié", comment: "Commentaire", resolved: "Résolu", reopened: "Rouvert", severity: "Gravité modifiée" };

export default async function IncidentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const s = await session();
  if (!allowed(s, "incidents.view")) return <Denied permission="incidents.view" role={s.me.role} />;
  const inc = await s.read.incident(id);
  if (!inc) notFound();
  const [log, members] = await Promise.all([s.read.incidentLog(id), s.read.members()]);
  const manage = allowed(s, "incidents.manage");
  const hidden = <input type="hidden" name="incidentId" value={inc.id} />;
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <PageHeader title={`${inc.code} — ${inc.title}`} actions={<><SeverityChip severity={inc.severity} /><IncidentChip status={inc.status} /></>}>
        {INCIDENT_SOURCE_LABEL[inc.source]}{inc.step ? ` · ${STEP_LABEL[inc.step as JobStep]}` : ""} · {AGENTS.find((a) => a.id === inc.agentId)?.name ?? "agent non identifié"}
      </PageHeader>
      <Notice ok={sp.ok} error={sp.error} />
      <Card>
        <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
          <div><dt className="text-muted">Première occurrence</dt><dd>{frDate(inc.firstSeen)}</dd></div><div><dt className="text-muted">Dernière occurrence</dt><dd>{frDate(inc.lastSeen)} ({inc.occurrences} au total)</dd></div>
          <div><dt className="text-muted">Responsable</dt><dd>{inc.assignedName ?? "Non assigné"}</dd></div><div><dt className="text-muted">Réouvertures</dt><dd>{inc.reopenCount}</dd></div>
          {inc.jobId && <div><dt className="text-muted">Tâche</dt><dd><Link className="underline" href={`/command-center/tasks/${inc.jobId}`}>Ouvrir la tâche</Link></dd></div>}
          {inc.detail && <div className="sm:col-span-2"><dt className="text-muted">Détail (erreur observée)</dt><dd className="whitespace-pre-wrap">{inc.detail}</dd></div>}
          {inc.status === "resolved" && <div className="sm:col-span-2"><dt className="text-muted">Résolution ({inc.resolvedAt ? frDate(inc.resolvedAt) : ""})</dt><dd>{inc.resolutionNote}</dd></div>}
        </dl>
      </Card>
      {manage && (
        <Section id="actions" title="Traiter">
          <div className="grid gap-3 sm:grid-cols-2">
            {inc.status === "open" && <Card><form action={ackIncident}>{hidden}<SubmitButton variant="secondary">Prendre en compte</SubmitButton></form></Card>}
            {inc.status !== "resolved" && <Card><form action={assignIncident} className="grid gap-2">{hidden}<label className="grid gap-1 text-sm"><span className="text-muted">Responsable</span><select name="assignee" defaultValue={inc.assignedTo ?? ""} className={field} style={border}><option value="">Personne</option>{members.filter((m) => m.active).map((m) => <option key={m.userId} value={m.userId}>{m.displayName}</option>)}</select></label><SubmitButton variant="secondary">Assigner</SubmitButton></form></Card>}
            <Card><form action={commentIncident} className="grid gap-2">{hidden}<label className="grid gap-1 text-sm"><span className="text-muted">Commentaire</span><textarea name="body" rows={2} required minLength={2} maxLength={2000} className={field} style={border} /></label><SubmitButton variant="secondary">Commenter</SubmitButton></form></Card>
            {inc.status !== "resolved" ? <Card><form action={resolveIncident} className="grid gap-2">{hidden}<label className="grid gap-1 text-sm"><span className="text-muted">Note de résolution (obligatoire)</span><textarea name="note" rows={2} required minLength={5} maxLength={1000} className={field} style={border} /></label><SubmitButton variant="secondary">Marquer comme résolu</SubmitButton></form></Card>
              : <Card><form action={reopenIncident}>{hidden}<SubmitButton variant="secondary">Rouvrir l&apos;incident</SubmitButton></form></Card>}
          </div>
        </Section>
      )}
      <Section id="history" title="Historique (ajout seul)">
        {log.length === 0 ? <Empty>Aucune entrée.</Empty> : <ol className="grid gap-2">{log.map((l) => <li key={l.id}><Card className="text-sm"><p><strong>{KIND[l.kind] ?? l.kind}</strong> <span className="text-muted">· {frDate(l.at)} · {l.actor}</span></p>{l.body && <p className="mt-1 whitespace-pre-wrap">{l.body}</p>}</Card></li>)}</ol>}
      </Section>
    </div>
  );
}
