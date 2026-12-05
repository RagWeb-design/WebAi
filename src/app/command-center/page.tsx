import Link from "next/link";
import { approvalQueue } from "@/agents/agency-orchestrator/approvals";
import { STEP_LABEL } from "@/agents/agency-orchestrator/types";
import type { JobStep } from "@/core/jobs";
import { runTick } from "./actions";
import { allowed, session } from "./data";
import { Bars, Card, Denied, Notice, PageHeader, Section, Stat, StatGrid, border, btn, fmtDuration, fmtPct, frDate, money, muted } from "./ui";
import { SubmitButton } from "@/components/ui/submit-button";

export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const s = await session();
  if (!s.me.bootstrapped) return null;
  if (!allowed(s, "dashboard.view")) return <Denied permission="dashboard.view" role={s.me.role} />;
  const showFinance = allowed(s, "finance.view");
  const [c, views, runs, activity, queue, fin] = await Promise.all([
    s.read.counts(), s.read.agentViews(), s.read.recentRuns(null, 8), s.read.activity(8),
    approvalQueue(s.read.sql, { includeAmounts: false }), showFinance ? s.read.finance() : Promise.resolve(null),
  ]);
  const done = views.reduce((n, v) => n + v.stats.total.done, 0), failed = views.reduce((n, v) => n + v.stats.total.failed, 0);
  const timed = views.filter((v) => v.stats.avgDurationMs !== null && v.stats.total.done > 0);
  const weight = timed.reduce((n, v) => n + v.stats.total.done, 0);
  const avgMs = weight === 0 ? null : Math.round(timed.reduce((n, v) => n + v.stats.avgDurationMs! * v.stats.total.done, 0) / weight);
  const pending = queue.filter((q) => q.actionable && !q.decision).length;
  const stuck = views.reduce((n, v) => n + v.stats.stuck, 0);
  const funnel = [
    { label: "Prospects", value: c.prospects }, { label: "Analysés", value: c.analysed }, { label: "Recherche terminée", value: c.researchDone }, { label: "Démonstrations créées", value: c.demosCreated },
    { label: "Démonstrations publiées", value: c.demosPublished }, { label: "Opportunités", value: c.opportunities }, { label: "Ventes gagnées", value: c.won },
  ];
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <PageHeader title="Centre de contrôle de l'agence" actions={allowed(s, "tasks.control") ? <form action={runTick}><input type="hidden" name="back" value="/command-center" /><SubmitButton variant="secondary">Lancer une passe de l&apos;orchestrateur</SubmitButton></form> : null}>
        Vue d&apos;ensemble réelle : chaque chiffre est calculé sur les données des modules, rien n&apos;est simulé. L&apos;orchestrateur supervise la file existante ; il n&apos;exécute aucun agent et n&apos;envoie, ne paie, ne déploie rien.
      </PageHeader>
      <Notice ok={sp.ok} error={sp.error} />

      <Section id="attention" title="À traiter maintenant" hint="Ce qui attend une décision ou une intervention humaine.">
        <StatGrid>
          <Stat label="Validations en attente" value={pending} href="/command-center/approvals" tone={pending > 0 ? "warn" : "good"} note="décisions humaines requises" />
          <Stat label="Incidents ouverts" value={c.incidentsOpen} href="/command-center/monitoring" tone={c.incidentsOpen > 0 ? "bad" : "good"} note="jamais masqués par un succès ultérieur" />
          <Stat label="Tâches bloquées en file" value={stuck} href="/command-center/tasks?status=queued" tone={stuck > 0 ? "warn" : "good"} note="sans démarrage depuis plus de 30 min" />
          <Stat label="Projets bloqués" value={c.projectsBlocked} href="/command-center/projects" tone={c.projectsBlocked > 0 ? "bad" : "good"} />
        </StatGrid>
      </Section>

      <Section id="general" title="Activité générale">
        <StatGrid>
          <Stat label="Prospects" value={c.prospects} /><Stat label="Prospects analysés" value={c.analysed} note="distincts, au moins un audit" />
          <Stat label="Audits réalisés" value={c.audits} note="re-audits inclus" /><Stat label="Business Research terminés" value={c.researchDone} note="dossiers complets, prospects distincts" />
          <Stat label="Démonstrations créées" value={c.demosCreated} /><Stat label="Démonstrations publiées" value={c.demosPublished} />
          <Stat label="Messages préparés" value={c.messages} note="hors versions remplacées" /><Stat label="Opportunités" value={c.opportunities} />
          <Stat label="Clients actifs" value={c.clientsActive} /><Stat label="Projets en cours" value={c.projectsOpen} /><Stat label="Sites livrés" value={c.delivered} />
        </StatGrid>
        <Card><h3 className="mb-2 text-sm font-semibold">Entonnoir (valeurs réelles)</h3><Bars rows={funnel} label="Entonnoir de l'agence" /></Card>
      </Section>

      <Section id="agents" title="Activité des agents" hint="L'état opérationnel (que fait l'agent) et la santé (est-il fiable) sont deux indicateurs distincts.">
        <StatGrid>
          <Stat label="Agents en cours de travail" value={views.filter((v) => v.operational === "working").length} />
          <Stat label="Agents disponibles" value={views.filter((v) => v.operational === "available").length} />
          <Stat label="Agents avec tâches en attente" value={views.filter((v) => v.operational === "waiting").length} />
          <Stat label="Agents en erreur (santé)" value={views.filter((v) => v.health === "failing").length} tone={views.some((v) => v.health === "failing") ? "bad" : "good"} note="échecs récents sur 24 h" />
          <Stat label="Tâches exécutées" value={done} note="terminées avec succès" />
          <Stat label="Taux de réussite" value={fmtPct(done + failed === 0 ? null : done / (done + failed))} note="réussies / (réussies + échouées)" />
          <Stat label="Temps moyen d'exécution" value={fmtDuration(avgMs)} note="tentatives réussies tracées" />
        </StatGrid>
        <Card>
          <h3 className="mb-2 text-sm font-semibold">Dernières activités</h3>
          {runs.length === 0 ? <p className="text-sm text-muted">Aucune exécution tracée pour l&apos;instant.</p> : (
            <ul className="grid gap-1 text-sm">
              {runs.map((r) => (
                <li key={r.id} className="flex flex-wrap justify-between gap-2"><span>{STEP_LABEL[r.step as JobStep]} · {r.businessName ?? "—"} · tentative {r.attempt}</span><span className="text-muted">{r.outcome ?? "en cours"} · {frDate(r.startedAt)}</span></li>
              ))}
            </ul>
          )}
        </Card>
      </Section>

      <Section id="commercial" title="Activité commerciale" hint="Les chiffres financiers viennent exclusivement des paiements confirmés par un humain dans Ventes.">
        <StatGrid>
          <Stat label="Opportunités ouvertes" value={c.opportunitiesOpen} /><Stat label="Devis préparés" value={c.quotes} /><Stat label="Devis acceptés" value={c.quotesAccepted} />
          <Stat label="Acomptes confirmés" value={c.depositsConfirmed} /><Stat label="Paiements confirmés" value={c.paymentsConfirmed} />
          <Stat label="Ventes gagnées" value={c.won} note="acompte confirmé" /><Stat label="Ventes perdues" value={c.lost} />
          {fin && (<>
            <Stat label="Chiffre d'affaires encaissé" value={fin.revenue.length ? fin.revenue.map((m) => money(m.amount, m.currency)).join(" · ") : "—"} note="paiements confirmés, par devise" />
            <Stat label="Solde restant dû" value={fin.remaining.length ? fin.remaining.map((m) => money(m.amount, m.currency)).join(" · ") : "—"} note="devis acceptés − confirmé" />
          </>)}
        </StatGrid>
        {!fin && <p className="text-xs text-muted">Les montants sont réservés aux rôles disposant du droit financier.</p>}
      </Section>

      <Section id="operational" title="Activité opérationnelle">
        <StatGrid>
          <Stat label="Projets en cours" value={c.projectsOpen} href="/command-center/projects" /><Stat label="Tâches en retard" value={c.tasksLate} tone={c.tasksLate > 0 ? "warn" : undefined} note="échéance dépassée" />
          <Stat label="Validations en attente" value={pending} href="/command-center/approvals" /><Stat label="Projets bloqués" value={c.projectsBlocked} tone={c.projectsBlocked > 0 ? "bad" : undefined} />
          <Stat label="Livraisons à préparer" value={c.deliveriesToPrepare} note="prêtes ou en ligne" /><Stat label="Incidents techniques" value={c.incidentsOpen} href="/command-center/monitoring" />
        </StatGrid>
      </Section>

      <Section id="history" title="Historique d'activité" hint="Actes humains et passes de l'orchestrateur (ajout seul).">
        {activity.length === 0 ? <Card><p className="text-sm text-muted">Aucune activité consignée.</p></Card> : (
          <Card><ul className="grid gap-1 text-sm">{activity.map((a, i) => <li key={i} className="flex flex-wrap justify-between gap-2"><span>{a.kind}</span><span className="text-muted">{frDate(a.at)}</span></li>)}</ul></Card>
        )}
        <p className="text-xs text-muted"><Link href="/command-center/agents" className="underline">Registre des agents</Link> · <Link href="/command-center/workflow" className="underline">Flux de travail</Link></p>
      </Section>
    </div>
  );
}
