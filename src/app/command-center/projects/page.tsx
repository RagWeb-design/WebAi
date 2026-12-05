import Link from "next/link";
import { OnboardingRepository } from "@/agents/client-onboarding/repository";
import { PROJECT_STATUSES, PROJECT_STATUS_LABEL, type ProjectStatus } from "@/agents/client-onboarding/types";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { allowed, session } from "../data";
import { Denied, Empty, PageHeader, Section, Stat, StatGrid, border, btn, field, frDate, money, muted, table } from "../ui";
import { SubmitButton } from "@/components/ui/submit-button";
import { DataTable } from "@/components/ui/data-table";

/** Vue d'ensemble des projets : lecture seule des projets d'onboarding. Aucune donnée dupliquée, chaque ligne renvoie au module d'origine. */
export default async function ProjectsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const s = await session();
  if (!allowed(s, "projects.view")) return <Denied permission="projects.view" role={s.me.role} />;
  const status = (PROJECT_STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as ProjectStatus) : undefined;
  const q = (sp.q ?? "").slice(0, 80).toLowerCase();
  const { db } = await getAppDb();
  const all = await new OnboardingRepository(asRole(db, "app_prospecting")).projects();
  const rows = all.filter((p) => (!status || p.status === status) && (!q || `${p.companyName} ${p.reference}`.toLowerCase().includes(q)));
  const open = all.filter((p) => !["delivered", "cancelled"].includes(p.status));
  const blocked = open.filter((p) => p.blockedReason !== null || p.tasksBlocked > 0);
  const showMoney = allowed(s, "finance.view");
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <PageHeader title="Projets">Projets d&apos;onboarding, de l&apos;acceptation commerciale à la livraison. Chaque ligne ouvre le module d&apos;origine, qui reste la source de vérité.</PageHeader>
      <StatGrid>
        <Stat label="Projets ouverts" value={open.length} note="ni livrés ni annulés" />
        <Stat label="Bloqués" value={blocked.length} tone={blocked.length > 0 ? "bad" : undefined} note="contrat dégradé ou tâche bloquée" />
        <Stat label="Validations en attente" value={open.reduce((n, p) => n + p.pendingValidations, 0)} note="le silence n'est jamais une validation" />
        <Stat label="Prêts pour la livraison" value={open.filter((p) => p.readyForDelivery).length} />
      </StatGrid>
      <form method="get" className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Filtres des projets">
        <label className="col-span-2 grid gap-1 text-sm"><span className="text-muted">Recherche</span><input name="q" defaultValue={sp.q ?? ""} className={field} style={border} /></label>
        <label className="grid gap-1 text-sm"><span className="text-muted">Statut</span><select name="status" defaultValue={status ?? ""} className={field} style={border}><option value="">Tous</option>{PROJECT_STATUSES.map((v) => <option key={v} value={v}>{PROJECT_STATUS_LABEL[v]}</option>)}</select></label>
        <div className="flex items-end"><SubmitButton variant="secondary">Filtrer</SubmitButton></div>
      </form>
      <Section id="list" title={`Projets (${rows.length})`}>
        {rows.length === 0 ? <Empty>Aucun projet ne correspond.</Empty> : (
          <DataTable><thead><tr><th className="p-3">Projet</th><th className="p-3">Statut</th><th className="p-3">Responsable</th><th className="p-3">Avancement</th><th className="p-3">Cible</th>{showMoney && <th className="p-3 text-right">Montant</th>}</tr></thead><tbody>
            {rows.map((p) => (
              <tr key={p.id} className="last:border-0">
                <td data-label="Projet" className="p-3"><Link className="underline" href={`/onboarding/${p.id}`}>{p.companyName}</Link><div className="text-xs text-muted">{p.reference}</div></td>
                <td data-label="Statut" className="p-3">{PROJECT_STATUS_LABEL[p.status]}{p.blockedReason && <div className="text-xs text-rose-700 dark:text-rose-300">{p.blockedReason}</div>}</td>
                <td data-label="Responsable" className="p-3">{p.managerName ?? "Non assigné"}</td>
                <td data-label="Avancement" className="p-3 text-xs">{p.tasksDone}/{p.tasksTotal} tâches{p.tasksBlocked > 0 ? ` · ${p.tasksBlocked} bloquée(s)` : ""}{p.infoMissing > 0 ? ` · ${p.infoMissing} info manquante(s)` : ""}</td>
                <td data-label="Cible" className="p-3">{p.targetDeliveryOn ? frDate(p.targetDeliveryOn) : "—"}</td>
                {showMoney && <td className="p-3 text-right tabular-nums">{money(p.total, p.currency)}</td>}
              </tr>
            ))}
          </tbody></DataTable>
        )}
      </Section>
    </div>
  );
}
