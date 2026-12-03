import Link from "next/link";
import { notFound } from "next/navigation";
import { SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { resolveHosting } from "@/agents/demo-publisher/hosting";
import { PublisherRepository, SCOPE_OF, type EventKind } from "@/agents/demo-publisher/repository";
import { effectiveState, evaluateGates, type RefusalCode } from "@/agents/demo-publisher/rules";
import { loadProspectingEnv } from "@/core/env";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { deactivate, grantShare, prepareExport, revokeShare } from "../actions";
import { PublicationChip, ReviewChip, ShareChip, VerdictChip, bytesFr, frDate } from "../ui";

export const dynamic = "force-dynamic";

const EVENT_FR: Record<EventKind, string> = {
  share_authorized: "Partage autorisé", share_revoked: "Autorisation révoquée", publication_created: "Export préparé", publication_refused: "Publication refusée",
  export_downloaded: "ZIP téléchargé", publication_deactivated: "Export désactivé", publication_expired: "Export expiré",
};
const ACTOR_FR = { human: "Humain", agent: "Agent", system: "Système" } as const;

/** Conditions obligatoires, dans l'ordre de lecture. */
const CONDITIONS: { code: RefusalCode; label: string }[] = [
  { code: "builder_running", label: "Le Website Builder a terminé" },
  { code: "build_not_verified", label: "Les vérifications automatiques ont réussi" },
  { code: "blocking_errors", label: "Aucune erreur bloquante" },
  { code: "not_validated", label: "Version validée par un humain" },
  { code: "superseded", label: "Dernière version" },
  { code: "share_unavailable", label: "Version partageable disponible" },
  { code: "demo_expired", label: "Démonstration non expirée" },
  { code: "prospect_stopped", label: "Prospect actif (pas d'opposition ni de refus)" },
  { code: "no_share_authorization", label: "Autorisation de partage explicite en vigueur" },
];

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

const field = "w-full min-w-0 rounded-md border bg-transparent px-2 py-2 text-sm";
const border = { borderColor: "var(--line)" } as const;

export default async function PublisherDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { db } = await getAppDb();
  const repo = new PublisherRepository(asRole(db, "app_prospecting"));
  const loaded = await repo.loadBuild(id);
  if (!loaded) notFound();
  const now = new Date();
  const env = loadProspectingEnv(process.env);
  const hosting = resolveHosting({ enabled: env.PUBLISHER_HOSTING_ENABLED, providerId: env.PUBLISHER_HOSTING_PROVIDER ?? null });
  const [share, shares, pubs, events] = await Promise.all([repo.activeShare(id, SCOPE_OF.zip), repo.shares(id), repo.publications(id), repo.events(id)]);
  const gates = evaluateGates({
    channel: "zip", now, prospectStatus: loaded.business.status,
    build: {
      verdict: loaded.build.verdict, reviewStatus: loaded.build.reviewStatus, reviewedBy: loaded.build.reviewedBy, isLatest: loaded.isLatest, validationErrors: loaded.build.validationErrors,
      shareVerdict: loaded.build.shareVerdict, hasShareFiles: loaded.build.files.some((f) => f.mode === "share" && f.path === "index.html"),
    },
    builderRunning: loaded.builderRunning, config: loaded.config, share: share ? { id: share.id, status: share.status, expiresAt: share.expiresAt } : null, hosting: { enabled: false, providerConfigured: false },
  });
  const failed = new Map(gates.refusals.map((r) => [r.code, r.message]));
  const canGrant = loaded.build.reviewStatus === "validated" && loaded.isLatest && (loaded.build.verdict === "passed" || loaded.build.verdict === "passed_with_warnings") && !(share && new Date(share.expiresAt) > now);
  const shareActive = share && new Date(share.expiresAt) > now ? share : null;
  const states = pubs.map((p) => ({ p, state: effectiveState(p, { isLatest: loaded.isLatest, now }) }));
  const hasActive = states.some((s) => s.state === "active");
  const latestShare = shares[0] ?? null;

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <nav aria-label="Fil d'Ariane" className="text-sm"><Link href="/publisher" className="underline" style={{ color: "var(--muted)" }}>← Publisher</Link></nav>
      <header className="grid gap-2">
        <h1 className="text-2xl font-semibold">{loaded.build.siteName}</h1>
        <p className="text-sm" style={{ color: "var(--muted)" }}>
          {SECTOR_LABEL_FR[loaded.business.sector as Sector] ?? loaded.business.sector} · version {loaded.build.version} · générée le {frDate(loaded.build.createdAt)}
          {loaded.config.expiresAt ? ` · la démonstration expire le ${frDate(loaded.config.expiresAt)}` : ""}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <VerdictChip verdict={loaded.build.verdict} />
          <ReviewChip review={loaded.build.reviewStatus} />
          <ShareChip state={shareActive ? "authorized" : latestShare ? (latestShare.status === "revoked" ? "revoked" : "expired") : "none"} />
          <Link href={`/builder/${id}`} className="text-sm underline">Rapport du Builder</Link>
          {loaded.build.reviewStatus === "validated" && <Link href={`/builder/preview/${id}/share/`} target="_blank" className="text-sm underline">Aperçu de la version partageable</Link>}
        </div>
      </header>

      {sp.error && <p role="alert" className="rounded-md border border-rose-600/50 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">{sp.error}</p>}
      {sp.ok && <p role="status" className="rounded-md border border-emerald-600/40 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">{sp.ok}</p>}

      <Block id="conditions" title="Conditions de publication" hint="Toutes sont obligatoires. La validation humaine et l'autorisation de partage sont deux décisions distinctes.">
        <ul className="grid gap-1.5 rounded-lg border p-4 text-sm" style={{ ...border, background: "var(--surface)" }}>
          {CONDITIONS.map((c) => {
            const bad = failed.get(c.code);
            return (
              <li key={c.code} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-2">
                <span aria-label={bad ? "Non satisfaite" : "Satisfaite"} className={`font-bold ${bad ? "text-rose-600" : "text-emerald-600"}`}>{bad ? "✕" : "✓"}</span>
                <span className="min-w-0 break-words">{c.label}{bad ? <span className="block text-xs" style={{ color: "var(--muted)" }}>{bad}</span> : null}</span>
              </li>
            );
          })}
        </ul>
      </Block>

      <Block id="share" title="Autorisation de partage" hint="Acte humain explicite, distinct de la validation de la version. Elle expire et peut être révoquée à tout moment.">
        {shareActive ? (
          <div className="grid gap-3 rounded-lg border p-4 text-sm" style={{ ...border, background: "var(--surface)" }}>
            <p>Autorisée le {frDate(shareActive.grantedAt)} par un humain, valable jusqu&apos;au <strong>{frDate(shareActive.expiresAt)}</strong>.{shareActive.note ? <> Motif : « {shareActive.note} ».</> : null}</p>
            <form action={revokeShare} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
              <input type="hidden" name="buildId" value={id} />
              <input type="hidden" name="shareId" value={shareActive.id} />
              <label className="grid gap-1">Motif de révocation (facultatif)<input name="reason" maxLength={1000} className={field} style={border} /></label>
              <button type="submit" className="rounded-md border px-4 py-2 text-sm font-medium" style={border}>Révoquer le partage</button>
            </form>
          </div>
        ) : canGrant ? (
          <form action={grantShare} className="grid gap-3 rounded-lg border p-4 text-sm" style={{ ...border, background: "var(--surface)" }}>
            <input type="hidden" name="buildId" value={id} />
            <div className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
              <label className="grid gap-1">Durée (jours)<input type="number" name="days" min={1} max={30} defaultValue={env.PUBLISHER_SHARE_DAYS} className={field} style={border} /></label>
              <label className="grid gap-1">Note (accord obtenu, par qui, comment)<input name="note" maxLength={1000} className={field} style={border} /></label>
            </div>
            <label className="flex items-start gap-2"><input type="checkbox" name="confirm" value="yes" required className="mt-1" /><span>Je confirme avoir décidé, en tant qu&apos;humain, de permettre l&apos;export de cette version pour la présenter à l&apos;entreprise. Elle porte la mention « proposition non officielle ».</span></label>
            <div><button type="submit" className="rounded-md px-4 py-2 text-sm font-medium text-white" style={{ background: "var(--accent)" }}>Autoriser le partage de cette version</button></div>
          </form>
        ) : (
          <p className="rounded-lg border p-4 text-sm" style={{ ...border, color: "var(--muted)" }}>
            {loaded.build.reviewStatus !== "validated" ? "Impossible d'autoriser le partage : la version doit d'abord être validée par un humain dans le Builder." : !loaded.isLatest ? "Seule la dernière version peut être partagée." : "Cette version n'est pas partageable (vérifications non réussies)."}
          </p>
        )}
        {shares.length > 0 && (
          <details className="text-sm"><summary className="cursor-pointer">Historique des autorisations ({shares.length})</summary>
            <ul className="mt-2 grid gap-1">{shares.map((s) => (
              <li key={s.id} style={{ color: "var(--muted)" }}>{frDate(s.grantedAt)} → {frDate(s.expiresAt)} · {s.status === "revoked" ? `révoquée le ${frDate(s.revokedAt!)}${s.revokeReason ? ` (${s.revokeReason})` : ""}` : "accordée"}</li>
            ))}</ul>
          </details>
        )}
      </Block>

      <Block id="export" title="Export ZIP" hint="Site complet (pages, CSS, JavaScript, ressources locales), README, métadonnées et sommes de contrôle. Version partageable uniquement.">
        <form action={prepareExport}>
          <input type="hidden" name="buildId" value={id} />
          <button type="submit" disabled={!gates.ok} className="rounded-md px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-45" style={{ background: "var(--accent)" }}>
            {hasActive ? "Préparer à nouveau l'export" : "Préparer l'export ZIP"}
          </button>
          {!gates.ok && <span className="ml-3 text-sm" style={{ color: "var(--muted)" }}>Conditions non réunies (voir ci-dessus).</span>}
        </form>
        {states.length === 0 ? (
          <p className="text-sm" style={{ color: "var(--muted)" }}>Aucun export préparé.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border" style={border}>
            <table className="w-full min-w-[44rem] text-left text-sm">
              <thead style={{ background: "var(--surface)", color: "var(--muted)" }}>
                <tr><th scope="col" className="px-3 py-2 font-medium">État</th><th scope="col" className="px-3 py-2 font-medium">Créé</th><th scope="col" className="px-3 py-2 font-medium">Expire</th><th scope="col" className="px-3 py-2 font-medium">Contenu</th><th scope="col" className="px-3 py-2 font-medium">Actions</th></tr>
              </thead>
              <tbody>
                {states.map(({ p, state }) => (
                  <tr key={p.id} className="border-t align-top" style={border}>
                    <td className="px-3 py-3"><PublicationChip state={state} />{p.deactivateReason && <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>{p.deactivateReason}</div>}</td>
                    <td className="px-3 py-3 text-xs tabular-nums">{frDate(p.createdAt)}</td>
                    <td className="px-3 py-3 text-xs tabular-nums">{frDate(p.expiresAt)}</td>
                    <td className="px-3 py-3 text-xs">{p.fileCount} fichiers · {bytesFr(p.packageBytes)}<div className="break-all" style={{ color: "var(--muted)" }}>SHA-256 <code>{p.packageSha256}</code></div></td>
                    <td className="px-3 py-3">
                      {state === "active" ? (
                        <div className="grid gap-2">
                          <a href={`/publisher/${id}/export/${p.id}`} className="text-sm font-medium underline">Télécharger le ZIP</a>
                          <form action={deactivate} className="flex flex-wrap items-center gap-2">
                            <input type="hidden" name="buildId" value={id} />
                            <input type="hidden" name="publicationId" value={p.id} />
                            <input name="reason" placeholder="Motif (facultatif)" maxLength={1000} className="min-w-0 rounded-md border bg-transparent px-2 py-1 text-xs" style={border} />
                            <button type="submit" className="rounded-md border px-3 py-1 text-xs font-medium" style={border}>Désactiver</button>
                          </form>
                        </div>
                      ) : <span className="text-xs" style={{ color: "var(--muted)" }}>indisponible</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(hasActive || shareActive) && (
          <form action={deactivate} className="flex flex-wrap items-end gap-2 text-sm">
            <input type="hidden" name="buildId" value={id} />
            <label className="grid gap-1">Désactiver toute la démonstration<input name="reason" placeholder="Motif (facultatif)" maxLength={1000} className={field} style={border} /></label>
            <button type="submit" className="rounded-md border px-4 py-2 text-sm font-medium text-rose-700 dark:text-rose-300" style={{ borderColor: "var(--line)" }}>Désactiver (exports + autorisations)</button>
          </form>
        )}
      </Block>

      <Block id="hosting" title="Hébergement distant" hint="Préparé, désactivé : aucun fournisseur n'est choisi, aucun domaine acheté, aucun projet créé, aucun service payant activé.">
        <p className="rounded-lg border p-4 text-sm" style={{ ...border, background: "var(--surface)" }}>
          <strong>Désactivé.</strong> {hosting.reason} Un hébergement mutualisé ne pourra être branché qu&apos;après vérification de ses conditions commerciales et autorisation explicite, avec une autorisation de partage de périmètre « hébergé » distincte de l&apos;export ZIP.
        </p>
      </Block>

      <Block id="history" title="Historique" hint="Journal en ajout seul : chaque autorisation, export, téléchargement, refus, désactivation et expiration.">
        {events.length === 0 ? (
          <p className="text-sm" style={{ color: "var(--muted)" }}>Aucun événement.</p>
        ) : (
          <ol className="grid gap-2 text-sm">
            {events.map((e) => (
              <li key={e.id} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-3 border-t pt-2" style={border}>
                <span className="text-xs tabular-nums" style={{ color: "var(--muted)" }}>{frDate(e.createdAt)}</span>
                <span className="min-w-0 break-words"><strong>{EVENT_FR[e.kind]}</strong> <span className="text-xs" style={{ color: "var(--muted)" }}>· {ACTOR_FR[e.actorKind]}{e.actorId ? ` ${e.actorId.slice(0, 8)}` : ""}</span>
                  {Array.isArray(e.detail["reasons"]) ? <span className="block text-xs" style={{ color: "var(--muted)" }}>{(e.detail["reasons"] as string[]).join(" ")}</span> : null}
                  {typeof e.detail["reason"] === "string" ? <span className="block text-xs" style={{ color: "var(--muted)" }}>{e.detail["reason"]}</span> : null}
                  {typeof e.detail["message"] === "string" ? <span className="block text-xs" style={{ color: "var(--muted)" }}>{e.detail["message"]}</span> : null}
                </span>
              </li>
            ))}
          </ol>
        )}
      </Block>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
