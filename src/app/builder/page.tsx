import Link from "next/link";
import { SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { runPendingBuilds, startBuild } from "./actions";
import { GEN_LABEL, SORTS, SORT_LABEL, getStats, listBuilds, type Filters, type GenState, type Sort } from "./data";
import { GenChip, ReviewChip, VerdictChip, frDate } from "./ui";
import { SubmitButton } from "@/components/ui/submit-button";
import { Notice as UiNotice } from "@/components/ui/notice";
import { DataTable } from "@/components/ui/data-table";

export const dynamic = "force-dynamic";

const STATES = Object.keys(GEN_LABEL) as GenState[];

export default async function BuilderPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const filters: Filters = {
    q: sp.q ?? "",
    state: STATES.includes(sp.state as GenState) ? (sp.state as GenState) : "",
    review: sp.review === "pending" || sp.review === "validated" || sp.review === "needs_fix" ? sp.review : "",
    sort: SORTS.includes(sp.sort as Sort) ? (sp.sort as Sort) : "priority",
  };
  const { db } = await getAppDb();
  const reader = asRole(db, "app_prospecting"); // lecture avec les seuls privilèges de la prospection
  const [stats, rows] = await Promise.all([getStats(reader), listBuilds(reader, filters)]);
  const filtered = filters.q !== "" || filters.state !== "" || filters.review !== "" || sp.sort !== undefined;
  const metrics = [
    { label: "À générer", value: stats.toGenerate, note: "dossier prêt, aucun site" },
    { label: "Sites générés", value: stats.built, note: "dernière version de chacun" },
    { label: "En attente d'avis", value: stats.awaitingReview, note: "à examiner par un humain" },
    { label: "Validées", value: stats.validated, note: "avis humain positif" },
    { label: "À corriger", value: stats.needsFix, note: "avis humain négatif" },
    { label: "Avec avertissements", value: stats.withProblems, note: "vérification partielle ou en échec" },
    { label: "En attente", value: stats.pending, note: "tâches de génération" },
    { label: "En échec", value: stats.failed, note: "tâches à examiner" },
  ];

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Builder</h1>
          <p className="mt-1 max-w-2xl text-sm" style={{ color: "var(--muted)" }}>
            Démonstrations générées à partir des dossiers de recherche : de vrais sites, vérifiés (mobile, tablette, ordinateur) et prévisualisés en local.
            Rien n&apos;est publié ni partagé : un humain valide chaque version, et seul un contenu confirmé est affiché.
          </p>
        </div>
        <form action={runPendingBuilds}>
          <SubmitButton variant="primary" disabled={stats.pending === 0}>
            {stats.pending === 0 ? "Aucune génération en attente" : `Générer les ${Math.min(stats.pending, 2)} prochains sites`}
          </SubmitButton>
        </form>
      </header>

      {sp.error && <UiNotice tone="error">{sp.error}</UiNotice>}
      {sp.ok && <UiNotice tone="ok">{sp.ok}</UiNotice>}

      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 border-y py-5 sm:grid-cols-4" style={{ borderColor: "var(--line)" }}>
        {metrics.map((m) => (
          <div key={m.label}>
            <dt className="text-sm" style={{ color: "var(--muted)" }}>{m.label}</dt>
            <dd className="mt-0.5 text-2xl font-semibold tabular-nums">{m.value}</dd>
            <dd className="text-xs" style={{ color: "var(--muted)" }}>{m.note}</dd>
          </div>
        ))}
      </dl>

      <section aria-labelledby="list">
        <h2 id="list" className="sr-only">Sites à générer</h2>
        <form method="get" className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,11rem)_minmax(0,12rem)_minmax(0,13rem)_auto] lg:items-end">
          <label className="grid gap-1 text-sm">
            Rechercher
            <input name="q" defaultValue={filters.q} placeholder="Nom ou ville" className="input w-full min-w-0" />
          </label>
          <label className="grid gap-1 text-sm">
            Génération
            <select name="state" defaultValue={filters.state} className="input w-full min-w-0">
              <option value="">Toutes</option>
              {STATES.map((s) => <option key={s} value={s}>{GEN_LABEL[s]}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Avis humain
            <select name="review" defaultValue={filters.review} className="input w-full min-w-0">
              <option value="">Tous</option>
              <option value="pending">En attente</option>
              <option value="validated">Validées</option>
              <option value="needs_fix">À corriger</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Trier par
            <select name="sort" defaultValue={filters.sort} className="input w-full min-w-0">
              {SORTS.map((s) => <option key={s} value={s}>{SORT_LABEL[s]}</option>)}
            </select>
          </label>
          <div className="flex items-center gap-3">
            <SubmitButton variant="secondary">Filtrer</SubmitButton>
            {filtered && <Link href="/builder" className="text-sm underline" style={{ color: "var(--muted)" }}>Réinitialiser</Link>}
          </div>
        </form>

        {rows.length === 0 ? (
          <p className="rounded-lg border p-6 text-sm" style={{ borderColor: "var(--line)", color: "var(--muted)" }}>
            {filtered ? "Aucun site ne correspond à ces filtres." : "Aucun dossier de recherche. Les sites se construisent à partir d'un dossier : lancez d'abord une recherche dans Research."}
          </p>
        ) : (
          <DataTable>
              <thead>
                <tr>
                  <th scope="col">Entreprise</th>
                  <th scope="col">Dossier</th>
                  <th scope="col">Génération</th>
                  <th scope="col">Vérifications</th>
                  <th scope="col">Avis humain</th>
                  <th scope="col">Modèle</th>
                  <th scope="col">Version</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.businessId}>
                    <td data-label="Entreprise">
                      {r.buildId ? <Link href={`/builder/${r.buildId}`} className="font-medium underline-offset-2 hover:underline">{r.name}</Link> : <span className="font-medium">{r.name}</span>}
                      <div className="text-xs" style={{ color: "var(--muted)" }}>{r.city ?? "ville inconnue"}, {SECTOR_LABEL_FR[r.sector as Sector] ?? r.sector}</div>
                    </td>
                    <td data-label="Dossier" className="tabular-nums">
                      <strong>{r.completeness}</strong><span style={{ color: "var(--muted)" }}> / 100</span>
                      <div className="text-xs" style={{ color: "var(--muted)" }}>{r.dossierStatus === "complete" ? "complet" : "incomplet"}</div>
                    </td>
                    <td data-label="Génération">
                      <GenChip state={r.state} />
                      {r.jobError && <div className="mt-1 max-w-[16rem] break-words text-xs" style={{ color: "var(--muted)" }}>{r.jobError}</div>}
                    </td>
                    <td data-label="Vérifications">{r.verdict ? <><VerdictChip verdict={r.verdict} />{r.partial && <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>dossier incomplet</div>}</> : <span style={{ color: "var(--muted)" }}>n/a</span>}</td>
                    <td data-label="Avis humain">{r.review ? <ReviewChip review={r.review} /> : <span style={{ color: "var(--muted)" }}>n/a</span>}</td>
                    <td data-label="Modèle" className="text-xs">{r.template ?? <span style={{ color: "var(--muted)" }}>n/a</span>}</td>
                    <td data-label="Version" className="text-xs tabular-nums" style={{ color: "var(--muted)" }}>{r.version ? `v${r.version}` : "n/a"}{r.builtAt ? <div>{frDate(r.builtAt)}</div> : null}</td>
                    <td data-label="Action">
                      {r.buildId ? (
                        <Link href={`/builder/${r.buildId}`} className="text-sm underline underline-offset-2">Ouvrir</Link>
                      ) : r.state === "queued" || r.state === "running" ? (
                        <span className="text-xs" style={{ color: "var(--muted)" }}>en file</span>
                      ) : (
                        <form action={startBuild}>
                          <input type="hidden" name="businessId" value={r.businessId} />
                          <input type="hidden" name="dossierId" value={r.dossierId} />
                          {r.state === "needs_human" && <input type="hidden" name="force" value="1" />}
                          <SubmitButton variant="secondary">
                            {r.state === "needs_human" ? "Forcer un squelette" : "Générer"}
                          </SubmitButton>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
        )}
        <p className="mt-2 text-xs" style={{ color: "var(--muted)" }}>{rows.length} résultat(s). {SORT_LABEL[filters.sort]}.</p>
      </section>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
