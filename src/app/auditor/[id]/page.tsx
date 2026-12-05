import Link from "next/link";
import { notFound } from "next/navigation";
import { SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { Avatar, PageHeader, ScoreRing } from "@/components/ui";
import type { PageEvidence } from "@/agents/website-auditor/evidence";
import { CLASSIFICATION_LABEL_FR, type Finding } from "@/agents/website-auditor/types";
import { STATUS_LABEL_FR, type LeadStatus } from "@/core/status";
import { getAppDb } from "@/db/app-db";
import { rerunAudit } from "../actions";
import { getAudit } from "../data";
import { CONFIDENCE_FR, CategoryBars, ClassChip, PriorityChip, SEVERITY_LABEL, SEVERITY_ORDER, SeverityChip, frDate } from "../ui";
import { SubmitButton } from "@/components/ui/submit-button";
import { Notice as UiNotice } from "@/components/ui/notice";
import { DataTable } from "@/components/ui/data-table";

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
      <PageHeader
        breadcrumbs={[{ label: "Auditor", href: "/auditor" }, { label: b.name }]}
        title={
          <span className="flex items-center gap-3">
            <Avatar name={b.name} size={44} />
            <span className="min-w-0">{b.name}</span>
          </span>
        }
        description={
          <>
            {b.city ?? "Ville inconnue"}, {SECTOR_LABEL_FR[b.sector as Sector] ?? b.sector} (confiance {Math.round(b.sectorConfidence * 100)} %)
            {b.phone ? `, ${b.phone}` : ""}. Statut du prospect : {STATUS_LABEL_FR[b.status as LeadStatus] ?? b.status}.
          </>
        }
        meta={
          <>
            <ClassChip value={a.classification} />
            <PriorityChip value={a.priority} />
          </>
        }
      />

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

      <nav aria-label="Sections du rapport" data-own-toc className="sticky top-14 z-20 -mx-4 overflow-x-auto border-b border-[var(--line)] bg-[var(--bg)]/95 px-4 py-2 backdrop-blur md:static md:mx-0 md:overflow-visible md:border-0 md:bg-transparent md:p-0 md:backdrop-blur-none">
        <div className="flex w-max gap-2 text-sm md:w-auto md:flex-wrap">
        {[
          { href: "#site", label: "Notes" },
          { href: "#priority", label: "Priorité" },
          { href: "#findings", label: `Problèmes (${a.findings.length})` },
          ...(evidence ? [{ href: "#evidence", label: "Preuves" }] : []),
          ...(limitations.length > 0 ? [{ href: "#limits", label: "Limites" }] : []),
          { href: "#history", label: "Historique" },
        ].map((l) => (
          <a key={l.href} href={l.href} className="inline-flex min-h-10 items-center whitespace-nowrap rounded-full border border-[var(--line-strong)] bg-[var(--surface)] px-3.5 font-medium hover:bg-[var(--surface-2)]">
            {l.label}
          </a>
        ))}
        </div>
      </nav>

      <section aria-labelledby="site" className="card card-pad grid gap-6 md:grid-cols-[16rem_1fr] md:gap-10">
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
              <div className="mt-2 flex items-center gap-4">
                <ScoreRing value={a.overall} size={96} label="Note globale" />
                <p className="text-sm" style={{ color: "var(--muted)" }}>
                  <span className="block text-xl font-bold tabular-nums text-[var(--fg)]">{a.overall} / 100</span>
                  {a.confidence ? CONFIDENCE_FR[a.confidence] : ""}. Grille {a.rubricVersion}.
                </p>
              </div>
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

      <section aria-labelledby="priority" className="card card-pad">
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
              <ul className="card divide-y divide-[var(--line)] overflow-hidden">
                {g.items.map((f: Finding) => (
                  <li key={f.id} className="grid gap-1.5 p-4 text-sm">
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
          <details className="card card-pad mt-2 text-sm">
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
        <section aria-labelledby="limits" className="card card-pad">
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
            <SubmitButton variant="secondary" pendingLabel="Analyse en cours…">
              Relancer l&apos;analyse
            </SubmitButton>
          </form>
        </div>
        <DataTable>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Résultat</th>
                <th scope="col">Note</th>
                <th scope="col">Priorité</th>
              </tr>
            </thead>
            <tbody>
              {a.history.map((h) => (
                <tr key={h.id}>
                  <td data-label="Date" className="tabular-nums">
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
                  <td data-label="Résultat">{h.classification ? <ClassChip value={h.classification} /> : "en cours"}</td>
                  <td data-label="Note" className="tabular-nums">{h.overall === null ? <span style={{ color: "var(--muted)" }}>non notée</span> : `${h.overall} / 100`}</td>
                  <td data-label="Priorité">{h.priority ? <PriorityChip value={h.priority} /> : ""}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
      </section>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
