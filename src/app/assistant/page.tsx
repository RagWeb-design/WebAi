import Link from "next/link";
import { cookies } from "next/headers";
import { ChevronRight, ListChecks, Mail, MessageCircle, Plus, SearchCheck, Hammer } from "lucide-react";
import { AGENTS } from "@/agents";
import { getAppDb } from "@/db/app-db";
import { loadActivity, loadJobs } from "@/app/home-data";
import { Badge } from "@/components/ui/badge";
import { Notice } from "@/components/ui/notice";
import { countryName, zoneOfCountry, ZONE_IDS, type ZoneSelection } from "@/workspace/zones";
import { frDate } from "../auditor/ui";
import { ZonePicker } from "./zone-picker";
import { Workspace } from "./workspace";

export const dynamic = "force-dynamic";
/** Les demandes de l'assistant lancent de vraies tâches (recherche, analyse…) : durée maximale d'une fonction Vercel. */
export const maxDuration = 300;

export const metadata = { title: "Assistant WebAI" };

async function block<T>(fn: () => Promise<T>): Promise<{ data: T } | { error: true }> {
  try { return { data: await fn() }; } catch { return { error: true }; }
}

function PanelCard({ title, icon, children, action }: { title: string; icon?: React.ReactNode; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section aria-label={title} className="card min-w-0 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">{icon}{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export default async function AssistantPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const jar = await cookies();
  const z = jar.get("webai_zone")?.value;
  const initialZone: ZoneSelection = z === "all" || (ZONE_IDS as readonly string[]).includes(z ?? "") ? (z as ZoneSelection) : "africa";
  const c = jar.get("webai_country")?.value?.toUpperCase();
  const initialCountry = c && countryName(c) && initialZone !== "all" && zoneOfCountry(c) === initialZone ? { code: c, name: countryName(c)! } : null;
  const contextId = /^[0-9a-f-]{36}$/i.test(sp.prospect ?? "") ? sp.prospect! : null;

  const { db } = await getAppDb();
  const [jobs, activity] = await Promise.all([block(() => loadJobs(db)), block(() => loadActivity(db, 5))]);
  const ready = AGENTS.filter((a) => a.status === "ready").length;

  const panel = (
    <>
      <PanelCard title="Mode de prospection"><ZonePicker /></PanelCard>

      <PanelCard title="Actions rapides">
        <ul className="grid gap-1">
          {[
            { href: "/prospector", label: "Nouvelle prospection", icon: Plus },
            { href: "/auditor", label: "Analyser des prospects", icon: SearchCheck },
            { href: "/outreach/whatsapp", label: "Liste WhatsApp (Afrique)", icon: MessageCircle },
            { href: "/outreach", label: "Brouillons de messages", icon: Mail },
            { href: "/builder", label: "Créer un site", icon: Hammer },
          ].map((a) => {
            const Icon = a.icon;
            return (
              <li key={a.href}>
                <Link href={a.href} className="flex min-h-11 items-center gap-3 rounded-[var(--radius-md)] px-2 text-sm font-medium hover:bg-[var(--surface-2)]">
                  <Icon size={16} aria-hidden className="text-[var(--primary-text)]" />
                  <span className="flex-1">{a.label}</span>
                  <ChevronRight size={16} aria-hidden className="text-[var(--muted)]" />
                </Link>
              </li>
            );
          })}
        </ul>
      </PanelCard>

      <PanelCard title="Tâches en cours" icon={<ListChecks size={16} aria-hidden />} action={<Link href="/command-center/tasks" className="text-xs font-medium text-[var(--primary-text)] hover:underline">Voir tout</Link>}>
        {"error" in jobs ? <Notice tone="warn">Données indisponibles pour le moment.</Notice> : jobs.data.queued + jobs.data.running === 0 ? (
          <p className="text-sm text-[var(--muted)]">Aucune tâche en attente ni en cours.{jobs.data.needsAttention > 0 && <> <Link href="/command-center/tasks" className="font-medium text-[var(--danger-text)] underline">{jobs.data.needsAttention} à examiner</Link>.</>}</p>
        ) : (
          <ul className="grid gap-2 text-sm">
            <li className="text-xs text-[var(--muted)]">{jobs.data.running} en cours, {jobs.data.queued} en attente</li>
            {jobs.data.active.map((j, i) => (
              <li key={i} className="flex items-center justify-between gap-2"><span className="min-w-0 truncate"><span className="font-medium">{j.step}</span>{j.business && <span className="text-[var(--muted)]"> · {j.business}</span>}</span><Badge tone={j.status === "En cours" ? "brand" : "neutral"}>{j.status}</Badge></li>
            ))}
          </ul>
        )}
      </PanelCard>

      <PanelCard title="Activités récentes">
        {"error" in activity ? <Notice tone="warn">Données indisponibles pour le moment.</Notice> : activity.data.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">Aucune activité enregistrée.</p>
        ) : (
          <ol className="grid gap-2.5">
            {activity.data.map((a, i) => (
              <li key={i} className="flex items-start justify-between gap-2 text-sm">
                <span className="min-w-0"><span className={a.known ? "font-medium" : "font-mono text-xs text-[var(--muted)]"}>{a.label}</span>{a.business && <span className="block truncate text-xs text-[var(--muted)]">{a.business}</span>}</span>
                <span className="shrink-0 text-[0.7rem] tabular-nums text-[var(--muted)]">{frDate(a.at)}</span>
              </li>
            ))}
          </ol>
        )}
      </PanelCard>

      <PanelCard title="Statut des agents" action={<Link href="/command-center/agents" className="text-xs font-medium text-[var(--primary-text)] hover:underline">Détail</Link>}>
        <p className="text-sm">{ready} agent(s) prêt(s) sur {AGENTS.length}.</p>
        <p className="mt-1 text-xs text-[var(--muted)]">Statut de développement des agents. Leur activité en direct est dans « Tâches en cours ».</p>
      </PanelCard>
    </>
  );

  return <Workspace initialZone={initialZone} initialCountry={initialCountry} initialContextBusinessId={contextId} panel={panel} />;
}
