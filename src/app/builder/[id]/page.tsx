import Link from "next/link";
import { notFound } from "next/navigation";
import { SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { STAGES } from "@/agents/website-builder/engine";
import type { Check } from "@/agents/website-builder/validate";
import { STATUS_LABEL_FR as LEAD_STATUS_FR, type LeadStatus } from "@/core/status";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { reviewBuild, startBuild } from "../actions";
import { getBuild } from "../data";
import { ReviewChip, STATUS_FR, STATUS_ICON, Swatch, VerdictChip, frDate } from "../ui";

export const dynamic = "force-dynamic";

const WIDTHS = { mobile: 390, tablet: 768, desktop: 1280 } as const;
const DEVICE_FR = { mobile: "Mobile (390 px)", tablet: "Tablette (768 px)", desktop: "Ordinateur" } as const;
const CATEGORY_FR: Record<string, string> = {
  structure: "Structure", seo: "SEO de base", accessibility: "Accessibilité", links: "Liens", forms: "Formulaires", images: "Images", performance: "Performance", security: "Sécurité",
  truthfulness: "Véracité des informations", responsive: "Responsive", navigation: "Navigation", console: "Console et scripts", compilation: "Compilation",
};
const CATEGORY_ORDER = Object.keys(CATEGORY_FR);

function Block({ id, title, hint, children }: { id: string; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="grid min-w-0 gap-3">
      <div>
        <h2 id={id} className="text-lg font-semibold">{title}</h2>
        {hint && <p className="text-sm" style={{ color: "var(--muted)" }}>{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function CheckList({ checks }: { checks: Check[] }) {
  const byCat = new Map<string, Check[]>();
  for (const c of checks) byCat.set(c.category, [...(byCat.get(c.category) ?? []), c]);
  return (
    <div className="grid gap-3">
      {CATEGORY_ORDER.filter((c) => byCat.has(c)).map((cat) => {
        const list = byCat.get(cat)!;
        const bad = list.filter((c) => c.status !== "pass");
        return (
          <details key={cat} open={bad.length > 0} className="rounded-lg border px-4 py-2" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
            <summary className="cursor-pointer text-sm font-medium">
              {CATEGORY_FR[cat]}{" "}
              <span className="text-xs tabular-nums" style={{ color: "var(--muted)" }}>
                {list.length - bad.length}/{list.length} réussi(s){bad.length > 0 ? `, ${bad.length} à examiner` : ""}
              </span>
            </summary>
            <ul className="mt-2 grid gap-1.5 pb-2 text-sm">
              {list.slice().sort((a, b) => Number(a.status === "pass") - Number(b.status === "pass")).map((c, i) => (
                <li key={`${c.id}-${i}`} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-2">
                  <span aria-label={STATUS_FR[c.status]} className={`font-bold ${c.status === "fail" ? "text-rose-600" : c.status === "warn" ? "text-amber-600" : c.status === "pass" ? "text-emerald-600" : ""}`}>{STATUS_ICON[c.status]}</span>
                  <span className="min-w-0 break-words">{c.page ? <code className="mr-1 text-xs">{c.page}</code> : null}{c.detail}</span>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </div>
  );
}

export default async function BuildPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { db } = await getAppDb();
  const b = await getBuild(asRole(db, "app_prospecting"), id);
  if (!b) notFound();
  const device = sp.device === "mobile" || sp.device === "tablet" || sp.device === "desktop" ? sp.device : "desktop";
  const mode = sp.mode === "share" && b.review === "validated" ? "share" : "review";
  const v = b.validation;
  const cfg = b.config;
  const modeChecks = v ? v.modes[mode].checks : [];
  const shots = b.screenshots.filter((s) => s.mode === mode);
  const href = (over: Record<string, string>) => `/builder/${b.id}?${new URLSearchParams({ device, mode, ...over }).toString()}`;
  const demoLeft = b.expiresAt ? Math.max(0, Math.ceil((new Date(b.expiresAt).getTime() - Date.now()) / 86_400_000)) : null;

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-10">
      <div>
        <Link href="/builder" className="text-sm underline-offset-2 hover:underline" style={{ color: "var(--muted)" }}>Retour à la liste</Link>
        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-semibold">{b.business.name}</h1>
            <p className="mt-1 text-sm" style={{ color: "var(--muted)" }}>
              {b.business.city ?? "Ville inconnue"}, {SECTOR_LABEL_FR[b.business.sector as Sector] ?? b.business.sector}. Prospect : {LEAD_STATUS_FR[b.business.status as LeadStatus] ?? b.business.status}.
              Version {b.version} générée le {frDate(b.createdAt)}{b.durationMs ? ` en ${(b.durationMs / 1000).toFixed(1)} s` : ""}. Modèle {b.templateSlug}.
            </p>
          </div>
          <div className="flex flex-wrap gap-2"><VerdictChip verdict={b.verdict} /><ReviewChip review={b.review} />{b.partial && <span className="chip chip-needs_improvement">Dossier incomplet</span>}</div>
        </div>
      </div>

      {sp.error && <p role="alert" className="rounded-md border border-rose-600/50 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">{sp.error}</p>}
      {sp.ok && <p role="status" className="rounded-md border border-emerald-600/40 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">{sp.ok}</p>}

      <p className="rounded-lg border px-4 py-3 text-sm" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
        <strong>Démonstration locale non officielle.</strong> Aucune URL publique, aucun hébergement, aucun domaine : ce site n&apos;est pas celui de l&apos;entreprise.
        {demoLeft !== null && <> Elle expire dans {demoLeft} jour(s).</>} Valider ne publie ni ne partage rien ; le partage externe reste une décision humaine.
      </p>

      <section aria-labelledby="progress" className="grid gap-4 border-y py-6 md:grid-cols-[18rem_1fr]" style={{ borderColor: "var(--line)" }}>
        <div>
          <h2 id="progress" className="text-sm" style={{ color: "var(--muted)" }}>Progression de la génération</h2>
          <p className="mt-1 text-3xl font-semibold tabular-nums">{STAGES.length}<span className="text-lg" style={{ color: "var(--muted)" }}> / {STAGES.length} étapes</span></p>
          <div className="bar mt-2" role="img" aria-label={`${STAGES.length} étapes sur ${STAGES.length}`}><span style={{ width: "100%" }} /></div>
          {b.job && <p className="mt-2 text-xs" style={{ color: "var(--muted)" }}>Dernière tâche : {b.job.status} ({b.job.attempts}/{b.job.maxAttempts} tentative(s)){b.job.error ? ` : ${b.job.error}` : ""}</p>}
        </div>
        <ol className="grid min-w-0 gap-1.5 text-sm">
          {STAGES.map((s, i) => (
            <li key={s.id} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2">
              <span className="text-emerald-600" aria-hidden>✓</span>
              <span>{i + 1}. {s.label}</span>
            </li>
          ))}
        </ol>
      </section>

      <Block id="preview" title="Aperçu du site" hint="Prévisualisation locale dans un cadre isolé (aucun script d'un tiers, aucune requête externe).">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {(Object.keys(WIDTHS) as (keyof typeof WIDTHS)[]).map((d) => (
            <Link key={d} href={href({ device: d })} aria-current={device === d ? "true" : undefined} className="rounded-md border px-3 py-1.5" style={{ borderColor: device === d ? "var(--accent)" : "var(--line)", fontWeight: device === d ? 700 : 400 }}>{DEVICE_FR[d]}</Link>
          ))}
          <span className="mx-1" aria-hidden>|</span>
          <Link href={href({ mode: "review" })} aria-current={mode === "review" ? "true" : undefined} className="rounded-md border px-3 py-1.5" style={{ borderColor: mode === "review" ? "var(--accent)" : "var(--line)", fontWeight: mode === "review" ? 700 : 400 }}>Version interne</Link>
          {b.review === "validated" ? (
            <Link href={href({ mode: "share" })} aria-current={mode === "share" ? "true" : undefined} className="rounded-md border px-3 py-1.5" style={{ borderColor: mode === "share" ? "var(--accent)" : "var(--line)", fontWeight: mode === "share" ? 700 : 400 }}>Version partageable</Link>
          ) : (
            <span className="rounded-md border px-3 py-1.5 opacity-60" style={{ borderColor: "var(--line)" }} title="Disponible après validation humaine">Version partageable (après validation)</span>
          )}
          <a href={`/builder/preview/${b.id}/${mode}/index.html`} target="_blank" rel="noopener noreferrer" className="ml-auto underline underline-offset-2">Ouvrir seul</a>
        </div>
        <div className="overflow-x-auto rounded-lg border p-2" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
          <iframe
            title={`Aperçu de ${b.business.name} (${DEVICE_FR[device]}, version ${mode === "share" ? "partageable" : "interne"})`}
            src={`/builder/preview/${b.id}/${mode}/index.html`}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            loading="lazy"
            className="mx-auto block h-[640px] w-full rounded border bg-white"
            style={{ maxWidth: WIDTHS[device], borderColor: "var(--line)" }}
          />
        </div>
      </Block>

      {shots.length > 0 && (
        <Block id="shots" title="Captures d'écran" hint="Pages d'accueil rendues dans Chromium aux trois formats.">
          <ul className="grid gap-4 md:grid-cols-3">
            {(["mobile", "tablet", "desktop"] as const).map((d) => {
              const s = shots.find((x) => x.viewport === d);
              return s ? (
                <li key={d} className="min-w-0">
                  <p className="mb-1 text-sm font-medium">{DEVICE_FR[d]}</p>
                  <a href={`/builder/screenshot/${b.id}/${mode}/${d}`} target="_blank" rel="noopener noreferrer">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/builder/screenshot/${b.id}/${mode}/${d}`} alt={`Capture de la page d'accueil en format ${DEVICE_FR[d]}`} loading="lazy" className="max-h-80 w-full rounded border object-cover object-top" style={{ borderColor: "var(--line)" }} />
                  </a>
                </li>
              ) : null;
            })}
          </ul>
        </Block>
      )}

      <Block id="review" title="Avis humain" hint="Toute validation commerciale ou autorisation de partage externe est un acte humain.">
        <div className="rounded-lg border px-4 py-4" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
          <p className="text-sm">
            <ReviewChip review={b.review} /> {b.reviewedAt ? <>le {frDate(b.reviewedAt)}</> : null}
            {b.reviewNote && <span className="ml-2 break-words" style={{ color: "var(--muted)" }}>« {b.reviewNote} »</span>}
          </p>
          {b.isLatest ? (
            <form action={reviewBuild} className="mt-3 grid gap-3">
              <input type="hidden" name="buildId" value={b.id} />
              <label className="grid gap-1 text-sm">
                Note (facultative)
                <textarea name="note" maxLength={1000} rows={2} defaultValue="" className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }} />
              </label>
              <div className="flex flex-wrap gap-3">
                <button type="submit" name="decision" value="validated" disabled={b.verdict !== "passed" && b.verdict !== "passed_with_warnings"} className="rounded-md px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-45" style={{ background: "var(--accent)" }}>Marquer comme validée</button>
                <button type="submit" name="decision" value="needs_fix" className="rounded-md border px-4 py-2 text-sm font-medium" style={{ borderColor: "var(--line)" }}>Marquer à corriger</button>
              </div>
              {b.verdict !== "passed" && b.verdict !== "passed_with_warnings" && <p className="text-xs" style={{ color: "var(--muted)" }}>Validation impossible : la vérification automatique est {b.verdict === "failed" ? "en échec" : "partielle"}. Corrigez puis relancez la génération.</p>}
            </form>
          ) : <p className="mt-2 text-sm" style={{ color: "var(--muted)" }}>Ancienne version : seule la dernière version reçoit un avis.</p>}
          <form action={startBuild} className="mt-4 border-t pt-4" style={{ borderColor: "var(--line)" }}>
            <input type="hidden" name="businessId" value={b.businessId} />
            <input type="hidden" name="dossierId" value={b.dossierId} />
            <input type="hidden" name="force" value="1" />
            <input type="hidden" name="from" value={`/builder/${b.id}`} />
            <button type="submit" className="rounded-md border px-4 py-2 text-sm font-medium" style={{ borderColor: "var(--line)" }}>Relancer la génération (nouvelle version)</button>
            <p className="mt-2 text-xs" style={{ color: "var(--muted)" }}>Utilise le dernier dossier de recherche connu de ce prospect ; l&apos;historique est conservé et l&apos;avis précédent ne couvre pas la nouvelle version. <Link href={`/research/${b.dossierId}`} className="underline">Voir le dossier utilisé</Link>.</p>
          </form>
        </div>
      </Block>

      {v && (
        <Block id="report" title="Rapport de validation" hint={`${v.summary.pass} réussi(s), ${v.summary.warn} avertissement(s), ${v.summary.fail} échec(s), ${v.summary.skipped} non vérifié(s). Version ${mode === "share" ? "partageable" : "interne"} affichée ; les deux sont vérifiées.`}>
          {v.errors.length > 0 && (
            <div role="alert" className="rounded-lg border border-rose-600/50 px-4 py-3 text-sm">
              <strong>Erreurs détectées</strong>
              <ul className="mt-1 grid gap-1">{v.errors.slice(0, 12).map((e, i) => <li key={i} className="break-words">{e}</li>)}</ul>
            </div>
          )}
          {!v.browser.ok && <p className="rounded-lg border border-amber-600/50 px-4 py-3 text-sm">Validation dans le navigateur non effectuée : {v.browser.reason}</p>}
          <CheckList checks={modeChecks} />
          {v.metrics.length > 0 && (
            <div className="overflow-x-auto rounded-lg border" style={{ borderColor: "var(--line)" }}>
              <table className="w-full min-w-[34rem] text-left text-sm">
                <caption className="sr-only">Performance mesurée de l&apos;accueil</caption>
                <thead style={{ background: "var(--surface)", color: "var(--muted)" }}><tr>
                  <th scope="col" className="px-3 py-2 font-medium">Format</th><th scope="col" className="px-3 py-2 font-medium">DOM prêt</th><th scope="col" className="px-3 py-2 font-medium">Chargé</th>
                  <th scope="col" className="px-3 py-2 font-medium">1er affichage</th><th scope="col" className="px-3 py-2 font-medium">Décalage (CLS)</th><th scope="col" className="px-3 py-2 font-medium">Requêtes</th><th scope="col" className="px-3 py-2 font-medium">Poids</th>
                </tr></thead>
                <tbody>{v.metrics.map((m) => (
                  <tr key={m.viewport} className="border-t tabular-nums" style={{ borderColor: "var(--line)" }}>
                    <td className="px-3 py-2">{DEVICE_FR[m.viewport]}</td><td className="px-3 py-2">{m.domContentLoadedMs} ms</td><td className="px-3 py-2">{m.loadMs} ms</td>
                    <td className="px-3 py-2">{m.fcpMs === null ? "n/a" : `${m.fcpMs} ms`}</td><td className="px-3 py-2">{m.cls}</td><td className="px-3 py-2">{m.requests}</td><td className="px-3 py-2">{(m.transferredBytes / 1024).toFixed(1)} Ko</td>
                  </tr>))}</tbody>
              </table>
            </div>
          )}
        </Block>
      )}

      {v && (
        <Block id="content" title="Contenu : ce qui est affiché, omis ou à confirmer" hint="Seuls les faits confirmés du dossier sont écrits ; les hypothèses ne servent qu'à choisir le style.">
          <ul className="grid gap-1.5 rounded-lg border px-4 py-3 text-sm" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
            {v.notes.length === 0 && <li style={{ color: "var(--muted)" }}>Aucune omission notable.</li>}
            {v.notes.map((n, i) => <li key={i} className="break-words">{n}</li>)}
          </ul>
          {cfg && cfg.conflicts.length > 0 && (
            <div className="rounded-lg border px-4 py-3 text-sm" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
              <strong>Contradictions non publiées</strong>
              <ul className="mt-1 grid gap-1">{cfg.conflicts.map((c) => <li key={c.key} className="break-words">{c.label} : {c.values.map((x) => `« ${x} »`).join(" / ")}</li>)}</ul>
            </div>
          )}
        </Block>
      )}

      {cfg && (
        <Block id="design" title="Modèle et identité visuelle">
          <div className="rounded-lg border px-4 py-3 text-sm" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
            <p><strong>{b.templateSlug}</strong> v{b.templateVersion}. Pages : {cfg.pages.map((p) => p.navLabel).join(", ")}.</p>
            <ul className="mt-1 grid gap-1" style={{ color: "var(--muted)" }}>{cfg.meta.templateReasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
            <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
              <Swatch color={cfg.theme.primary} label="Principale" /><Swatch color={cfg.theme.accent} label="Accent" /><Swatch color={cfg.theme.soft} label="Fond doux" /><Swatch color={cfg.theme.ink} label="Texte" />
            </p>
            <ul className="mt-2 grid gap-1" style={{ color: "var(--muted)" }}>{cfg.theme.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
          </div>
        </Block>
      )}

      {v?.audit && (
        <Block id="audit" title="Comparaison avec le site actuel" hint="Rapport de l'Auditor : indicatif, jamais une promesse de résultat.">
          <div className="rounded-lg border px-4 py-3 text-sm" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
            <p>Site actuel : <strong>{v.audit.classification}</strong>{v.audit.overallScore !== null ? ` (${v.audit.overallScore}/100)` : ""}.</p>
            <ul className="mt-2 grid gap-1.5">{v.audit.addressed.map((a, i) => (
              <li key={i} className="break-words">{a.addressed === true ? "✓" : a.addressed === false ? "✕" : "–"} {a.finding} <span className="text-xs" style={{ color: "var(--muted)" }}>({a.by})</span></li>
            ))}</ul>
          </div>
        </Block>
      )}

      <Block id="history" title="Historique des versions" hint="Chaque génération crée une version immuable ; seul l'avis humain évolue.">
        <ul className="rounded-lg border px-4" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
          {b.history.map((h) => (
            <li key={h.id} className="flex flex-wrap items-center justify-between gap-3 border-t py-2 text-sm first:border-t-0" style={{ borderColor: "var(--line)" }}>
              <span className="tabular-nums">{h.id === b.id ? <strong>v{h.version} · {frDate(h.createdAt)} (affichée)</strong> : <Link href={`/builder/${h.id}`} className="underline underline-offset-2">v{h.version} · {frDate(h.createdAt)}</Link>} <span className="text-xs" style={{ color: "var(--muted)" }}>{h.template}</span></span>
              <span className="flex items-center gap-2"><VerdictChip verdict={h.verdict} /><ReviewChip review={h.review} /></span>
            </li>
          ))}
        </ul>
      </Block>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
