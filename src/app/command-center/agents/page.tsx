import Link from "next/link";
import { allowed, session } from "../data";
import { Denied, HealthChip, OperationalChip, PageHeader, border, fmtDuration, fmtPct, frDate, muted, table } from "../ui";

export default async function AgentsPage() {
  const s = await session();
  if (!allowed(s, "agents.view")) return <Denied permission="agents.view" role={s.me.role} />;
  const views = await s.read.agentViews();
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-6">
      <PageHeader title="Registre des agents">Huit agents. « État » = ce que fait l&apos;agent maintenant ; « Santé » = fiabilité observée sur les 24 dernières heures. Les deux se calculent séparément sur les tâches et tentatives réelles.</PageHeader>
      <div className="relative overflow-x-auto rounded-lg border" style={border}>
        <table className={table}>
          <thead><tr className="border-b text-xs uppercase" style={{ ...border, ...muted }}>
            <th className="p-3">Agent</th><th className="p-3">Autonomie</th><th className="p-3">État</th><th className="p-3">Santé</th><th className="p-3 text-right">Tâches exécutées</th><th className="p-3 text-right">Réussite</th><th className="p-3 text-right">Durée moy.</th><th className="p-3">Dernière activité</th><th className="p-3">Dernière erreur</th>
          </tr></thead>
          <tbody>
            {views.map((v) => (
              <tr key={v.def.id} className="border-b align-top last:border-0" style={border}>
                <td className="p-3"><Link href={`/command-center/agents/${v.def.id}`} className="font-medium underline-offset-2 hover:underline">{v.def.number}. {v.def.name}</Link><div className="text-xs" style={muted}>{v.def.id}</div></td>
                <td className="p-3">{v.def.autonomy}</td>
                <td className="p-3"><OperationalChip state={v.operational} /><div className="mt-1 text-xs" style={muted}>{v.stats.running} en cours · {v.stats.queued} en file{v.stats.held ? ` · ${v.stats.held} suspendue(s)` : ""}</div></td>
                <td className="p-3"><HealthChip state={v.health} /></td>
                <td className="p-3 text-right tabular-nums">{v.stats.total.done}</td>
                <td className="p-3 text-right tabular-nums">{fmtPct(v.successRate)}</td>
                <td className="p-3 text-right tabular-nums">{fmtDuration(v.stats.avgDurationMs)}</td>
                <td className="p-3">{v.stats.lastActivityAt ? frDate(v.stats.lastActivityAt) : "—"}</td>
                <td className="max-w-[16rem] truncate p-3" title={v.stats.lastError?.message}>{v.stats.lastError ? v.stats.lastError.message : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs" style={muted}>L&apos;orchestrateur n&apos;est pas un neuvième agent : il supervise ces huit agents sans exécuter leurs tâches ni élargir leurs autorisations.</p>
    </div>
  );
}
