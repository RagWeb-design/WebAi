import Link from "next/link";
import { SECTORS, SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { runPendingResearch } from "./actions";
import { SORTS, SORT_LABEL, getStats, listDossiers, type Filters, type Sort } from "./data";
import { CompletenessChip, ScoreBar, frDate } from "./ui";
import { SubmitButton } from "@/components/ui/submit-button";
import { Notice as UiNotice } from "@/components/ui/notice";
import { DataTable } from "@/components/ui/data-table";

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
          <SubmitButton variant="primary" disabled={stats.pending === 0}>
            {stats.pending === 0 ? "Aucune recherche en attente" : `Rechercher les ${Math.min(stats.pending, 5)} prochains prospects`}
          </SubmitButton>
        </form>
      </header>

      {sp.error && (
        <UiNotice tone="error">
          {sp.error}
        </UiNotice>
      )}
      {sp.ok && (
        <UiNotice tone="ok">
          {sp.ok}
        </UiNotice>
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
            <input name="q" defaultValue={filters.q} placeholder="Nom, ville ou site" className="input w-full min-w-0" />
          </label>
          <label className="grid gap-1 text-sm">
            Dossier
            <select name="status" defaultValue={filters.status} className="input w-full min-w-0">
              <option value="">Tous</option>
              <option value="complete">Complets</option>
              <option value="incomplete">Incomplets</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Secteur
            <select name="sector" defaultValue={filters.sector} className="input w-full min-w-0">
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
            <select name="sort" defaultValue={filters.sort} className="input w-full min-w-0">
              {SORTS.map((s) => (
                <option key={s} value={s}>
                  {SORT_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-3">
            <SubmitButton variant="secondary">
              Filtrer
            </SubmitButton>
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
          <DataTable>
              <thead>
                <tr>
                  <th scope="col">Entreprise</th>
                  <th scope="col">Dossier</th>
                  <th scope="col">Complétude</th>
                  <th scope="col">Confirmés</th>
                  <th scope="col">Hypothèses</th>
                  <th scope="col">Inconnus</th>
                  <th scope="col">Contradictions</th>
                  <th scope="col">Recherché le</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td data-label="Entreprise">
                      <Link href={`/research/${r.id}`} className="font-medium underline-offset-2 hover:underline">
                        {r.name}
                      </Link>
                      <div className="text-xs" style={{ color: "var(--muted)" }}>
                        {r.city ?? "ville inconnue"}, {SECTOR_LABEL_FR[r.sector as Sector] ?? r.sector}
                      </div>
                    </td>
                    <td data-label="Dossier">
                      <CompletenessChip status={r.status} />
                    </td>
                    <td data-label="Complétude" className="w-40">
                      <div className="mb-1 text-sm tabular-nums">
                        <strong>{r.completeness}</strong>
                        <span style={{ color: "var(--muted)" }}> / 100</span>
                      </div>
                      <ScoreBar score={r.completeness} label={`Complétude de ${r.name}`} />
                    </td>
                    <td data-label="Confirmés" className="tabular-nums">{r.confirmed}</td>
                    <td data-label="Hypothèses" className="tabular-nums">{r.inferred}</td>
                    <td data-label="Inconnus" className="tabular-nums">{r.unknown}</td>
                    <td data-label="Contradictions" className="tabular-nums">{r.conflicts > 0 ? <span className="chip chip-conflict">{r.conflicts}</span> : <span style={{ color: "var(--muted)" }}>0</span>}</td>
                    <td data-label="Recherché le" className="text-xs tabular-nums" style={{ color: "var(--muted)" }}>
                      {frDate(r.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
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
