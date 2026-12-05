import Link from "next/link";
import { notFound } from "next/navigation";
import { AGENTS } from "@/agents";
import { MAX_MANUAL_RELAUNCHES, relaunchRefusal } from "@/agents/agency-orchestrator/policies";
import { STEP_LABEL } from "@/agents/agency-orchestrator/types";
import type { JobStatus } from "@/core/jobs";
import { cancelTask, holdTask, relaunchTask, releaseTask } from "../../actions";
import { allowed, session } from "../../data";
import { Card, Confirm, Denied, Empty, Notice, PageHeader, Section, TaskChip, border, btn, field, fmtDuration, frDate, muted, table } from "../../ui";
import { SubmitButton } from "@/components/ui/submit-button";
import { DataTable } from "@/components/ui/data-table";

const OUTCOME: Record<string, string> = { done: "Terminée", retry: "Échec, nouvelle tentative prévue", failed: "Échec définitif", needs_human: "Intervention humaine requise", expired: "Délai dépassé (bail expiré)", cancelled: "Annulée" };

export default async function TaskPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const s = await session();
  if (!allowed(s, "tasks.view")) return <Denied permission="tasks.view" role={s.me.role} />;
  const t = await s.read.task(id);
  if (!t) notFound();
  const [runs, relaunches, biz, active, incidents] = await Promise.all([
    s.read.runsOf(t.id), s.read.relaunchCount(t.id), s.read.businessStatus(t.businessId), s.read.equivalentActive(t.step, t.businessId),
    s.read.sql.query<{ id: string; code: string; title: string; status: string }>("select id, code, title, status from agency.cmd_incidents where job_id = $1 order by last_seen desc", [t.id]).then((r) => r.rows),
  ]);
  const refusal = relaunchRefusal({ step: t.step, status: t.status, errorClass: t.errorClass, businessStatus: biz?.status ?? null, businessId: t.businessId, priorRelaunches: relaunches, equivalentActive: active });
  const control = allowed(s, "tasks.control");
  const hidden = <input type="hidden" name="jobId" value={t.id} />;
  const reason = <label className="grid gap-1 text-sm"><span className="text-muted">Motif (obligatoire)</span><input name="reason" required minLength={5} maxLength={500} className={field} style={border} /></label>;
  const canHold = t.status === "queued" && !t.held;
  const canCancel = ["queued", "failed", "needs_human"].includes(t.status);
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <PageHeader title={`${STEP_LABEL[t.step]}${t.businessName ? ` — ${t.businessName}` : ""}`} actions={<TaskChip status={t.status as JobStatus} held={t.held} />}>
        {AGENTS.find((a) => a.id === t.agentId)?.name ?? "Agent inconnu"} · tâche <code>{t.id}</code>
      </PageHeader>
      <Notice ok={sp.ok} error={sp.error} />
      <Card>
        <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
          <div><dt className="text-muted">Essais</dt><dd>{t.attempts} sur {t.maxAttempts} autorisés</dd></div><div><dt className="text-muted">Priorité</dt><dd>{t.priority ?? "non définie (file d'origine)"}</dd></div>
          <div><dt className="text-muted">Créée</dt><dd>{frDate(t.createdAt)}</dd></div><div><dt className="text-muted">Prochain passage</dt><dd>{t.held ? "Suspendue" : t.availableAt ? frDate(t.availableAt) : "—"}</dd></div>
          <div><dt className="text-muted">Première exécution</dt><dd>{t.firstStartedAt ? frDate(t.firstStartedAt) : "Jamais exécutée"}</dd></div><div><dt className="text-muted">Dernière durée</dt><dd>{fmtDuration(t.lastDurationMs)}</dd></div>
          {t.businessId && <div><dt className="text-muted">Prospect</dt><dd>{t.businessName}</dd></div>}
          <div><dt className="text-muted">Relances manuelles</dt><dd>{relaunches} sur {MAX_MANUAL_RELAUNCHES}</dd></div>
          {t.error && <div className="sm:col-span-2"><dt className="text-muted">Dernière erreur ({t.errorClass ?? "non classée"})</dt><dd className="whitespace-pre-wrap">{t.error}</dd></div>}
        </dl>
      </Card>
      <Section id="runs" title="Tentatives (trace conservée)" hint="Chaque exécution est journalisée et jamais supprimée, même annulée ou relancée.">
        {runs.length === 0 ? <Empty>Aucune exécution pour l&apos;instant.</Empty> : (
          <DataTable><thead><tr><th className="p-3">#</th><th className="p-3">Début</th><th className="p-3">Durée</th><th className="p-3">Résultat</th><th className="p-3">Exécutant</th><th className="p-3">Erreur</th></tr></thead><tbody>
            {runs.map((r) => <tr key={r.id} className="last:border-0"><td data-label="#" className="p-3">{r.attempt}</td><td data-label="Début" className="p-3">{frDate(r.startedAt)}</td><td data-label="Durée" className="p-3">{fmtDuration(r.durationMs)}</td><td data-label="Résultat" className="p-3">{r.outcome ? OUTCOME[r.outcome] ?? r.outcome : "En cours"}</td><td data-label="Exécutant" className="p-3 font-mono text-xs">{r.worker ?? "—"}</td><td data-label="Erreur" className="max-w-xs p-3 text-xs">{r.error ?? "—"}</td></tr>)}
          </tbody></DataTable>
        )}
      </Section>
      {incidents.length > 0 && (
        <Section id="incidents" title="Incidents liés"><ul className="grid gap-2">{incidents.map((i) => <li key={i.id}><Card className="text-sm"><Link className="underline" href={`/command-center/monitoring/${i.id}`}>{i.code}</Link> — {i.title} <span className="text-muted">({i.status})</span></Card></li>)}</ul></Section>
      )}
      {control && (
        <Section id="actions" title="Actions" hint="Toute action est consignée avec son motif. Une tâche en cours d'exécution ne peut pas être interrompue : elle se termine ou expire.">
          <div className="grid gap-3 sm:grid-cols-2">
            {t.status === "failed" && (
              <Card>{refusal ? <p className="text-sm">Relance impossible : {refusal}</p> : (
                <form action={relaunchTask} className="grid gap-2">{hidden}{reason}<Confirm text="Je confirme la relance (même clé d'idempotence, aucun doublon)." /><SubmitButton variant="secondary">Relancer</SubmitButton></form>
              )}</Card>
            )}
            {canHold && <Card><form action={holdTask} className="grid gap-2">{hidden}{reason}<Confirm text="Je confirme la suspension." /><SubmitButton variant="secondary">Suspendre</SubmitButton></form></Card>}
            {t.held && <Card><form action={releaseTask} className="grid gap-2">{hidden}<input type="hidden" name="reason" value="Reprise depuis le centre" /><input type="hidden" name="confirm" value="yes" /><SubmitButton variant="secondary">Reprendre</SubmitButton></form></Card>}
            {canCancel && <Card><form action={cancelTask} className="grid gap-2">{hidden}{reason}<Confirm text="Je confirme l'annulation (la trace est conservée)." /><SubmitButton variant="secondary">Annuler la tâche</SubmitButton></form></Card>}
            {t.status === "running" && <Card><p className="text-sm">Tâche en cours d&apos;exécution : ni suspension ni annulation tant qu&apos;elle n&apos;est pas terminée.</p></Card>}
          </div>
        </Section>
      )}
    </div>
  );
}
