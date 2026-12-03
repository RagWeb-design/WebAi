import Link from "next/link";
import { OnboardingRepository } from "@/agents/client-onboarding/repository";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { intake, scan } from "./actions";
import { PROJECT_STATUSES, PROJECT_STATUS_LABEL, SORTS, SORT_LABEL, applyFilters, dashboard, type Filters, type Sort } from "./data";
import { StatusChip, border, btn, field, frDate, money, muted } from "./ui";

export const dynamic = "force-dynamic";

export default async function OnboardingPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const filters: Filters = {
    q: (sp.q ?? "").slice(0, 80),
    status: (PROJECT_STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as Filters["status"]) : "",
    sort: (SORTS as readonly string[]).includes(sp.sort ?? "") ? (sp.sort as Sort) : "attention",
    open: sp.open === "1",
  };
  const { db } = await getAppDb();
  const repo = new OnboardingRepository(asRole(db, "app_prospecting")); // lecture avec les seuls privilèges de la prospection
  const [all, waiting, refusals] = await Promise.all([repo.projects(), repo.validatedHandoffsWithoutProject(50), repo.refusals(10)]);
  const rows = applyFilters(all, filters);
  const stats = dashboard(all, waiting.length);
  const filtered = filters.q !== "" || filters.status !== "" || filters.open || sp.sort !== undefined;
  const metrics = [
    { label: "Clients actifs", value: stats.active, note: "projets ni livrés ni annulés" },
    { label: "Nouveaux dossiers", value: stats.newDossiers, note: "dossiers commerciaux validés à accueillir" },
    { label: "Informations manquantes", value: stats.missingInfo, note: "projets avec une information obligatoire manquante" },
    { label: "Cahiers à valider", value: stats.specsPending, note: "validation humaine obligatoire avant développement" },
    { label: "En développement", value: stats.inDevelopment, note: "cahier validé" },
    { label: "Validations client en attente", value: stats.validationsPending, note: "le silence n'est jamais une validation" },
    { label: "Projets bloqués", value: stats.blocked, note: "contrat dégradé ou tâche bloquée" },
    { label: "Prêts pour la livraison", value: stats.readyForDelivery, note: "mis en production, solde et pièces à contrôler" },
    { label: "Livrés", value: stats.delivered, note: "procès-verbal signé" },
  ];

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Onboarding clients</h1>
          <p className="mt-1 max-w-2xl text-sm" style={muted}>
            De l&apos;acceptation commerciale à la livraison. L&apos;agent <strong>prépare</strong> (dossier client, collecte, cahier des charges en brouillon, plan, contrats d&apos;infrastructure, liste de tests) ;
            un humain valide, confirme et signe. Un projet n&apos;est ouvert que si le devis est accepté et l&apos;acompte de 50 % au moins <strong>confirmé par un humain</strong>.
            Aucun compte n&apos;est créé, aucun domaine acheté, aucun site déployé d&apos;ici.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <form action={intake}><button type="submit" className={btn} style={border}>Accueillir les nouveaux dossiers</button></form>
          <form action={scan}><button type="submit" className={btn} style={border}>Revérifier les projets actifs</button></form>
        </div>
      </header>

      {sp.error && <p role="alert" className="rounded-md border border-rose-600/50 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">{sp.error}</p>}
      {sp.ok && <p role="status" className="rounded-md border border-emerald-600/40 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">{sp.ok}</p>}

      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 border-y py-5 sm:grid-cols-3 lg:grid-cols-5" style={border}>
        {metrics.map((m) => (
          <div key={m.label} className="min-w-0">
            <dt className="text-sm" style={muted}>{m.label}</dt>
            <dd className="mt-0.5 text-xl font-semibold tabular-nums">{m.value}</dd>
            <dd className="text-xs" style={muted}>{m.note}</dd>
          </div>
        ))}
      </dl>

      {refusals.length > 0 && (
        <section aria-labelledby="refusals" className="grid gap-3">
          <div>
            <h2 id="refusals" className="text-lg font-semibold">Dossiers refusés à l&apos;entrée</h2>
            <p className="text-sm" style={muted}>Aucun projet n&apos;est ouvert tant que ces conditions ne sont pas réunies ; elles se corrigent dans « Ventes », jamais ici.</p>
          </div>
          <ul className="grid gap-2">
            {refusals.map((r) => (
              <li key={r.id} className="rounded-lg border px-3 py-2 text-sm" style={border}>
                <span className="text-xs" style={muted}>{frDate(r.createdAt)}</span>
                <ul className="mt-1 list-disc pl-5">{((r.data["reasons"] as string[] | undefined) ?? []).map((m) => <li key={m}>{m}</li>)}</ul>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="list">
        <h2 id="list" className="sr-only">Projets clients</h2>
        <form method="get" className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_minmax(0,12rem)_auto_auto] lg:items-end">
          <label className="grid gap-1 text-sm">Rechercher
            <input name="q" defaultValue={filters.q} placeholder="Entreprise ou référence" className={field} style={border} />
          </label>
          <label className="grid gap-1 text-sm">Étape
            <select name="status" defaultValue={filters.status} className={field} style={border}>
              <option value="">Toutes</option>
              {PROJECT_STATUSES.map((s) => <option key={s} value={s}>{PROJECT_STATUS_LABEL[s]}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">Trier par
            <select name="sort" defaultValue={filters.sort} className={field} style={border}>{SORTS.map((s) => <option key={s} value={s}>{SORT_LABEL[s]}</option>)}</select>
          </label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="open" value="1" defaultChecked={filters.open} /> En cours seulement</label>
          <div className="flex items-center gap-3">
            <button type="submit" className={btn} style={border}>Filtrer</button>
            {filtered && <Link href="/onboarding" className="text-sm underline" style={muted}>Réinitialiser</Link>}
          </div>
        </form>

        {rows.length === 0 ? (
          <p className="rounded-lg border p-6 text-sm" style={{ ...border, ...muted }}>
            {filtered ? "Aucun projet ne correspond à ces filtres." : "Aucun projet client. Ils naissent des dossiers commerciaux validés (devis accepté, acompte confirmé par un humain)."}
          </p>
        ) : (
          <div className="relative overflow-x-auto rounded-lg border" style={border}>
            <table className="w-full min-w-[60rem] text-left text-sm">
              <thead style={{ background: "var(--surface)", ...muted }}>
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Client</th>
                  <th scope="col" className="px-3 py-2 font-medium">Étape</th>
                  <th scope="col" className="px-3 py-2 font-medium">Informations</th>
                  <th scope="col" className="px-3 py-2 font-medium">Tâches</th>
                  <th scope="col" className="px-3 py-2 font-medium">Paiements confirmés</th>
                  <th scope="col" className="px-3 py-2 font-medium">Montant</th>
                  <th scope="col" className="px-3 py-2 font-medium">Dernier changement</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t align-top" style={border}>
                    <td className="px-3 py-3">
                      <Link href={`/onboarding/${r.id}`} className="font-medium underline-offset-2 hover:underline">{r.companyName}</Link>
                      <div className="text-xs" style={muted}>{r.reference}</div>
                      {r.blockedReason && <div className="mt-1 text-xs text-rose-700 dark:text-rose-300">Bloqué : {r.blockedReason}</div>}
                    </td>
                    <td className="px-3 py-3"><StatusChip status={r.status} /></td>
                    <td className="px-3 py-3 text-xs">{r.infoTotal - r.infoMissing - r.infoToVerify}/{r.infoTotal} vérifiées{r.infoMissing > 0 && <div className="text-rose-700 dark:text-rose-300">{r.infoMissing} manquante(s)</div>}</td>
                    <td className="px-3 py-3 text-xs">{r.tasksDone}/{r.tasksTotal} terminées{r.tasksBlocked > 0 && <div className="text-rose-700 dark:text-rose-300">{r.tasksBlocked} bloquée(s)</div>}</td>
                    <td className="px-3 py-3 text-xs">{r.fullyPaid ? "Solde confirmé" : r.depositConfirmed ? "Acompte confirmé" : "Acompte non confirmé"}</td>
                    <td className="px-3 py-3 tabular-nums">{money(r.total, r.currency)}</td>
                    <td className="px-3 py-3 text-xs">{frDate(r.statusChangedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs" style={muted}>{rows.length} résultat(s). {SORT_LABEL[filters.sort]}.</p>
      </section>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
