import Link from "next/link";
import { CLASSIFICATION_LABEL_FR, PRIORITY_LABEL_FR, type Classification, type PriorityLevel } from "@/agents/website-auditor/types";
import { getAppDb } from "@/db/app-db";
import { runPendingAudits } from "./actions";
import { AuditList } from "./audit-list";
import { getStats, listAudits, type Filters } from "./data";
import { SubmitButton } from "@/components/ui/submit-button";
import { Notice as UiNotice } from "@/components/ui/notice";

export const dynamic = "force-dynamic";

const CLASSES = Object.keys(CLASSIFICATION_LABEL_FR) as Classification[];
const PRIOS = Object.keys(PRIORITY_LABEL_FR) as PriorityLevel[];

export default async function AuditorPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const filters: Filters = {
    q: sp.q ?? "",
    classification: CLASSES.includes(sp.classification as Classification) ? (sp.classification as Classification) : "",
    priority: PRIOS.includes(sp.priority as PriorityLevel) ? (sp.priority as PriorityLevel) : "",
  };
  const { db } = await getAppDb();
  const [stats, rows] = await Promise.all([getStats(db), listAudits(db, filters)]);
  const filtered = filters.q !== "" || filters.classification !== "" || filters.priority !== "";

  const metrics: { label: string; value: string; note: string }[] = [
    { label: "Prospects analysés", value: String(stats.analyzed), note: "dernier audit de chaque prospect" },
    { label: "Sites fonctionnels", value: String(stats.functional), note: "sites accessibles et notés" },
    { label: "Sites avec problèmes", value: String(stats.withProblems), note: "à améliorer ou très insuffisants" },
    { label: "Sans site", value: String(stats.noWebsite), note: "aucun site détecté" },
    { label: "Note moyenne", value: stats.averageScore === null ? "n/a" : `${stats.averageScore}`, note: "sur 100, sites notés seulement" },
    { label: "Priorité élevée", value: String(stats.highPriority), note: "élevée ou très élevée" },
    { label: "En attente", value: String(stats.pending), note: "tâches d'audit à traiter" },
    { label: "En échec", value: String(stats.failed), note: "tâches à examiner" },
  ];

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Auditor</h1>
          <p className="mt-1 max-w-2xl text-sm" style={{ color: "var(--muted)" }}>
            État de la présence en ligne de chaque prospect, avec preuves et recommandations. Un critère impossible à vérifier n&apos;est jamais compté comme un défaut.
          </p>
        </div>
        <form action={runPendingAudits}>
          <SubmitButton variant="primary" disabled={stats.pending === 0}>
            {stats.pending === 0 ? "Aucune analyse en attente" : `Analyser les ${Math.min(stats.pending, 5)} prochains sites`}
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
          Audits
        </h2>
        <form method="get" className="mb-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,13rem)_minmax(0,11rem)_auto] sm:items-end">
          <label className="grid gap-1 text-sm">
            Rechercher
            <input name="q" defaultValue={filters.q} placeholder="Nom, ville ou site" className="input w-full min-w-0" />
          </label>
          <label className="grid gap-1 text-sm">
            Classification
            <select name="classification" defaultValue={filters.classification} className="input w-full min-w-0">
              <option value="">Toutes</option>
              {CLASSES.map((c) => (
                <option key={c} value={c}>
                  {CLASSIFICATION_LABEL_FR[c]}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Priorité
            <select name="priority" defaultValue={filters.priority} className="input w-full min-w-0">
              <option value="">Toutes</option>
              {PRIOS.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABEL_FR[p]}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-3">
            <SubmitButton variant="secondary">
              Filtrer
            </SubmitButton>
            {filtered && (
              <Link href="/auditor" className="text-sm underline" style={{ color: "var(--muted)" }}>
                Réinitialiser
              </Link>
            )}
          </div>
        </form>

        {rows.length === 0 ? (
          <p className="rounded-lg border p-6 text-sm" style={{ borderColor: "var(--line)", color: "var(--muted)" }}>
            {filtered
              ? "Aucun audit ne correspond à ces filtres."
              : stats.pending > 0
                ? `Aucun audit terminé pour l'instant. ${stats.pending} tâche(s) d'audit attendent : lancez l'analyse ci-dessus.`
                : "Aucun audit. Les audits apparaissent ici dès que le Prospector a enregistré des prospects : lancez une recherche dans Prospector."}
          </p>
        ) : (
          <AuditList rows={rows} />
        )}
        <p className="mt-2 text-xs" style={{ color: "var(--muted)" }}>
          {rows.length} résultat(s), triés par priorité commerciale puis par note croissante.
        </p>
      </section>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
