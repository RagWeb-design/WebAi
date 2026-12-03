import Link from "next/link";
import { SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { runPendingBuilds, startBuild } from "./actions";
import { GEN_LABEL, SORTS, SORT_LABEL, getStats, listBuilds, type Filters, type GenState, type Sort } from "./data";
import { GenChip, ReviewChip, VerdictChip, frDate } from "./ui";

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
          <button
            type="submit"
            disabled={stats.pending === 0}
            className="rounded-md px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-45"
            style={{ background: "var(--accent)" }}
          >
            {stats.pending === 0 ? "Aucune génération en attente" : `Générer les ${Math.min(stats.pending, 2)} prochains sites`}
          </button>
        </form>
      </header>

      {sp.error && <p role="alert" className="rounded-md border border-rose-600/50 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">{sp.error}</p>}
      {sp.ok && <p role="status" className="rounded-md border border-emerald-600/40 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">{sp.ok}</p>}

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
            <input name="q" defaultValue={filters.q} placeholder="Nom ou ville" className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }} />
          </label>
          <label className="grid gap-1 text-sm">
            Génération
            <select name="state" defaultValue={filters.state} className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }}>
              <option value="">Toutes</option>
              {STATES.map((s) => <option key={s} value={s}>{GEN_LABEL[s]}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Avis humain
            <select name="review" defaultValue={filters.review} className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }}>
              <option value="">Tous</option>
              <option value="pending">En attente</option>
              <option value="validated">Validées</option>
              <option value="needs_fix">À corriger</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Trier par
            <select name="sort" defaultValue={filters.sort} className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }}>
              {SORTS.map((s) => <option key={s} value={s}>{SORT_LABEL[s]}</option>)}
            </select>
          </label>
          <div className="flex items-center gap-3">
            <button type="submit" className="rounded-md border px-4 py-2 text-sm font-medium" style={{ borderColor: "var(--line)" }}>Filtrer</button>
            {filtered && <Link href="/builder" className="text-sm underline" style={{ color: "var(--muted)" }}>Réinitialiser</Link>}
          </div>
        </form>

        {rows.length === 0 ? (
          <p className="rounded-lg border p-6 text-sm" style={{ borderColor: "var(--line)", color: "var(--muted)" }}>
            {filtered ? "Aucun site ne correspond à ces filtres." : "Aucun dossier de recherche. Les sites se construisent à partir d'un dossier : lancez d'abord une recherche dans Research."}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border" style={{ borderColor: "var(--line)" }}>
            <table className="w-full min-w-[64rem] text-left text-sm">
              <thead style={{ background: "var(--surface)", color: "var(--muted)" }}>
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Entreprise</th>
                  <th scope="col" className="px-3 py-2 font-medium">Dossier</th>
                  <th scope="col" className="px-3 py-2 font-medium">Génération</th>
                  <th scope="col" className="px-3 py-2 font-medium">Vérifications</th>
                  <th scope="col" className="px-3 py-2 font-medium">Avis humain</th>
                  <th scope="col" className="px-3 py-2 font-medium">Modèle</th>
                  <th scope="col" className="px-3 py-2 font-medium">Version</th>
                  <th scope="col" className="px-3 py-2 font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.businessId} className="border-t align-top" style={{ borderColor: "var(--line)" }}>
                    <td className="px-3 py-3">
                      {r.buildId ? <Link href={`/builder/${r.buildId}`} className="font-medium underline-offset-2 hover:underline">{r.name}</Link> : <span className="font-medium">{r.name}</span>}
                      <div className="text-xs" style={{ color: "var(--muted)" }}>{r.city ?? "ville inconnue"}, {SECTOR_LABEL_FR[r.sector as Sector] ?? r.sector}</div>
                    </td>
                    <td className="px-3 py-3 tabular-nums">
                      <strong>{r.completeness}</strong><span style={{ color: "var(--muted)" }}> / 100</span>
                      <div className="text-xs" style={{ color: "var(--muted)" }}>{r.dossierStatus === "complete" ? "complet" : "incomplet"}</div>
                    </td>
                    <td className="px-3 py-3">
                      <GenChip state={r.state} />
                      {r.jobError && <div className="mt-1 max-w-[16rem] break-words text-xs" style={{ color: "var(--muted)" }}>{r.jobError}</div>}
                    </td>
                    <td className="px-3 py-3">{r.verdict ? <><VerdictChip verdict={r.verdict} />{r.partial && <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>dossier incomplet</div>}</> : <span style={{ color: "var(--muted)" }}>n/a</span>}</td>
                    <td className="px-3 py-3">{r.review ? <ReviewChip review={r.review} /> : <span style={{ color: "var(--muted)" }}>n/a</span>}</td>
                    <td className="px-3 py-3 text-xs">{r.template ?? <span style={{ color: "var(--muted)" }}>n/a</span>}</td>
                    <td className="px-3 py-3 text-xs tabular-nums" style={{ color: "var(--muted)" }}>{r.version ? `v${r.version}` : "n/a"}{r.builtAt ? <div>{frDate(r.builtAt)}</div> : null}</td>
                    <td className="px-3 py-3">
                      {r.buildId ? (
                        <Link href={`/builder/${r.buildId}`} className="text-sm underline underline-offset-2">Ouvrir</Link>
                      ) : r.state === "queued" || r.state === "running" ? (
                        <span className="text-xs" style={{ color: "var(--muted)" }}>en file</span>
                      ) : (
                        <form action={startBuild}>
                          <input type="hidden" name="businessId" value={r.businessId} />
                          <input type="hidden" name="dossierId" value={r.dossierId} />
                          {r.state === "needs_human" && <input type="hidden" name="force" value="1" />}
                          <button type="submit" className="rounded-md border px-3 py-1.5 text-sm font-medium" style={{ borderColor: "var(--line)" }}>
                            {r.state === "needs_human" ? "Forcer un squelette" : "Générer"}
                          </button>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs" style={{ color: "var(--muted)" }}>{rows.length} résultat(s). {SORT_LABEL[filters.sort]}.</p>
      </section>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
