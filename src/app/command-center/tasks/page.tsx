import Link from "next/link";
import { AGENTS } from "@/agents";
import { MANUAL_DISPATCH_STEPS } from "@/agents/agency-orchestrator/policies";
import { STEP_LABEL, TASK_STATUS_LABEL } from "@/agents/agency-orchestrator/types";
import { JOB_STEPS, type JobStatus, type JobStep } from "@/core/jobs";
import { dispatchTask, runTick } from "../actions";
import { allowed, session } from "../data";
import { Card, Confirm, Denied, Empty, Notice, PageHeader, Section, TaskChip, border, btn, field, fmtDuration, frDate, muted, table } from "../ui";
import { SubmitButton } from "@/components/ui/submit-button";
import { DataTable } from "@/components/ui/data-table";

const STATUSES = ["queued", "held", "running", "done", "failed", "needs_human", "cancelled"] as const;
const pick = <T extends string>(v: string | undefined, list: readonly T[]): T | undefined => ((list as readonly string[]).includes(v ?? "") ? (v as T) : undefined);
const day = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

export default async function TasksPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const s = await session();
  if (!allowed(s, "tasks.view")) return <Denied permission="tasks.view" role={s.me.role} />;
  const prio = Number(sp.priority);
  const f = {
    agentId: AGENTS.find((a) => a.id === sp.agent)?.id, status: pick(sp.status, STATUSES), step: pick<JobStep>(sp.step, JOB_STEPS), priority: Number.isInteger(prio) && prio >= 1 && prio <= 9 ? prio : undefined,
    from: day(sp.from), to: day(sp.to), businessId: sp.business, q: (sp.q ?? "").slice(0, 100) || undefined,
  };
  const [tasks, dispatches, businesses] = await Promise.all([
    s.read.tasks({ ...f, limit: 200 }), s.read.dispatches(undefined, 30),
    allowed(s, "tasks.dispatch") ? s.read.sql.query<{ id: string; name: string; status: string }>("select id, name, status from agency.businesses order by name limit 300").then((r) => r.rows) : Promise.resolve([]),
  ]);
  const pending = dispatches.filter((d) => d.status === "pending" || d.status === "held");
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <PageHeader title="Tâches" actions={allowed(s, "tasks.control") ? <form action={runTick}><input type="hidden" name="back" value="/command-center/tasks" /><SubmitButton variant="secondary">Lancer une passe de l&apos;orchestrateur</SubmitButton></form> : null}>
        File unique <code>agency.jobs</code>. Le centre ne crée aucune seconde file : il dépose des demandes que l&apos;orchestrateur transmet à la file existante, et il suspend, annule ou relance (même clé d&apos;idempotence, jamais de doublon).
      </PageHeader>
      <Notice ok={sp.ok} error={sp.error} />
      <form method="get" className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8" aria-label="Filtres des tâches">
        <label className="col-span-2 grid gap-1 text-sm"><span className="text-muted">Recherche (prospect, identifiant)</span><input name="q" defaultValue={f.q ?? ""} className={field} style={border} /></label>
        <Sel name="agent" label="Agent" value={f.agentId} options={AGENTS.map((a) => [a.id, a.name])} />
        <Sel name="step" label="Type" value={f.step} options={JOB_STEPS.map((v) => [v, STEP_LABEL[v]])} />
        <Sel name="status" label="Statut" value={f.status} options={STATUSES.map((v) => [v, TASK_STATUS_LABEL[v]])} />
        <Sel name="priority" label="Priorité" value={f.priority?.toString()} options={[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [String(n), String(n)])} />
        <label className="grid gap-1 text-sm"><span className="text-muted">Du</span><input type="date" name="from" defaultValue={f.from ?? ""} className={field} style={border} /></label>
        <label className="grid gap-1 text-sm"><span className="text-muted">Au</span><input type="date" name="to" defaultValue={f.to ?? ""} className={field} style={border} /></label>
        <div className="flex items-end"><SubmitButton variant="secondary">Filtrer</SubmitButton></div>
      </form>
      <Section id="list" title={`Tâches (${tasks.length})`}>
        {tasks.length === 0 ? <Empty>Aucune tâche ne correspond.</Empty> : (
          <DataTable><thead><tr><th className="p-3">Tâche</th><th className="p-3">Statut</th><th className="p-3">Prospect</th><th className="p-3 text-right">Essais</th><th className="p-3 text-right">Prio.</th><th className="p-3">Créée</th><th className="p-3">Durée</th></tr></thead><tbody>
            {tasks.map((t) => (
              <tr key={t.id} className="last:border-0">
                <td data-label="Tâche" className="p-3"><Link className="underline" href={`/command-center/tasks/${t.id}`}>{STEP_LABEL[t.step]}</Link><div className="text-xs text-muted">{AGENTS.find((a) => a.id === t.agentId)?.name ?? "—"} · {t.origin === "human" ? "demandée par un humain" : t.origin === "orchestrator" ? "orchestrateur" : "agent"}</div></td>
                <td data-label="Statut" className="p-3"><TaskChip status={t.status as JobStatus} held={t.held} />{t.error && <div className="mt-1 max-w-xs truncate text-xs text-muted" title={t.error}>{t.error}</div>}</td>
                <td data-label="Prospect" className="p-3">{t.businessName ?? "—"}</td><td data-label="Essais" className="p-3 text-right tabular-nums">{t.attempts}/{t.maxAttempts}</td><td data-label="Prio." className="p-3 text-right tabular-nums">{t.priority ?? "—"}</td><td data-label="Créée" className="p-3">{frDate(t.createdAt)}</td><td data-label="Durée" className="p-3">{fmtDuration(t.lastDurationMs)}</td>
              </tr>
            ))}
          </tbody></DataTable>
        )}
      </Section>
      {pending.length > 0 && (
        <Section id="pending" title={`Demandes en attente de dépôt (${pending.length})`} hint="Déposées dans la file au prochain passage de l'orchestrateur, selon priorité et dépendances.">
          <ul className="grid gap-2">{pending.map((d) => <li key={d.id}><Card className="text-sm">{STEP_LABEL[d.step]} · priorité {d.priority} · {d.status === "held" ? "en attente de condition" : "à déposer"}{d.reason ? ` — ${d.reason}` : ""}</Card></li>)}</ul>
        </Section>
      )}
      {allowed(s, "tasks.dispatch") && (
        <Section id="dispatch" title="Planifier une tâche" hint="Audit, recherche ou démonstration uniquement. Les étapes avec effet extérieur (envoi, paiement, mise en production) restent dans leur module, avec leur validation humaine.">
          <Card>
            <form action={dispatchTask} className="grid gap-2 sm:grid-cols-2">
              <Sel name="step" label="Étape" value={undefined} required options={MANUAL_DISPATCH_STEPS.map((v) => [v, STEP_LABEL[v]])} />
              <label className="grid gap-1 text-sm"><span className="text-muted">Prospect</span><select name="businessId" required className={field} style={border} defaultValue=""><option value="" disabled>Choisir…</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.status})</option>)}</select></label>
              <label className="grid gap-1 text-sm"><span className="text-muted">Priorité (1 = la plus haute)</span><input type="number" name="priority" min={1} max={9} defaultValue={5} className={field} style={border} /></label>
              <label className="grid gap-1 text-sm"><span className="text-muted">Motif (obligatoire)</span><input name="reason" required minLength={5} maxLength={500} className={field} style={border} /></label>
              <div className="sm:col-span-2"><Confirm text="Je confirme cette demande. Aucun message n'est envoyé et aucune infrastructure n'est créée." /></div>
              <div className="sm:col-span-2"><SubmitButton variant="secondary">Enregistrer la demande</SubmitButton></div>
            </form>
          </Card>
        </Section>
      )}
    </div>
  );
}
function Sel({ name, label, value, options, required }: { name: string; label: string; value: string | undefined; options: (readonly [string, string])[]; required?: boolean }) {
  return (
    <label className="grid gap-1 text-sm"><span className="text-muted">{label}</span>
      <select name={name} defaultValue={value ?? ""} required={required} className={field} style={border}>{!required && <option value="">Tous</option>}{required && <option value="" disabled>Choisir…</option>}{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
  );
}
