import Link from "next/link";
import { SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { loadProspectingEnv } from "@/core/env";
import { resolveHosting } from "@/agents/demo-publisher/hosting";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { expireNow } from "./actions";
import { FILTERS, FILTER_LABEL, listDemos, statsOf, type Filter } from "./data";
import { PublicationChip, ReviewChip, ShareChip, VerdictChip, frDate } from "./ui";

export const dynamic = "force-dynamic";

export default async function PublisherPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const filter: Filter = (FILTERS as readonly string[]).includes(sp.filter ?? "") ? (sp.filter as Filter) : "";
  const q = (sp.q ?? "").slice(0, 80);
  const { db } = await getAppDb();
  const reader = asRole(db, "app_prospecting"); // lecture avec les seuls privilèges de la prospection
  const [all, rows] = await Promise.all([listDemos(reader, { q: "", filter: "" }), listDemos(reader, { q, filter })]);
  const stats = statsOf(all);
  const env = loadProspectingEnv(process.env);
  const hosting = resolveHosting({ enabled: env.PUBLISHER_HOSTING_ENABLED, providerId: env.PUBLISHER_HOSTING_PROVIDER ?? null });
  const metrics = [
    { label: "En attente de validation", value: stats.awaitingReview, note: "avis humain du Builder" },
    { label: "Validées", value: stats.validated, note: "avis humain positif" },
    { label: "Validées, à autoriser", value: stats.toAuthorize, note: "partage non autorisé" },
    { label: "Partage autorisé", value: stats.authorized, note: "autorisation en vigueur" },
    { label: "Exports actifs", value: stats.activeExports, note: "ZIP téléchargeables" },
    { label: "Expirées", value: stats.expired, note: "export ou autorisation" },
    { label: "Désactivées", value: stats.deactivated, note: "retirées par un humain" },
  ];
  const filtered = q !== "" || filter !== "";

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Publisher</h1>
          <p className="mt-1 max-w-2xl text-sm" style={{ color: "var(--muted)" }}>
            Démonstrations du Builder prêtes à être présentées. Un export ZIP n&apos;est possible qu&apos;après la validation humaine de la version
            <strong> et</strong> une autorisation de partage explicite (deux décisions distinctes). Rien n&apos;est hébergé : aucun domaine, aucun projet, aucun service payant.
          </p>
        </div>
        <form action={expireNow}>
          <button type="submit" className="rounded-md border px-4 py-2 text-sm font-medium" style={{ borderColor: "var(--line)" }}>Marquer les exports échus comme expirés</button>
        </form>
      </header>

      {sp.error && <p role="alert" className="rounded-md border border-rose-600/50 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">{sp.error}</p>}
      {sp.ok && <p role="status" className="rounded-md border border-emerald-600/40 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">{sp.ok}</p>}

      <p className="rounded-md border px-3 py-2 text-sm" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
        <strong>Hébergement distant : désactivé.</strong> <span style={{ color: "var(--muted)" }}>{hosting.reason} L&apos;export ZIP local est la seule voie de partage.</span>
      </p>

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
        <h2 id="list" className="sr-only">Démonstrations</h2>
        <form method="get" className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_auto] lg:items-end">
          <label className="grid gap-1 text-sm">
            Rechercher
            <input name="q" defaultValue={q} placeholder="Nom ou ville" className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }} />
          </label>
          <label className="grid gap-1 text-sm">
            Situation
            <select name="filter" defaultValue={filter} className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }}>
              {FILTERS.map((f) => <option key={f} value={f}>{FILTER_LABEL[f]}</option>)}
            </select>
          </label>
          <div className="flex items-center gap-3">
            <button type="submit" className="rounded-md border px-4 py-2 text-sm font-medium" style={{ borderColor: "var(--line)" }}>Filtrer</button>
            {filtered && <Link href="/publisher" className="text-sm underline" style={{ color: "var(--muted)" }}>Réinitialiser</Link>}
          </div>
        </form>

        {rows.length === 0 ? (
          <p className="rounded-lg border p-6 text-sm" style={{ borderColor: "var(--line)", color: "var(--muted)" }}>
            {filtered ? "Aucune démonstration ne correspond à ces filtres." : "Aucune démonstration. Elles apparaissent ici une fois générées par le Builder."}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border" style={{ borderColor: "var(--line)" }}>
            <table className="w-full min-w-[62rem] text-left text-sm">
              <thead style={{ background: "var(--surface)", color: "var(--muted)" }}>
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Entreprise</th>
                  <th scope="col" className="px-3 py-2 font-medium">Version</th>
                  <th scope="col" className="px-3 py-2 font-medium">Vérifications</th>
                  <th scope="col" className="px-3 py-2 font-medium">Validation humaine</th>
                  <th scope="col" className="px-3 py-2 font-medium">Autorisation de partage</th>
                  <th scope="col" className="px-3 py-2 font-medium">Export ZIP</th>
                  <th scope="col" className="px-3 py-2 font-medium">Dates</th>
                  <th scope="col" className="px-3 py-2 font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.buildId} className="border-t align-top" style={{ borderColor: "var(--line)" }}>
                    <td className="px-3 py-3">
                      <Link href={`/publisher/${r.buildId}`} className="font-medium underline-offset-2 hover:underline">{r.name}</Link>
                      <div className="text-xs" style={{ color: "var(--muted)" }}>{r.city ?? "ville inconnue"}, {SECTOR_LABEL_FR[r.sector as Sector] ?? r.sector}</div>
                    </td>
                    <td className="px-3 py-3 tabular-nums">v{r.version}</td>
                    <td className="px-3 py-3"><VerdictChip verdict={r.verdict} /></td>
                    <td className="px-3 py-3"><ReviewChip review={r.review} /></td>
                    <td className="px-3 py-3"><ShareChip state={r.share} />{r.share === "authorized" && r.shareExpiresAt && <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>jusqu&apos;au {frDate(r.shareExpiresAt)}</div>}</td>
                    <td className="px-3 py-3"><PublicationChip state={r.publication} />{r.exports > 0 && <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>{r.exports} export(s)</div>}</td>
                    <td className="px-3 py-3 text-xs tabular-nums" style={{ color: "var(--muted)" }}>
                      <div>créée {frDate(r.builtAt)}</div>
                      {r.publicationExpiresAt ? <div>export expire {frDate(r.publicationExpiresAt)}</div> : null}
                      {r.demoExpiresAt ? <div>démo expire {frDate(r.demoExpiresAt)}</div> : null}
                    </td>
                    <td className="px-3 py-3"><Link href={`/publisher/${r.buildId}`} className="text-sm underline underline-offset-2">Ouvrir</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs" style={{ color: "var(--muted)" }}>{rows.length} résultat(s). Dernière version de chaque entreprise.</p>
      </section>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
