import Link from "next/link";
import { notFound } from "next/navigation";
import { SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import type { ProfileSection } from "@/agents/business-research/dossier";
import { STATUS_LABEL_FR, type LeadStatus } from "@/core/status";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { refreshDossier } from "../actions";
import { getDossier } from "../data";
import { CompletenessChip, ConflictChip, ExternalLink, FactChip, ItemRow, ScoreBar, SelfChip, Swatch, frDate } from "../ui";

export const dynamic = "force-dynamic";

const STATE_FR = { confirmed: "Confirmé", conflicted: "Contredit", inferred: "Hypothèse", unknown: "Inconnu" } as const;
const SOURCE_STATUS_FR: Record<string, string> = {
  ok: "Lue", blocked_robots: "Interdite par robots.txt", blocked_destination: "Destination refusée", error: "Erreur", skipped: "Ignorée", not_html: "Pas une page web",
};
const EVIDENCE_FR: Record<string, string> = {
  structured_data: "Données structurées", official_text: "Texte du site", meta_tag: "Balise du site", published_link: "Lien publié", internal_record: "Fiche interne", directory_listing: "Annuaire", stylesheet: "Feuille de style",
};

function Block({ id, title, hint, children }: { id: string; title: string; hint?: string | null; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="grid min-w-0 gap-3">
      <div>
        <h2 id={id} className="text-lg font-semibold">
          {title}
        </h2>
        {hint && (
          <p className="text-sm" style={{ color: "var(--muted)" }}>
            {hint}
          </p>
        )}
      </div>
      {children}
    </section>
  );
}

function Items({ section, empty }: { section: ProfileSection; empty: string }) {
  if (section.items.length === 0)
    return (
      <p className="rounded-lg border p-4 text-sm" style={{ borderColor: "var(--line)", color: "var(--muted)" }}>
        {empty}
      </p>
    );
  return (
    <ul className="rounded-lg border px-4" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
      {section.items.map((it, i) => (
        <ItemRow key={`${it.label}-${i}`} item={it} />
      ))}
    </ul>
  );
}

export default async function DossierPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { db } = await getAppDb();
  const detail = await getDossier(asRole(db, "app_prospecting"), id);
  if (!detail) notFound();
  const b = detail.business;
  const d = detail.dossier;

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-10">
      <div>
        <Link href="/research" className="text-sm underline-offset-2 hover:underline" style={{ color: "var(--muted)" }}>
          Retour à la liste
        </Link>
        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-semibold">{b.name}</h1>
            <p className="mt-1 text-sm" style={{ color: "var(--muted)" }}>
              {b.city ?? "Ville inconnue"}, {SECTOR_LABEL_FR[b.sector as Sector] ?? b.sector}. Statut du prospect : {STATUS_LABEL_FR[b.status as LeadStatus] ?? b.status}. Recherché le {frDate(detail.createdAt)}.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <CompletenessChip status={detail.status} />
            <form action={refreshDossier}>
              <input type="hidden" name="businessId" value={b.id} />
              <input type="hidden" name="dossierId" value={detail.id} />
              <button
                type="submit"
                disabled={detail.pendingJob}
                className="rounded-md border px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-45"
                style={{ borderColor: "var(--line)" }}
              >
                {detail.pendingJob ? "Recherche en cours" : "Actualiser le dossier"}
              </button>
            </form>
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

      {!d ? (
        <p role="alert" className="rounded-lg border border-rose-600/50 p-4 text-sm text-rose-700 dark:text-rose-300">
          Ce dossier n&apos;est pas lisible : {detail.unreadable}. Il est conservé tel quel mais n&apos;est pas affiché ; actualisez-le pour en produire un nouveau.
        </p>
      ) : (
        <>
          <section aria-labelledby="completeness" className="grid gap-6 border-y py-6 md:grid-cols-[16rem_1fr]" style={{ borderColor: "var(--line)" }}>
            <div>
              <h2 id="completeness" className="text-sm" style={{ color: "var(--muted)" }}>
                Complétude du dossier
              </h2>
              <p className="mt-1 text-4xl font-semibold tabular-nums">
                {d.completeness.score}
                <span className="text-lg" style={{ color: "var(--muted)" }}> / 100</span>
              </p>
              <div className="mt-2">
                <ScoreBar score={d.completeness.score} label="Complétude" />
              </div>
              <p className="mt-2 text-xs" style={{ color: "var(--muted)" }}>
                Quantité d&apos;informations fiables, pas qualité de l&apos;entreprise. Formule {d.completeness.formula}.
              </p>
              {d.completeness.missing_core.length > 0 && (
                <p className="mt-2 text-sm">
                  <strong>Indispensable manquant :</strong> {d.completeness.missing_core.join(", ")}.
                </p>
              )}
            </div>
            <ul className="grid min-w-0 gap-x-8 gap-y-1 sm:grid-cols-2">
              {d.completeness.fields.map((f) => (
                <li key={f.id} className="flex items-center justify-between gap-3 border-b py-1.5 text-sm" style={{ borderColor: "var(--line)" }}>
                  <span className="min-w-0 truncate">
                    {f.label} <span className="text-xs" style={{ color: "var(--muted)" }}>({f.weight} pts)</span>
                  </span>
                  <span className={`chip ${f.state === "confirmed" ? "chip-confirmed" : f.state === "inferred" ? "chip-inferred" : f.state === "conflicted" ? "chip-conflict" : "chip-unknown"}`}>{STATE_FR[f.state]}</span>
                </li>
              ))}
            </ul>
          </section>

          <Block id="pres" title="Présentation commerciale" hint={d.profile.general_presentation.summary}>
            <Items section={d.profile.general_presentation} empty="Aucune information de présentation confirmée." />
            {d.profile.commercial_identity.items.length > 0 && <Items section={d.profile.commercial_identity} empty="" />}
          </Block>

          <Block id="offer" title="Produits et services" hint={d.profile.products_services.summary}>
            <Items section={d.profile.products_services} empty="Aucun produit ni service confirmé : il ne sera pas inventé." />
          </Block>

          <Block id="target" title="Cible" hint="Clientèle, besoins et arguments observés. Ce que le site affirme n'est pas vérifié.">
            <Items section={d.profile.target_clientele} empty="Clientèle cible non précisée dans les sources lues." />
          </Block>

          <Block id="brand" title="Identité de marque" hint={d.profile.apparent_positioning.summary}>
            <Items section={d.profile.visual_identity} empty="Aucune couleur ni logo observé." />
            {d.profile.apparent_positioning.items.length > 0 && <Items section={d.profile.apparent_positioning} empty="" />}
            {d.builder_output.visual_direction.colors.length > 0 && (
              <p className="flex flex-wrap items-center gap-2 text-sm">
                Palette :{" "}
                {d.builder_output.visual_direction.colors.map((c) => (
                  <span key={c} className="inline-flex items-center gap-1">
                    <Swatch color={c} /> <code>{c}</code>
                  </span>
                ))}
              </p>
            )}
          </Block>

          <Block id="digital" title="Présence numérique" hint={d.profile.digital_presence.summary}>
            <Items section={d.profile.digital_presence} empty="Aucune coordonnée ni présence en ligne confirmée." />
          </Block>

          <Block id="confirmed" title="Informations confirmées" hint="Chaque valeur est observée dans une source identifiée ; l'extrait qui la prouve est affiché.">
            <ul className="grid gap-2">
              {d.facts.filter((f) => f.status === "CONFIRMED").map((f) => (
                <li key={f.id} className="rounded-lg border px-3 py-2" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
                  <details>
                    <summary className="cursor-pointer text-sm">
                      <span className="font-medium">{f.key}</span> <span className="break-words">{f.value}</span>{" "}
                      <span className="text-xs tabular-nums" style={{ color: "var(--muted)" }}>
                        confiance {Math.round(f.confidence * 100)} %, {f.evidence.length} preuve(s)
                      </span>{" "}
                      {f.conflict && <ConflictChip />} {f.selfDeclared && <SelfChip />}
                    </summary>
                    <ul className="mt-2 grid gap-2 text-sm">
                      {f.evidence.map((e, i) => {
                        const s = d.sources.find((x) => x.ref === e.sourceRef);
                        return (
                          <li key={i} className="min-w-0 border-l-2 pl-3" style={{ borderColor: "var(--line)" }}>
                            <blockquote className="break-words">« {e.snippet} »</blockquote>
                            <p className="text-xs" style={{ color: "var(--muted)" }}>
                              {EVIDENCE_FR[e.evidenceType] ?? e.evidenceType} · source {e.sourceRef}
                              {s?.url ? <> · <ExternalLink href={s.url}>{s.url}</ExternalLink></> : " · fiche interne"} · confiance {Math.round(e.confidence * 100)} %
                            </p>
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                </li>
              ))}
              {d.facts.every((f) => f.status !== "CONFIRMED") && (
                <li className="rounded-lg border p-4 text-sm" style={{ borderColor: "var(--line)", color: "var(--muted)" }}>
                  Aucune information confirmée pour l&apos;instant.
                </li>
              )}
            </ul>
          </Block>

          <Block id="inferred" title="Hypothèses" hint="Déduites de faits observés, jamais présentées comme des certitudes (confiance plafonnée à 75 %).">
            {d.facts.filter((f) => f.status === "INFERRED").length === 0 ? (
              <p className="rounded-lg border p-4 text-sm" style={{ borderColor: "var(--line)", color: "var(--muted)" }}>Aucune hypothèse : les signaux sont insuffisants.</p>
            ) : (
              <ul className="rounded-lg border px-4" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
                {d.facts.filter((f) => f.status === "INFERRED").map((f) => (
                  <li key={f.id} className="grid gap-1 border-t py-3 first:border-t-0" style={{ borderColor: "var(--line)" }}>
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-medium">{f.key}</span> <FactChip status="INFERRED" />
                      <span className="text-xs tabular-nums" style={{ color: "var(--muted)" }}>confiance {Math.round(f.confidence * 100)} %</span>
                    </div>
                    <p className="break-words text-sm">{f.value}</p>
                    <p className="text-xs" style={{ color: "var(--muted)" }}>
                      Fondements : {f.basis.join(", ")}.{" "}
                      {typeof (f.valueJson as { rationale?: string } | null)?.rationale === "string" ? (f.valueJson as { rationale: string }).rationale : ""}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Block>

          <Block id="unknown" title="Informations inconnues" hint="Non trouvées ou non vérifiables : aucune valeur n'est inventée.">
            <Items section={d.profile.missing_information} empty="Aucune information manquante." />
          </Block>

          {d.conflicts.length > 0 && (
            <Block id="conflicts" title="Contradictions" hint="Les deux valeurs sont conservées avec leurs sources : à trancher avec l'entreprise.">
              <ul className="grid gap-3">
                {d.conflicts.map((c) => (
                  <li key={c.key} className="rounded-lg border px-4 py-3" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
                    <p className="text-sm font-medium">{c.label}</p>
                    <ul className="mt-1 grid gap-1 text-sm">
                      {c.values.map((v) => (
                        <li key={v.factId} className="break-words">
                          « {v.value} » <span className="text-xs" style={{ color: "var(--muted)" }}>sources {v.sources.join(", ")}, confiance {Math.round(v.confidence * 100)} %</span>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </Block>
          )}

          <Block id="opps" title="Opportunités commerciales" hint="Analyse de l'agence, à valider avant tout contact.">
            <Items section={d.profile.commercial_opportunities} empty="Aucune opportunité nette identifiée à ce stade." />
            <Items section={d.profile.observed_strengths} empty="Aucun point fort constaté avec certitude." />
          </Block>

          <Block id="builder" title="Recommandations pour le futur site" hint={d.profile.site_recommendations.summary}>
            <Items section={d.profile.site_recommendations} empty="" />
            <div className="rounded-lg border px-4 py-3 text-sm" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
              <p>
                <strong>Prêt pour le Website Builder :</strong> {d.builder_output.readiness.ready ? "oui" : "non"} (sortie v{d.builder_output.version}).
              </p>
              {d.builder_output.readiness.blocking.length > 0 && <p className="mt-1">Bloquant : {d.builder_output.readiness.blocking.join(", ")}.</p>}
              {d.builder_output.readiness.notes.map((n, i) => (
                <p key={i} className="mt-1 break-words" style={{ color: "var(--muted)" }}>{n}</p>
              ))}
              <p className="mt-2">
                Pages : {d.builder_output.recommended_pages.map((p) => p.title).join(", ")}. Appels à l&apos;action : {d.builder_output.calls_to_action.map((c) => c.label).join(", ")}.
              </p>
              <details className="mt-3">
                <summary className="cursor-pointer">Voir la sortie complète (JSON)</summary>
                <pre className="mt-2 max-h-96 overflow-auto rounded-md border p-3 text-xs" style={{ borderColor: "var(--line)" }}>{JSON.stringify(d.builder_output, null, 2)}</pre>
              </details>
            </div>
          </Block>

          <Block id="sources" title="Sources consultées" hint="Toutes les consultations passent par le client réseau sécurisé ; robots.txt est respecté.">
            {d.sources.length === 0 ? (
              <p className="rounded-lg border p-4 text-sm" style={{ borderColor: "var(--line)", color: "var(--muted)" }}>Aucune source exploitable.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border" style={{ borderColor: "var(--line)" }}>
                <table className="w-full min-w-[40rem] text-left text-sm">
                  <thead style={{ background: "var(--surface)", color: "var(--muted)" }}>
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">Réf.</th>
                      <th scope="col" className="px-3 py-2 font-medium">Source</th>
                      <th scope="col" className="px-3 py-2 font-medium">État</th>
                      <th scope="col" className="px-3 py-2 font-medium">Fiabilité</th>
                      <th scope="col" className="px-3 py-2 font-medium">Consultée le</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.sources.map((s) => (
                      <tr key={s.ref} className="border-t align-top" style={{ borderColor: "var(--line)" }}>
                        <td className="px-3 py-2">{s.ref}</td>
                        <td className="max-w-[22rem] break-words px-3 py-2">
                          {s.url ? <ExternalLink href={s.url}>{s.url}</ExternalLink> : s.title ?? "Fiche interne"}
                          {s.note && <div className="text-xs" style={{ color: "var(--muted)" }}>{s.note}</div>}
                        </td>
                        <td className="px-3 py-2">{SOURCE_STATUS_FR[s.status] ?? s.status}</td>
                        <td className="px-3 py-2 tabular-nums">{Math.round(s.reliability * 100)} %</td>
                        <td className="px-3 py-2 text-xs tabular-nums" style={{ color: "var(--muted)" }}>{frDate(s.fetchedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {(d.research.limitations.length > 0 || d.research.excluded_providers.length > 0 || d.research.restricted_excluded.length > 0) && (
              <ul className="grid gap-1 text-sm" style={{ color: "var(--muted)" }}>
                {d.research.limitations.map((l, i) => (
                  <li key={i} className="break-words">Limite : {l}</li>
                ))}
                {d.research.excluded_providers.map((e) => (
                  <li key={e.id} className="break-words">Fournisseur écarté « {e.id} » : {e.reason}</li>
                ))}
              </ul>
            )}
          </Block>
        </>
      )}

      <Block id="history" title="Historique" hint="Chaque actualisation crée un nouveau dossier ; les précédents sont conservés.">
        <ul className="rounded-lg border px-4" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
          {detail.history.map((h) => (
            <li key={h.id} className="flex flex-wrap items-center justify-between gap-3 border-t py-2 text-sm first:border-t-0" style={{ borderColor: "var(--line)" }}>
              <span className="tabular-nums">
                {h.id === detail.id ? <strong>{frDate(h.createdAt)} (affiché)</strong> : <Link href={`/research/${h.id}`} className="underline underline-offset-2">{frDate(h.createdAt)}</Link>}
              </span>
              <span className="flex items-center gap-2">
                <span className="tabular-nums">{h.completeness} / 100</span>
                <CompletenessChip status={h.status} />
              </span>
            </li>
          ))}
        </ul>
      </Block>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
