import Link from "next/link";
import { approvalQueue } from "@/agents/agency-orchestrator/approvals";
import { WORKFLOW_ORDER, workflowEdges } from "@/agents/agency-orchestrator/dependencies";
import { AGENTS } from "@/agents";
import { allowed, session } from "../data";
import { Card, Denied, HealthChip, OperationalChip, PageHeader, border, muted } from "../ui";

const MODULE: Record<string, string> = {
  prospector: "/prospector", "website-auditor": "/auditor", "business-research": "/research", "website-builder": "/builder", "demo-publisher": "/publisher",
  outreach: "/outreach", "sales-manager": "/sales", "client-onboarding": "/onboarding",
};

export default async function WorkflowPage() {
  const s = await session();
  if (!allowed(s, "agents.view")) return <Denied permission="agents.view" role={s.me.role} />;
  const [views, queue, incidents] = await Promise.all([s.read.agentViews(), allowed(s, "approvals.view") ? approvalQueue(s.read.sql, { includeAmounts: false }) : Promise.resolve([]), s.read.incidents({ limit: 500 })]);
  const edges = workflowEdges();
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-6">
      <PageHeader title="Flux de travail">Du prospect au site livré. Les liens <strong>automatiques</strong> viennent des contrats des agents ; les <strong>relais humains</strong> passent par une décision et ne sont jamais déclenchés automatiquement. Cliquez une étape pour ouvrir son module.</PageHeader>
      <ol className="grid gap-3">
        {WORKFLOW_ORDER.map((id, i) => {
          const v = views.find((x) => x.def.id === id)!;
          const out = edges.filter((e) => e.from === id);
          const waiting = queue.filter((q) => q.agentId === id && q.actionable && !q.decision).length;
          const blocked = incidents.filter((x) => x.agentId === id && x.status !== "resolved").length;
          return (
            <li key={id}>
              <Card className="grid gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-semibold">{i + 1}. <Link href={MODULE[id]!} className="underline-offset-2 hover:underline">{AGENTS.find((a) => a.id === id)!.name}</Link></h2>
                  <div className="flex flex-wrap items-center gap-2"><OperationalChip state={v.operational} /><HealthChip state={v.health} /></div>
                </div>
                <p className="text-sm text-muted">{v.stats.running} en cours · {v.stats.queued} en attente · {v.stats.total.done} terminée(s) · {v.stats.total.failed} échouée(s){waiting ? ` · ${waiting} validation(s) humaine(s) en attente` : ""}{blocked ? ` · ${blocked} incident(s) ouvert(s)` : ""}</p>
                <div className="flex flex-wrap gap-3 text-sm">
                  <Link className="underline" href={MODULE[id]!}>Ouvrir le module</Link><Link className="underline" href={`/command-center/agents/${id}`}>Fiche de l&apos;agent</Link>
                  {blocked > 0 && <Link className="underline" href={`/command-center/monitoring?agent=${id}`}>Voir les incidents</Link>}
                </div>
                {out.length > 0 && (
                  <ul className="grid gap-1 border-t pt-2 text-sm border-line">
                    {out.map((e) => (
                      <li key={`${e.from}-${e.to}`} className="flex flex-wrap items-center gap-2">
                        <span aria-hidden>↓</span><span className={`chip ${e.kind === "automatic" ? "chip-good" : "chip-needs_improvement"}`}>{e.kind === "automatic" ? "Automatique (contrat)" : "Relais humain"}</span>
                        <span className="text-muted">{e.label}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
