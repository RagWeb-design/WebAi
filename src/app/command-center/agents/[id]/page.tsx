import Link from "next/link";
import { notFound } from "next/navigation";
import type { AgentId } from "@/core/agent";
import { STEP_ZONE } from "@/core/jobs";
import { downstreamOf, upstreamOf } from "@/agents/agency-orchestrator/dependencies";
import { MANUAL_DISPATCH_STEPS } from "@/agents/agency-orchestrator/policies";
import { AGENTS } from "@/agents";
import { STEP_LABEL } from "@/agents/agency-orchestrator/types";
import { allowed, session } from "../../data";
import { Card, Denied, Empty, HealthChip, OperationalChip, PageHeader, Section, Stat, StatGrid, TaskChip, border, fmtDuration, fmtPct, frDate, muted, table } from "../../ui";

const ZONE_LABEL = { prospecting: "Prospection", preparation: "Préparation locale", production: "Production (après acompte confirmé)" } as const;
const AUTONOMY = { A1: "A1 — propose, l'humain valide", A2: "A2 — agit, l'humain contrôle après coup", A3: "A3 — autonome dans des plafonds" } as const;

export default async function AgentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await session();
  if (!allowed(s, "agents.view")) return <Denied permission="agents.view" role={s.me.role} />;
  const v = await s.read.agentView(id);
  if (!v) notFound();
  const agentId = v.def.id as AgentId;
  const [runs, tasks, incidents] = await Promise.all([s.read.recentRuns(agentId, 20), s.read.agentRecentTasks(agentId, 15), s.read.incidents({ agentId, limit: 20 })]);
  const errors = runs.filter((r) => r.error);
  const st = v.stats;
  const nameOf = (a: string) => AGENTS.find((x) => x.id === a)?.name ?? a;
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <PageHeader title={`${v.def.number}. ${v.def.name}`} actions={<><OperationalChip state={v.operational} /><HealthChip state={v.health} /></>}>{v.def.summary}</PageHeader>

      <Section id="info" title="Identité et autorisations">
        <Card>
          <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
            <div><dt style={muted}>Identifiant</dt><dd className="font-mono">{v.def.id}</dd></div>
            <div><dt style={muted}>Mission</dt><dd>{v.def.summary.split(".")[0]}.</dd></div>
            <div><dt style={muted}>Autonomie</dt><dd>{AUTONOMY[v.def.autonomy]}</dd></div>
            <div><dt style={muted}>Statut d&apos;implémentation</dt><dd>{v.def.status}</dd></div>
            <div><dt style={muted}>Zones autorisées</dt><dd>{v.def.zones.map((z) => ZONE_LABEL[z]).join(" · ")}</dd></div>
            <div><dt style={muted}>Planifiable depuis le centre</dt><dd>{v.def.consumes.filter((c) => MANUAL_DISPATCH_STEPS.includes(c)).map((c) => STEP_LABEL[c]).join(", ") || "Aucune étape : elles se lancent depuis le module de l'agent"}</dd></div>
          </dl>
          <p className="mt-3 text-xs" style={muted}>L&apos;orchestrateur ne donne à cet agent aucune autorisation supplémentaire : il dépose seulement, dans la file existante, des étapes que le contrat de l&apos;agent prévoit déjà. {v.def.zones.includes("production") ? "L'étape « provision » (zone production) n'est jamais déposée par le centre de contrôle." : ""}</p>
        </Card>
      </Section>

      <Section id="contracts" title="Contrats de tâches et capacités">
        <div className="grid gap-3 sm:grid-cols-2">
          <Card><h3 className="text-sm font-semibold">Traite (consomme)</h3><ul className="mt-2 grid gap-1 text-sm">{v.def.consumes.map((c) => <li key={c}><span className="font-mono">{c}</span> — {STEP_LABEL[c]} <span style={muted}>({STEP_ZONE[c]})</span></li>)}</ul></Card>
          <Card><h3 className="text-sm font-semibold">Met en file à la fin (produit)</h3>{v.def.produces.length === 0 ? <p className="mt-2 text-sm" style={muted}>Aucune suite automatique : les relais sont humains.</p> : <ul className="mt-2 grid gap-1 text-sm">{v.def.produces.map((c) => <li key={c}><span className="font-mono">{c}</span> — {STEP_LABEL[c]}</li>)}</ul>}</Card>
        </div>
      </Section>

      <Section id="dependencies" title="Dépendances">
        <div className="grid gap-3 sm:grid-cols-2">
          <Card><h3 className="text-sm font-semibold">En amont</h3>{upstreamOf(agentId).length === 0 ? <p className="mt-2 text-sm" style={muted}>Point de départ du flux.</p> : <ul className="mt-2 grid gap-1 text-sm">{upstreamOf(agentId).map((e) => <li key={e.from}><Link className="underline" href={`/command-center/agents/${e.from}`}>{nameOf(e.from)}</Link> — <span className="chip chip-unknown">{e.kind === "automatic" ? "automatique" : "relais humain"}</span> <span style={muted}>{e.label}</span></li>)}</ul>}</Card>
          <Card><h3 className="text-sm font-semibold">En aval</h3>{downstreamOf(agentId).length === 0 ? <p className="mt-2 text-sm" style={muted}>Aucun agent en aval.</p> : <ul className="mt-2 grid gap-1 text-sm">{downstreamOf(agentId).map((e) => <li key={e.to}><Link className="underline" href={`/command-center/agents/${e.to}`}>{nameOf(e.to)}</Link> — <span className="chip chip-unknown">{e.kind === "automatic" ? "automatique" : "relais humain"}</span> <span style={muted}>{e.label}</span></li>)}</ul>}</Card>
        </div>
      </Section>

      <Section id="performance" title="Performance">
        <StatGrid>
          <Stat label="Tâches exécutées" value={st.total.done} /><Stat label="Échouées" value={st.total.failed} tone={st.total.failed > 0 ? "bad" : undefined} />
          <Stat label="Taux de réussite" value={fmtPct(v.successRate)} /><Stat label="Durée moyenne" value={fmtDuration(st.avgDurationMs)} />
          <Stat label="Tentatives tracées" value={st.total.attempts} /><Stat label="En file / en cours" value={`${st.queued} / ${st.running}`} note={st.held ? `${st.held} suspendue(s)` : undefined} />
          <Stat label="Attente humaine" value={st.needsHuman} /><Stat label="Bloquées en file" value={st.stuck} tone={st.stuck > 0 ? "warn" : undefined} />
        </StatGrid>
        <p className="text-xs" style={muted}>Fenêtre de santé (24 h) : {st.window.done} réussies · {st.window.retry} nouvelles tentatives · {st.window.failed} échecs · {st.window.expired} expirées · {st.window.needsHuman} attentes humaines.</p>
      </Section>

      <Section id="tasks" title="Tâches récentes" aside={<Link className="text-sm underline" href={`/command-center/tasks?agent=${agentId}`}>Toutes les tâches</Link>}>
        {tasks.length === 0 ? <Empty>Aucune tâche pour cet agent.</Empty> : (
          <div className="relative overflow-x-auto rounded-lg border" style={border}><table className={table}><tbody>
            {tasks.map((t) => <tr key={t.id} className="border-b last:border-0" style={border}><td className="p-3"><Link className="underline" href={`/command-center/tasks/${t.id}`}>{STEP_LABEL[t.step]}</Link></td><td className="p-3">{t.businessName ?? "—"}</td><td className="p-3"><TaskChip status={t.status} held={t.held} /></td><td className="p-3" style={muted}>{frDate(t.createdAt)}</td></tr>)}
          </tbody></table></div>
        )}
      </Section>

      <Section id="history" title="Historique des exécutions et erreurs">
        {runs.length === 0 ? <Empty>Aucune exécution tracée.</Empty> : (
          <div className="relative overflow-x-auto rounded-lg border" style={border}><table className={table}><thead><tr className="border-b text-xs uppercase" style={{ ...border, ...muted }}><th className="p-3">Début</th><th className="p-3">Étape</th><th className="p-3">Prospect</th><th className="p-3">Tentative</th><th className="p-3">Issue</th><th className="p-3">Durée</th><th className="p-3">Erreur</th></tr></thead><tbody>
            {runs.map((r) => <tr key={r.id} className="border-b align-top last:border-0" style={border}><td className="p-3">{frDate(r.startedAt)}</td><td className="p-3">{STEP_LABEL[r.step]}</td><td className="p-3">{r.businessName ?? "—"}</td><td className="p-3">{r.attempt}</td><td className="p-3">{r.outcome ?? "en cours"}</td><td className="p-3">{fmtDuration(r.durationMs)}</td><td className="p-3">{r.error ?? "—"}</td></tr>)}
          </tbody></table></div>
        )}
        {errors.length > 0 && <p className="text-xs" style={muted}>{errors.length} erreur(s) dans les 20 dernières exécutions : conservées, y compris si une tentative suivante a réussi.</p>}
      </Section>

      <Section id="incidents" title="Incidents liés">
        {incidents.length === 0 ? <Empty>Aucun incident pour cet agent.</Empty> : <ul className="grid gap-1 text-sm">{incidents.map((i) => <li key={i.id}><Link className="underline" href={`/command-center/monitoring/${i.id}`}>{i.code}</Link> — {i.title} <span style={muted}>({i.status})</span></li>)}</ul>}
      </Section>
    </div>
  );
}
