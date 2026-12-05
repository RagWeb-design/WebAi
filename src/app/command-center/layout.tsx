import Link from "next/link";
import { approvalQueue } from "@/agents/agency-orchestrator/approvals";
import { can } from "@/agents/agency-orchestrator/policies";
import { ROLE_LABEL, type Permission } from "@/agents/agency-orchestrator/types";
import { bootstrap } from "./actions";
import { session } from "./data";
import { border, btn, field, muted } from "./ui";
import { SubmitButton } from "@/components/ui/submit-button";

export const dynamic = "force-dynamic";

const NAV: { href: string; label: string; perm: Permission; badge?: "approvals" | "incidents" | "notifications" }[] = [
  { href: "/command-center", label: "Tableau de bord", perm: "dashboard.view" },
  { href: "/command-center/agents", label: "Agents", perm: "agents.view" },
  { href: "/command-center/workflow", label: "Flux de travail", perm: "agents.view" },
  { href: "/command-center/approvals", label: "Validations", perm: "approvals.view", badge: "approvals" },
  { href: "/command-center/monitoring", label: "Incidents", perm: "incidents.view", badge: "incidents" },
  { href: "/command-center/tasks", label: "Tâches", perm: "tasks.view" },
  { href: "/command-center/projects", label: "Projets", perm: "projects.view" },
  { href: "/command-center/analytics", label: "Analyses", perm: "analytics.view" },
  { href: "/command-center/team", label: "Équipe et droits", perm: "team.view" },
  { href: "/command-center/notifications", label: "Notifications", perm: "notifications.view", badge: "notifications" },
];

export default async function CommandCenterLayout({ children }: { children: React.ReactNode }) {
  const s = await session();
  const role = s.me.role;
  const [queue, incidents, notifs] = await Promise.all([
    can(role, "approvals.view") ? approvalQueue(s.read.sql, { includeAmounts: false }) : Promise.resolve([]),
    can(role, "incidents.view") ? s.read.incidents({ limit: 500 }) : Promise.resolve([]),
    can(role, "notifications.view") ? s.read.notifications(s.me.userId, role, 100) : Promise.resolve([]),
  ]);
  const badges = {
    approvals: queue.filter((q) => q.actionable && !q.decision).length,
    incidents: incidents.filter((i) => i.status !== "resolved").length,
    notifications: notifs.filter((n) => !n.read).length,
  };
  return (
    <div className="relative left-1/2 grid w-[min(calc(100vw-2rem),80rem)] -translate-x-1/2 gap-6 lg:grid-cols-[14.5rem_minmax(0,1fr)]">
      <aside className="grid min-w-0 content-start gap-4 lg:sticky lg:top-4 lg:self-start" aria-label="Navigation du centre de contrôle">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide" style={muted}>Centre de contrôle</p>
          <p className="mt-1 text-sm">{s.me.displayName ?? "Identité non inscrite"}</p>
          <p className="text-xs" style={muted}>{role ? ROLE_LABEL[role] : "Aucun rôle"}</p>
        </div>
        <form action="/command-center/search" method="get" role="search" className="flex gap-2">
          <label className="sr-only" htmlFor="cc-q">Recherche globale</label>
          <input id="cc-q" name="q" type="search" placeholder="Rechercher…" minLength={2} maxLength={80} className={field} style={border} />
        </form>
        <nav className="flex gap-1 overflow-x-auto pb-1 lg:grid lg:overflow-visible" aria-label="Sections">
          {NAV.filter((n) => can(role, n.perm)).map((n) => {
            const count = n.badge ? badges[n.badge] : 0;
            return (
              <Link key={n.href} href={n.href} className="flex shrink-0 items-center justify-between gap-2 rounded-md px-3 py-1.5 text-sm hover:bg-black/5 dark:hover:bg-white/10">
                <span>{n.label}</span>
                {count > 0 && <span className="rounded-full px-2 text-xs font-semibold tabular-nums" style={{ background: "var(--accent)", color: "var(--surface)" }} aria-label={`${count} à traiter`}>{count}</span>}
              </Link>
            );
          })}
        </nav>
        <p className="rounded-md border p-2 text-xs" style={{ ...border, ...muted }}>
          Identité <strong>déclarée</strong> dans la base locale : ce n&apos;est pas une authentification. Ne pas exposer ce tableau de bord publiquement.
        </p>
      </aside>
      <div className="grid min-w-0 content-start gap-8 [&>*]:min-w-0">
        {s.me.bootstrapped ? children : (
          <div className="rounded-lg border p-5" style={border}>
            <h1 className="text-xl font-semibold">Initialiser le centre de contrôle</h1>
            <p className="mt-1 max-w-xl text-sm" style={muted}>Aucun membre n&apos;est inscrit. L&apos;humain déclaré dans la base devient <strong>super administrateur</strong> (une seule fois) ; les autres rôles s&apos;attribuent ensuite depuis « Équipe et droits ».</p>
            <form action={bootstrap} className="mt-4 flex flex-wrap gap-2">
              <label className="sr-only" htmlFor="bn">Nom affiché</label>
              <input id="bn" name="displayName" required minLength={2} maxLength={120} placeholder="Votre nom" className="input max-w-xs" />
              <SubmitButton variant="secondary">Devenir super administrateur</SubmitButton>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
