import Link from "next/link";
import { SECTORS, SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { runPendingResearch } from "./actions";
import { SORTS, SORT_LABEL, getStats, listDossiers, type Filters, type Sort } from "./data";
import { CompletenessChip, ScoreBar, frDate } from "./ui";

export const dynamic = "force-dynamic";

export default async function ResearchPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const filters: Filters = {
    q: sp.q ?? "",
    status: sp.status === "complete" || sp.status === "incomplete" ? sp.status : "",
    sector: SECTORS.includes(sp.sector as Sector) ? (sp.sector as string) : "",
    sort: SORTS.includes(sp.sort as Sort) ? (sp.sort as Sort) : "completeness_asc",
  };
  const { db } = await getAppDb();
  const reader = asRole(db, "app_prospecting"); // lecture avec les seuls privilèges de la prospection
  const [stats, rows] = await Promise.all([getStats(reader), listDossiers(reader, filters)]);
  const filtered = filters.q !== "" || filters.status !== "" || filters.sector !== "" || sp.sort !== undefined;

  const metrics: { label: string; value: string; note: string }[] = [
    { label: "Entreprises recherchées", value: String(stats.researched), note: "dernier dossier de chacune" },
    { label: "Dossiers complets", value: String(stats.complete), note: "prêts pour la démonstration" },
    { label: "Dossiers incomplets", value: String(stats.incomplete), note: "informations à compléter" },
    { label: "Complétude moyenne", value: stats.averageCompleteness === null ? "n/a" : `${stats.averageCompleteness} %`, note: "quantité d'informations fiables" },
    { label: "En attente", value: String(stats.pending), note: "tâches de recherche à traiter" },
    { label: "En échec", value: String(stats.failed), note: "tâches à examiner" },
    { label: "Avec contradictions", value: String(stats.withConflicts), note: "sources en désaccord" },
    { label: "Audités, sans dossier", value: String(stats.awaitingResearch), note: "pas encore recherchés" },
  ];

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Research</h1>
          <p className="mt-1 max-w-2xl text-sm" style={{ color: "var(--muted)" }}>
            Dossier de faits vérifiés pour chaque prospect. Chaque information est confirmée (avec sa preuve), supposée (avec ses fondements) ou inconnue : rien n&apos;est inventé.
            La complétude mesure la quantité d&apos;informations fiables, pas la qualité de l&apos;entreprise.
          </p>
        </div>
        <form action={runPendingResearch}>
          <button
            type="submit"
            disabled={stats.pending === 0}
            className="rounded-md px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-45"
            style={{ background: "var(--accent)" }}
          >
            {stats.pending === 0 ? "Aucune recherche en attente" : `Rechercher les ${Math.min(stats.pending, 5)} prochains prospects`}
          </button>
        </form>
      </header>

      {sp.error && (
        <p role="alert" className="rounded-md border border-rose-600/50 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">
          {sp.error}
        </p>
      )}
      {sp.ok && (
        <p role="status" className="rounded-md border border-emerald-600/40 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">
          {sp.ok}
        </p>
      )}

      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 border-y py-5 sm:grid-cols-4" style={{ borderColor: "var(--line)" }}>
        {metrics.map((m) => (
          <div key={m.label}>
            <dt className="text-sm" style={{ color: "var(--muted)" }}>
              {m.label}
            </dt>
            <dd className="mt-0.5 text-2xl font-semibold tabular-nums">{m.value}</dd>
            <dd className="text-xs" style={{ color: "var(--muted)" }}>
              {m.note}
            </dd>
          </div>
        ))}
      </dl>

      <section aria-labelledby="list">
        <h2 id="list" className="sr-only">
          Dossiers
        </h2>
        <form method="get" className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,10rem)_minmax(0,12rem)_minmax(0,14rem)_auto] lg:items-end">
          <label className="grid gap-1 text-sm">
            Rechercher
            <input name="q" defaultValue={filters.q} placeholder="Nom, ville ou site" className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }} />
          </label>
          <label className="grid gap-1 text-sm">
            Dossier
            <select name="status" defaultValue={filters.status} className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }}>
              <option value="">Tous</option>
              <option value="complete">Complets</option>
              <option value="incomplete">Incomplets</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Secteur
            <select name="sector" defaultValue={filters.sector} className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }}>
              <option value="">Tous</option>
              {SECTORS.map((s) => (
                <option key={s} value={s}>
                  {SECTOR_LABEL_FR[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Trier par
            <select name="sort" defaultValue={filters.sort} className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }}>
              {SORTS.map((s) => (
                <option key={s} value={s}>
                  {SORT_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-3">
            <button type="submit" className="rounded-md border px-4 py-2 text-sm font-medium" style={{ borderColor: "var(--line)" }}>
              Filtrer
            </button>
            {filtered && (
              <Link href="/research" className="text-sm underline" style={{ color: "var(--muted)" }}>
                Réinitialiser
              </Link>
            )}
          </div>
        </form>

        {rows.length === 0 ? (
          <p className="rounded-lg border p-6 text-sm" style={{ borderColor: "var(--line)", color: "var(--muted)" }}>
            {filtered
              ? "Aucun dossier ne correspond à ces filtres."
              : stats.pending > 0
                ? `Aucun dossier terminé pour l'instant. ${stats.pending} tâche(s) de recherche attendent : lancez la recherche ci-dessus.`
                : "Aucun dossier. Les recherches démarrent après l'audit d'un prospect : lancez d'abord une analyse dans Auditor."}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border" style={{ borderColor: "var(--line)" }}>
            <table className="w-full min-w-[60rem] text-left text-sm">
              <thead style={{ background: "var(--surface)", color: "var(--muted)" }}>
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Entreprise</th>
                  <th scope="col" className="px-3 py-2 font-medium">Dossier</th>
                  <th scope="col" className="px-3 py-2 font-medium">Complétude</th>
                  <th scope="col" className="px-3 py-2 font-medium">Confirmés</th>
                  <th scope="col" className="px-3 py-2 font-medium">Hypothèses</th>
                  <th scope="col" className="px-3 py-2 font-medium">Inconnus</th>
                  <th scope="col" className="px-3 py-2 font-medium">Contradictions</th>
                  <th scope="col" className="px-3 py-2 font-medium">Recherché le</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t align-top" style={{ borderColor: "var(--line)" }}>
                    <td className="px-3 py-3">
                      <Link href={`/research/${r.id}`} className="font-medium underline-offset-2 hover:underline">
                        {r.name}
                      </Link>
                      <div className="text-xs" style={{ color: "var(--muted)" }}>
                        {r.city ?? "ville inconnue"}, {SECTOR_LABEL_FR[r.sector as Sector] ?? r.sector}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <CompletenessChip status={r.status} />
                    </td>
                    <td className="w-40 px-3 py-3">
                      <div className="mb-1 text-sm tabular-nums">
                        <strong>{r.completeness}</strong>
                        <span style={{ color: "var(--muted)" }}> / 100</span>
                      </div>
                      <ScoreBar score={r.completeness} label={`Complétude de ${r.name}`} />
                    </td>
                    <td className="px-3 py-3 tabular-nums">{r.confirmed}</td>
                    <td className="px-3 py-3 tabular-nums">{r.inferred}</td>
                    <td className="px-3 py-3 tabular-nums">{r.unknown}</td>
                    <td className="px-3 py-3 tabular-nums">{r.conflicts > 0 ? <span className="chip chip-conflict">{r.conflicts}</span> : <span style={{ color: "var(--muted)" }}>0</span>}</td>
                    <td className="px-3 py-3 text-xs tabular-nums" style={{ color: "var(--muted)" }}>
                      {frDate(r.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs" style={{ color: "var(--muted)" }}>
          {rows.length} résultat(s). {SORT_LABEL[filters.sort]}.
        </p>
      </section>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
