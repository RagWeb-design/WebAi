import Link from "next/link";
import { SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { scanFollowups, updateCampaign } from "./actions";
import { SORTS, SORT_LABEL, STATUSES, STATUS_LABEL, getCampaign, getStats, listRows, type Filters, type Sort } from "./data";
import { StatusChip, frDate } from "./ui";

export const dynamic = "force-dynamic";

const DEMO_LABEL = { none: "aucune", built: "générée, non validée", validated: "validée" } as const;

export default async function OutreachPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const filters: Filters = {
    q: (sp.q ?? "").slice(0, 80),
    status: (STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as Filters["status"]) : "",
    sort: (SORTS as readonly string[]).includes(sp.sort ?? "") ? (sp.sort as Sort) : "attention",
  };
  const { db } = await getAppDb();
  const reader = asRole(db, "app_prospecting"); // lecture avec les seuls privilèges de la prospection
  const [stats, rows, campaign] = await Promise.all([getStats(reader), listRows(reader, filters), getCampaign(reader)]);
  const filtered = filters.q !== "" || filters.status !== "" || sp.sort !== undefined;
  const metrics = [
    { label: "Prospects concernés", value: stats.prospects, note: "approche ouverte" },
    { label: "Messages préparés", value: stats.prepared, note: "hors messages remplacés" },
    { label: "En attente de validation", value: stats.pending, note: "à relire par un humain" },
    { label: "Validés", value: stats.validated, note: "prêts à être envoyés par vous" },
    { label: "Envoyés manuellement", value: stats.sent, note: "déclarés par un humain" },
    { label: "Réponses reçues", value: stats.replies, note: "à traiter" },
    { label: "Prospects intéressés", value: stats.interested, note: "décision humaine" },
    { label: "Relances à traiter", value: stats.followupsDue + stats.followupsDrafted, note: `${stats.followupsDue} échues, ${stats.followupsDrafted} à valider` },
  ];

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Outreach</h1>
          <p className="mt-1 max-w-2xl text-sm" style={{ color: "var(--muted)" }}>
            Messages commerciaux personnalisés, préparés à partir de faits vérifiés (audit, recherche, démonstration). <strong>Rien n&apos;est envoyé d&apos;ici</strong> : aucun compte
            n&apos;est connecté. Un humain relit, valide, puis envoie le message lui-même et le déclare « envoyé manuellement ». Toute relance est validée avant envoi ; un refus ou une
            opposition arrête tout.
          </p>
        </div>
        <form action={scanFollowups}>
          <button type="submit" className="rounded-md border px-4 py-2 text-sm font-medium" style={{ borderColor: "var(--line)" }}>Détecter les relances échues</button>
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
        <h2 id="list" className="sr-only">Prospects</h2>
        <form method="get" className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,13rem)_minmax(0,12rem)_auto] lg:items-end">
          <label className="grid gap-1 text-sm">
            Rechercher
            <input name="q" defaultValue={filters.q} placeholder="Nom ou ville" className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }} />
          </label>
          <label className="grid gap-1 text-sm">
            Statut d&apos;approche
            <select name="status" defaultValue={filters.status} className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }}>
              <option value="">Tous</option>
              {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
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
            {filtered && <Link href="/outreach" className="text-sm underline" style={{ color: "var(--muted)" }}>Réinitialiser</Link>}
          </div>
        </form>

        {rows.length === 0 ? (
          <p className="rounded-lg border p-6 text-sm" style={{ borderColor: "var(--line)", color: "var(--muted)" }}>
            {filtered ? "Aucun prospect ne correspond à ces filtres." : "Aucun prospect analysé. L'approche se prépare à partir d'un audit : lancez d'abord l'Auditor."}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border" style={{ borderColor: "var(--line)" }}>
            <table className="w-full min-w-[62rem] text-left text-sm">
              <thead style={{ background: "var(--surface)", color: "var(--muted)" }}>
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Entreprise</th>
                  <th scope="col" className="px-3 py-2 font-medium">Statut d&apos;approche</th>
                  <th scope="col" className="px-3 py-2 font-medium">Audit</th>
                  <th scope="col" className="px-3 py-2 font-medium">Démonstration</th>
                  <th scope="col" className="px-3 py-2 font-medium">Messages</th>
                  <th scope="col" className="px-3 py-2 font-medium">Relance</th>
                  <th scope="col" className="px-3 py-2 font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.businessId} className="border-t align-top" style={{ borderColor: "var(--line)" }}>
                    <td className="px-3 py-3">
                      <Link href={`/outreach/${r.businessId}`} className="font-medium underline-offset-2 hover:underline">{r.name}</Link>
                      <div className="text-xs" style={{ color: "var(--muted)" }}>{r.city ?? "ville inconnue"}, {SECTOR_LABEL_FR[r.sector as Sector] ?? r.sector}</div>
                      {r.suppressed && <div className="mt-1 text-xs font-medium text-rose-700 dark:text-rose-300">Liste de suppression : aucun message</div>}
                    </td>
                    <td className="px-3 py-3"><StatusChip status={r.status} />{!r.started && <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>non démarrée</div>}</td>
                    <td className="px-3 py-3 text-xs">{r.classification ?? "n/a"}{r.priority ? <div style={{ color: "var(--muted)" }}>priorité {r.priority}</div> : null}</td>
                    <td className="px-3 py-3 text-xs">{DEMO_LABEL[r.demo]}</td>
                    <td className="px-3 py-3 text-xs tabular-nums">{r.pending} en attente · {r.validated} validé(s) · {r.sent} envoyé(s)</td>
                    <td className="px-3 py-3 text-xs">{r.followupDrafted ? <strong>à valider</strong> : r.nextFollowupAt ? <>le {frDate(r.nextFollowupAt)}</> : <span style={{ color: "var(--muted)" }}>aucune</span>}</td>
                    <td className="px-3 py-3"><Link href={`/outreach/${r.businessId}`} className="text-sm underline underline-offset-2">Ouvrir</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs" style={{ color: "var(--muted)" }}>{rows.length} résultat(s). {SORT_LABEL[filters.sort]}.</p>
      </section>

      <section aria-labelledby="campaign" className="grid gap-3">
        <div>
          <h2 id="campaign" className="text-lg font-semibold">Délais de relance — {campaign.name}</h2>
          <p className="text-sm" style={{ color: "var(--muted)" }}>Jours entre l&apos;envoi d&apos;un message et la relance suivante. Chaque relance reste soumise à votre validation.</p>
        </div>
        <form action={updateCampaign} className="grid gap-3 rounded-lg border p-4 text-sm sm:grid-cols-[minmax(0,1fr)_10rem_auto] sm:items-end" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
          <input type="hidden" name="campaignId" value={campaign.id} />
          <label className="grid gap-1">Délais (jours, séparés par des virgules)<input name="delays" defaultValue={campaign.delaysDays.join(", ")} className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }} /></label>
          <label className="grid gap-1">Relances au plus<input type="number" name="maxFollowups" min={0} max={5} defaultValue={campaign.maxFollowups} className="w-full min-w-0 rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }} /></label>
          <button type="submit" className="rounded-md border px-4 py-2 text-sm font-medium" style={{ borderColor: "var(--line)" }}>Enregistrer</button>
        </form>
      </section>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
