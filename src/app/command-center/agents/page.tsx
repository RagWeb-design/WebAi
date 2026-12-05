import Link from "next/link";
import { allowed, session } from "../data";
import { Denied, HealthChip, OperationalChip, PageHeader, border, fmtDuration, fmtPct, frDate, muted, table } from "../ui";
import { DataTable } from "@/components/ui/data-table";

export default async function AgentsPage() {
  const s = await session();
  if (!allowed(s, "agents.view")) return <Denied permission="agents.view" role={s.me.role} />;
  const views = await s.read.agentViews();
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-6">
      <PageHeader title="Registre des agents">Huit agents. « État » = ce que fait l&apos;agent maintenant ; « Santé » = fiabilité observée sur les 24 dernières heures. Les deux se calculent séparément sur les tâches et tentatives réelles.</PageHeader>
      <DataTable>
          <thead><tr>
            <th className="p-3">Agent</th><th className="p-3">Autonomie</th><th className="p-3">État</th><th className="p-3">Santé</th><th className="p-3 text-right">Tâches exécutées</th><th className="p-3 text-right">Réussite</th><th className="p-3 text-right">Durée moy.</th><th className="p-3">Dernière activité</th><th className="p-3">Dernière erreur</th>
          </tr></thead>
          <tbody>
            {views.map((v) => (
              <tr key={v.def.id} className="last:border-0">
                <td data-label="Agent" className="p-3"><Link href={`/command-center/agents/${v.def.id}`} className="font-medium underline-offset-2 hover:underline">{v.def.number}. {v.def.name}</Link><div className="text-xs" style={muted}>{v.def.id}</div></td>
                <td data-label="Autonomie" className="p-3">{v.def.autonomy}</td>
                <td data-label="État" className="p-3"><OperationalChip state={v.operational} /><div className="mt-1 text-xs" style={muted}>{v.stats.running} en cours · {v.stats.queued} en file{v.stats.held ? ` · ${v.stats.held} suspendue(s)` : ""}</div></td>
                <td data-label="Santé" className="p-3"><HealthChip state={v.health} /></td>
                <td data-label="Tâches exécutées" className="p-3 text-right tabular-nums">{v.stats.total.done}</td>
                <td data-label="Réussite" className="p-3 text-right tabular-nums">{fmtPct(v.successRate)}</td>
                <td data-label="Durée moy." className="p-3 text-right tabular-nums">{fmtDuration(v.stats.avgDurationMs)}</td>
                <td data-label="Dernière activité" className="p-3">{v.stats.lastActivityAt ? frDate(v.stats.lastActivityAt) : "—"}</td>
                <td data-label="Dernière erreur" className="max-w-[16rem] truncate p-3" title={v.stats.lastError?.message}>{v.stats.lastError ? v.stats.lastError.message : "—"}</td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      <p className="text-xs" style={muted}>L&apos;orchestrateur n&apos;est pas un neuvième agent : il supervise ces huit agents sans exécuter leurs tâches ni élargir leurs autorisations.</p>
    </div>
  );
}
