import { approvalQueue } from "@/agents/agency-orchestrator/approvals";
import { can } from "@/agents/agency-orchestrator/policies";
import { ROLE_LABEL, type Permission } from "@/agents/agency-orchestrator/types";
import { bootstrap } from "./actions";
import { session } from "./data";
import { muted } from "./ui";
import { CcNav } from "./nav";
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
  const navItems = NAV.filter((n) => can(role, n.perm)).map((n) => ({ href: n.href, label: n.label, count: n.badge ? badges[n.badge] : 0 }));
  const safety = (
    <p className="rounded-[var(--radius-md)] border border-[var(--line)] bg-[var(--surface)] p-3 text-xs text-[var(--muted)]">
      Identité <strong>déclarée</strong> dans la base locale : ce n&apos;est pas une authentification. Ne pas exposer ce tableau de bord publiquement.
    </p>
  );
  return (
    <div className="grid gap-5 xl:grid-cols-[14.5rem_minmax(0,1fr)] xl:gap-8">
      <aside className="grid min-w-0 content-start gap-4 xl:sticky xl:top-6 xl:self-start" aria-label="Navigation du centre de contrôle">
        <div className="max-xl:hidden">
          <p className="text-sm font-semibold">Centre de contrôle</p>
          <p className="mt-1 text-sm">{s.me.displayName ?? "Identité non inscrite"}</p>
          <p className="text-xs" style={muted}>{role ? ROLE_LABEL[role] : "Aucun rôle"}</p>
        </div>
        <CcNav items={navItems} />
        <form action="/command-center/search" method="get" role="search" className="flex gap-2">
          <label className="sr-only" htmlFor="cc-q">Recherche globale</label>
          <input id="cc-q" name="q" type="search" placeholder="Rechercher…" minLength={2} maxLength={80} className="input" />
        </form>
        <div className="max-xl:hidden">{safety}</div>
      </aside>
      <div className="grid min-w-0 content-start gap-8 [&>*]:min-w-0">
        {s.me.bootstrapped ? children : (
          <div className="card card-pad">
            <h1 className="text-xl font-semibold">Initialiser le centre de contrôle</h1>
            <p className="mt-1 max-w-xl text-sm" style={muted}>Aucun membre n&apos;est inscrit. L&apos;humain déclaré dans la base devient <strong>super administrateur</strong> (une seule fois) ; les autres rôles s&apos;attribuent ensuite depuis « Équipe et droits ».</p>
            <form action={bootstrap} className="mt-4 flex flex-wrap gap-2">
              <label className="sr-only" htmlFor="bn">Nom affiché</label>
              <input id="bn" name="displayName" required minLength={2} maxLength={120} placeholder="Votre nom" className="input max-w-xs" />
              <SubmitButton variant="primary">Devenir super administrateur</SubmitButton>
            </form>
          </div>
        )}
        <div className="xl:hidden">{safety}</div>
      </div>
    </div>
  );
}
