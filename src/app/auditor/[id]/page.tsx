import Link from "next/link";
import { notFound } from "next/navigation";
import { SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import type { PageEvidence } from "@/agents/website-auditor/evidence";
import { CLASSIFICATION_LABEL_FR, type Finding } from "@/agents/website-auditor/types";
import { STATUS_LABEL_FR, type LeadStatus } from "@/core/status";
import { getAppDb } from "@/db/app-db";
import { rerunAudit } from "../actions";
import { getAudit } from "../data";
import { CONFIDENCE_FR, CategoryBars, ClassChip, PriorityChip, SEVERITY_LABEL, SEVERITY_ORDER, SeverityChip, frDate } from "../ui";

export const dynamic = "force-dynamic";

const CATEGORY_FR: Record<string, string> = {
  design: "Design", mobile: "Mobile", performance: "Performance", seo: "SEO", trust: "Confiance", detection: "Accessibilité du site",
};

export default async function AuditPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { db } = await getAppDb();
  const a = await getAudit(db, id);
  if (!a) notFound();
  const b = a.business;
  const grouped = SEVERITY_ORDER.map((sev) => ({ sev, items: a.findings.filter((f) => f.severity === sev) })).filter((g) => g.items.length > 0);
  const limitations = a.technical.limitations ?? [];
  // Absent des audits antérieurs à la grille 1.1.0 : rien n'est affiché dans ce cas.
  const evidence = (a.technical["evidence"] ?? null) as PageEvidence | null;
  const shots = Object.fromEntries(a.screenshots.map((s) => [s.viewport, s]));

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-10">
      <div>
        <Link href="/auditor" className="text-sm underline-offset-2 hover:underline" style={{ color: "var(--muted)" }}>
          Retour à la liste
        </Link>
        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">{b.name}</h1>
            <p className="mt-1 text-sm" style={{ color: "var(--muted)" }}>
              {b.city ?? "Ville inconnue"}, {SECTOR_LABEL_FR[b.sector as Sector] ?? b.sector} (confiance {Math.round(b.sectorConfidence * 100)} %)
              {b.phone ? `, ${b.phone}` : ""}. Statut du prospect : {STATUS_LABEL_FR[b.status as LeadStatus] ?? b.status}.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <ClassChip value={a.classification} />
            <PriorityChip value={a.priority} />
          </div>
        </div>
      </div>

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

      <nav aria-label="Sections du rapport" className="-mt-4 flex flex-wrap gap-2 text-sm">
        {[
          { href: "#site", label: "Notes" },
          { href: "#priority", label: "Priorité" },
          { href: "#findings", label: `Problèmes (${a.findings.length})` },
          ...(evidence ? [{ href: "#evidence", label: "Preuves" }] : []),
          ...(limitations.length > 0 ? [{ href: "#limits", label: "Limites" }] : []),
          { href: "#history", label: "Historique" },
        ].map((l) => (
          <a key={l.href} href={l.href} className="inline-flex min-h-11 items-center rounded-md border px-3 font-medium" style={{ borderColor: "var(--line)" }}>
            {l.label}
          </a>
        ))}
      </nav>

      <section aria-labelledby="site" className="grid gap-6 border-y py-6 md:grid-cols-[16rem_1fr]" style={{ borderColor: "var(--line)" }}>
        <div>
          <h2 id="site" className="text-sm" style={{ color: "var(--muted)" }}>
            Note globale
          </h2>
          {a.overall === null ? (
            <>
              <p className="mt-1 text-3xl font-semibold">Non notée</p>
              <p className="mt-1 text-sm" style={{ color: "var(--muted)" }}>
                {CLASSIFICATION_LABEL_FR[a.classification]} : aucune note n&apos;est attribuée, ce qui ne signifie pas que le site soit mauvais.
              </p>
            </>
          ) : (
            <>
              <p className="mt-1 text-5xl font-semibold tabular-nums">
                {a.overall}
                <span className="text-xl font-normal" style={{ color: "var(--muted)" }}> / 100</span>
              </p>
              <p className="mt-1 text-sm" style={{ color: "var(--muted)" }}>
                {a.confidence ? CONFIDENCE_FR[a.confidence] : ""}. Grille {a.rubricVersion}.
              </p>
            </>
          )}
          <dl className="mt-5 grid gap-2 text-sm">
            <div>
              <dt style={{ color: "var(--muted)" }}>Adresse analysée</dt>
              <dd className="break-all">
                {a.url ? a.url : b.facebookUrl ? `Aucun site, page Facebook : ${b.facebookUrl}` : "Aucun site détecté dans nos sources"}
              </dd>
            </div>
            <div>
              <dt style={{ color: "var(--muted)" }}>Réponse du serveur</dt>
              <dd>
                {a.httpStatus ? `HTTP ${a.httpStatus}` : "aucune"}
                {a.https === null ? "" : a.https ? ", connexion sécurisée" : ", connexion non sécurisée"}
              </dd>
            </div>
            <div>
              <dt style={{ color: "var(--muted)" }}>Analyse du</dt>
              <dd>
                {frDate(a.fetchedAt)}
                {a.durationMs !== null ? ` (${Math.round(a.durationMs / 100) / 10} s)` : ""}
              </dd>
            </div>
          </dl>
        </div>
        <div>
          <h2 className="mb-3 text-sm" style={{ color: "var(--muted)" }}>
            Notes par catégorie
          </h2>
          {Object.keys(a.categories).length > 0 && a.overall !== null ? (
            <CategoryBars categories={a.categories} />
          ) : (
            <p className="text-sm" style={{ color: "var(--muted)" }}>
              Aucune catégorie évaluée pour cet audit.
            </p>
          )}
        </div>
      </section>

      <section aria-labelledby="priority">
        <h2 id="priority" className="text-lg font-semibold">
          Priorité commerciale
        </h2>
        <p className="mt-1 text-sm" style={{ color: "var(--muted)" }}>
          Indépendante de la note : elle croise les problèmes constatés et la possibilité de joindre l&apos;entreprise.
          {a.priorityScore !== null ? ` Score d'opportunité : ${a.priorityScore}/100.` : ""}
        </p>
        <ul className="mt-3 grid list-disc gap-1 pl-5 text-sm">
          {a.priorityReasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="shots">
        <h2 id="shots" className="text-lg font-semibold">
          Captures d&apos;écran
        </h2>
        {a.screenshots.length === 0 ? (
          <p className="mt-2 text-sm" style={{ color: "var(--muted)" }}>
            Aucune capture pour cet audit (pas de site, site inaccessible, ou navigateur indisponible).
          </p>
        ) : (
          <>
            <p className="mt-1 text-sm" style={{ color: "var(--muted)" }}>
              Rendu sans exécuter les scripts du site : une page qui dépend de JavaScript peut apparaître incomplète. À regarder avant tout contact.
            </p>
            <div className="mt-4 grid items-start gap-6 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
              {shots["mobile"] && (
                <figure>
                  <div className="max-h-[32rem] overflow-y-auto rounded-md border" style={{ borderColor: "var(--line)" }} tabIndex={0} aria-label="Aperçu mobile défilable">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/auditor/screenshot/${a.id}/mobile`} alt={`Aperçu mobile du site de ${b.name}`} className="block w-full" />
                  </div>
                  <figcaption className="mt-1 text-xs" style={{ color: "var(--muted)" }}>Téléphone (375 px)</figcaption>
                </figure>
              )}
              {shots["desktop"] && (
                <figure>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/auditor/screenshot/${a.id}/desktop`} alt={`Aperçu ordinateur du site de ${b.name}`} className="w-full rounded-md border" style={{ borderColor: "var(--line)" }} />
                  <figcaption className="mt-1 text-xs" style={{ color: "var(--muted)" }}>Ordinateur (1366 px)</figcaption>
                </figure>
              )}
            </div>
          </>
        )}
      </section>

      <section aria-labelledby="findings">
        <h2 id="findings" className="text-lg font-semibold">
          Problèmes détectés ({a.findings.length})
        </h2>
        {a.findings.length === 0 && (
          <p className="mt-2 text-sm" style={{ color: "var(--muted)" }}>
            Aucun problème détecté sur les éléments vérifiés.
          </p>
        )}
        <div className="mt-4 grid gap-8">
          {grouped.map((g) => (
            <div key={g.sev}>
              <h3 className="mb-2 text-sm font-medium">
                {SEVERITY_LABEL[g.sev]} ({g.items.length})
              </h3>
              <ul className="divide-y rounded-lg border" style={{ borderColor: "var(--line)" }}>
                {g.items.map((f: Finding) => (
                  <li key={f.id} className="grid gap-1.5 p-4 text-sm" style={{ borderColor: "var(--line)" }}>
                    <div className="flex flex-wrap items-center gap-2">
                      <SeverityChip value={f.severity} />
                      <span className="font-medium">{f.title}</span>
                      <span className="text-xs" style={{ color: "var(--muted)" }}>
                        {CATEGORY_FR[f.category] ?? f.category}, {CONFIDENCE_FR[f.confidence]}
                      </span>
                    </div>
                    <p>
                      <span style={{ color: "var(--muted)" }}>Constaté : </span>
                      {f.evidence}
                    </p>
                    <p>
                      <span style={{ color: "var(--muted)" }}>Recommandation : </span>
                      {f.recommendation}
                    </p>
                    {f.rootId && (
                      <p className="text-xs" style={{ color: "var(--muted)" }}>
                        Conséquence de : {a.findings.find((x) => x.id === f.rootId)?.title ?? f.rootId} (compté comme un seul problème).
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      {evidence && (
        <section aria-labelledby="evidence">
          <h2 id="evidence" className="text-lg font-semibold">
            Preuves relevées sur la page d&apos;accueil
          </h2>
          <details className="mt-2 rounded-lg border p-4 text-sm" style={{ borderColor: "var(--line)" }}>
            <summary className="cursor-pointer font-medium">Ce que l&apos;auditeur a réellement lu</summary>
            <dl className="mt-3 grid min-w-0 gap-2 break-words [&>*]:min-w-0">
              <div><dt className="text-xs" style={{ color: "var(--muted)" }}>Titre de la page</dt><dd>{evidence.title ?? "(aucun)"}</dd></div>
              <div>
                <dt className="text-xs" style={{ color: "var(--muted)" }}>Titres principaux (H1) : {evidence.h1Count}</dt>
                <dd>{evidence.h1.length > 0 ? evidence.h1.join(" | ") : "(aucun)"}</dd>
              </div>
              <div>
                <dt className="text-xs" style={{ color: "var(--muted)" }}>Plan des titres ({evidence.outlineTotal})</dt>
                <dd>{evidence.outline.length > 0 ? evidence.outline.map((h) => `H${h.level} ${h.text}`).join(" › ") : "(aucun)"}</dd>
              </div>
              <div><dt className="text-xs" style={{ color: "var(--muted)" }}>Début du texte ({evidence.wordCount} mots)</dt><dd>{evidence.textExcerpt || "(aucun texte)"}</dd></div>
              <div>
                <dt className="text-xs" style={{ color: "var(--muted)" }}>Rendu et empreinte du HTML reçu</dt>
                <dd>
                  {evidence.renderMode} (JavaScript non exécuté), SHA-256 <span className="break-all font-mono text-xs">{evidence.htmlSha256 ?? "inconnue"}</span>
                </dd>
              </div>
            </dl>
          </details>
        </section>
      )}

      {limitations.length > 0 && (
        <section aria-labelledby="limits">
          <h2 id="limits" className="text-lg font-semibold">
            Limites de l&apos;analyse
          </h2>
          <ul className="mt-2 grid list-disc gap-1 pl-5 text-sm">
            {limitations.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="history">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="history" className="text-lg font-semibold">
            Historique des analyses
          </h2>
          <form action={rerunAudit}>
            <input type="hidden" name="businessId" value={b.id} />
            <input type="hidden" name="auditId" value={a.id} />
            <button type="submit" className="rounded-md border px-3 py-1.5 text-sm" style={{ borderColor: "var(--line)" }}>
              Relancer l&apos;analyse
            </button>
          </form>
        </div>
        <div className="mt-3 overflow-x-auto rounded-lg border" style={{ borderColor: "var(--line)" }}>
          <table className="w-full min-w-[30rem] text-left text-sm">
            <thead style={{ background: "var(--surface)", color: "var(--muted)" }}>
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Date</th>
                <th scope="col" className="px-3 py-2 font-medium">Résultat</th>
                <th scope="col" className="px-3 py-2 font-medium">Note</th>
                <th scope="col" className="px-3 py-2 font-medium">Priorité</th>
              </tr>
            </thead>
            <tbody>
              {a.history.map((h) => (
                <tr key={h.id} className="border-t" style={{ borderColor: "var(--line)" }}>
                  <td className="px-3 py-2 tabular-nums">
                    {h.id === a.id ? (
                      <>
                        {frDate(h.fetchedAt)} <span className="text-xs" style={{ color: "var(--muted)" }}>(affichée)</span>
                      </>
                    ) : (
                      <Link href={`/auditor/${h.id}`} className="underline-offset-2 hover:underline">
                        {frDate(h.fetchedAt)}
                      </Link>
                    )}
                  </td>
                  <td className="px-3 py-2">{h.classification ? <ClassChip value={h.classification} /> : "en cours"}</td>
                  <td className="px-3 py-2 tabular-nums">{h.overall === null ? <span style={{ color: "var(--muted)" }}>non notée</span> : `${h.overall} / 100`}</td>
                  <td className="px-3 py-2">{h.priority ? <PriorityChip value={h.priority} /> : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
