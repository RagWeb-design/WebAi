import Link from "next/link";
import { ChevronRight, ListChecks, Search } from "lucide-react";
import { AGENTS } from "@/agents";
import { STATUS_LABEL_FR, type LeadStatus } from "@/core/status";
import { getAppDb } from "@/db/app-db";
import { Avatar, Badge, Card, Disclosure, EmptyState, LinkButton, Notice, PageHeader, ProspectLane, ScoreRing, Section, StatCard } from "@/components/ui";
import { getStats } from "./auditor/data";
import { ClassChip, frDate } from "./auditor/ui";
import { loadActivity, loadJobs, loadLane, loadRecentProspects } from "./home-data";

export const dynamic = "force-dynamic";

const AGENT_STATUS_FR = { planned: "Prévu", in_progress: "En cours", ready: "Prêt" } as const;
const ZONE_FR = { prospecting: "Prospection", preparation: "Préparation", production: "Production" } as const;

/** Charge un bloc : une panne d'un bloc n'empêche pas les autres de s'afficher, et elle est signalée. */
async function block<T>(fn: () => Promise<T>): Promise<{ data: T } | { error: true }> {
  try {
    return { data: await fn() };
  } catch {
    return { error: true };
  }
}
const Unavailable = () => <Notice tone="warn">Ces données ne sont pas disponibles pour le moment. Rechargez la page ; le reste du tableau de bord n&apos;est pas affecté.</Notice>;

export default async function HomePage() {
  const { db } = await getAppDb();
  const [lane, recent, activity, jobs, stats] = await Promise.all([
    block(() => loadLane(db)), block(() => loadRecentProspects(db)), block(() => loadActivity(db)), block(() => loadJobs(db)), block(() => getStats(db)),
  ]);

  return (
    <div className="grid min-w-0 gap-8 [&>*]:min-w-0">
      <PageHeader
        title="Tableau de bord"
        description="Votre agence en un coup d'œil : prospects, audits, tâches en cours et suivi commercial, calculés sur vos données."
        actions={
          <>
            <LinkButton href="/prospector" variant="primary"><Search size={16} aria-hidden />Lancer une recherche</LinkButton>
            <LinkButton href="/auditor"><ListChecks size={16} aria-hidden />Voir les audits</LinkButton>
          </>
        }
      />

      <Section id="overview" title="Vue d'ensemble">
        {"error" in stats ? <Unavailable /> : (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="Prospects analysés" value={stats.data.analyzed} note="dernier audit de chaque prospect" href="/auditor" />
            <StatCard label="Note moyenne" value={stats.data.averageScore === null ? "n/a" : `${stats.data.averageScore}/100`} note="sites notés seulement" href="/auditor" />
            <StatCard label="Priorité élevée" value={stats.data.highPriority} note="élevée ou très élevée" tone={stats.data.highPriority > 0 ? "warn" : undefined} href="/auditor?priority=high" />
            <StatCard label="Analyses en attente" value={stats.data.pending} note={stats.data.failed > 0 ? `${stats.data.failed} en échec à examiner` : "tâches d'audit à traiter"} tone={stats.data.failed > 0 ? "danger" : undefined} href="/auditor" />
          </div>
        )}
      </Section>

      <Section id="lane" title="Le couloir du prospect" hint="Nombre de prospects actuellement à chaque étape, de la détection à la livraison.">
        {"error" in lane ? <Unavailable /> : lane.data.total === 0 ? (
          <EmptyState title="Aucun prospect pour l'instant" action={<LinkButton href="/prospector" variant="primary">Lancer une recherche</LinkButton>}>
            Les prospects apparaissent ici dès que le Prospector en a enregistré.
          </EmptyState>
        ) : (
          <Card>
            <ProspectLane steps={lane.data.steps} />
            <p className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
              <span>{lane.data.total} prospect(s) au total{lane.data.outOfLane > 0 ? `, dont ${lane.data.outOfLane} hors couloir (refusés, en pause ou en erreur)` : ""}.</span>
              <Link href="/sales" className="inline-flex min-h-11 items-center font-medium text-[var(--primary-text)] hover:underline">Suivi commercial <ChevronRight size={14} aria-hidden /></Link>
            </p>
          </Card>
        )}
      </Section>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Section id="recent" title="Derniers prospects" actions={<LinkButton href="/prospector" variant="ghost" size="sm">Tous les prospects</LinkButton>}>
          {"error" in recent ? <Unavailable /> : recent.data.length === 0 ? (
            <EmptyState title="Aucun prospect enregistré">Lancez une recherche dans le Prospector pour commencer.</EmptyState>
          ) : (
            <ul className="grid gap-2">
              {recent.data.map((p) => (
                <li key={p.id} className="card relative flex min-w-0 items-center gap-3 p-3 transition-shadow hover:shadow-[var(--shadow-md)]">
                  <Avatar name={p.name} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">
                      <Link href={p.auditId ? `/auditor/${p.auditId}` : "/prospector"} className="after:absolute after:inset-0 after:content-['']">{p.name}</Link>
                    </p>
                    <p className="truncate text-xs text-[var(--muted)]">{p.city ?? "ville inconnue"} · {STATUS_LABEL_FR[p.status as LeadStatus] ?? p.status}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      {p.classification ? <ClassChip value={p.classification} /> : <Badge>Pas encore audité</Badge>}
                    </div>
                  </div>
                  {p.classification && <ScoreRing value={p.overall} size={46} />}
                  <ChevronRight size={18} aria-hidden className="shrink-0 text-[var(--muted)]" />
                </li>
              ))}
            </ul>
          )}
        </Section>

        <div className="grid content-start gap-8">
          <Section id="jobs" title="Tâches en cours">
            {"error" in jobs ? <Unavailable /> : jobs.data.queued + jobs.data.running === 0 ? (
              <Card className="text-sm text-[var(--muted)]">
                Aucune tâche en attente ni en cours.{jobs.data.needsAttention > 0 && <> <Link href="/command-center/tasks" className="font-medium text-[var(--danger-text)] underline">{jobs.data.needsAttention} à examiner</Link>.</>}
              </Card>
            ) : (
              <Card className="grid gap-3">
                <p className="text-sm"><strong>{jobs.data.running}</strong> en cours, <strong>{jobs.data.queued}</strong> en attente{jobs.data.needsAttention > 0 && <>, <Link href="/command-center/tasks" className="font-medium text-[var(--danger-text)] underline">{jobs.data.needsAttention} à examiner</Link></>}.</p>
                <ul className="grid gap-2 text-sm">
                  {jobs.data.active.map((j, i) => (
                    <li key={i} className="flex items-center justify-between gap-3 border-t border-[var(--line)] pt-2 first:border-0 first:pt-0">
                      <span className="min-w-0"><span className="font-medium">{j.step}</span>{j.business && <span className="text-[var(--muted)]"> · {j.business}</span>}</span>
                      <Badge tone={j.status === "En cours" ? "brand" : "neutral"}>{j.status}</Badge>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </Section>

          <Section id="activity" title="Dernières activités">
            {"error" in activity ? <Unavailable /> : activity.data.length === 0 ? (
              <Card className="text-sm text-[var(--muted)]">Aucune activité enregistrée pour l&apos;instant.</Card>
            ) : (
              <Card className="p-0 sm:p-0">
                <ol className="divide-y divide-[var(--line)]">
                  {activity.data.map((a, i) => (
                    <li key={i} className="flex items-start justify-between gap-3 px-4 py-3 text-sm">
                      <span className="min-w-0">
                        <span className={a.known ? "font-medium" : "font-mono text-xs text-[var(--muted)]"}>{a.label}</span>
                        {a.business && <span className="block truncate text-xs text-[var(--muted)]">{a.business}</span>}
                      </span>
                      <span className="shrink-0 text-xs tabular-nums text-[var(--muted)]">{frDate(a.at)}</span>
                    </li>
                  ))}
                </ol>
              </Card>
            )}
          </Section>
        </div>
      </div>

      <Disclosure summary="Les huit agents : zones et autonomie">
        <p className="mb-3 text-sm text-[var(--muted)]">
          La production n&apos;est jamais atteinte par la prospection : seul l&apos;agent 8 dispose d&apos;une zone de production, et uniquement après confirmation de l&apos;acompte.
        </p>
        <ol className="grid gap-3 sm:grid-cols-2">
          {AGENTS.map((a) => (
            <li key={a.id} className="rounded-[var(--radius-md)] border border-[var(--line)] p-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold">{a.number}. {a.name}</h3>
                <span className="text-xs text-[var(--primary-text)]">{AGENT_STATUS_FR[a.status]}</span>
              </div>
              <p className="mt-1 text-sm text-[var(--muted)]">{a.summary}</p>
              <p className="mt-2 text-xs text-[var(--muted)]">{a.zones.map((z) => ZONE_FR[z]).join(" · ")} · autonomie {a.autonomy}</p>
            </li>
          ))}
        </ol>
      </Disclosure>
    </div>
  );
}
