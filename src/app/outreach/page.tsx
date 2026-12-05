import Link from "next/link";
import { SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { scanFollowups, updateCampaign } from "./actions";
import { SORTS, SORT_LABEL, STATUSES, STATUS_LABEL, getCampaign, getStats, listRows, type Filters, type Sort } from "./data";
import { StatusChip, frDate } from "./ui";
import { SubmitButton } from "@/components/ui/submit-button";
import { Notice as UiNotice } from "@/components/ui/notice";
import { DataTable } from "@/components/ui/data-table";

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
          <SubmitButton variant="secondary">Détecter les relances échues</SubmitButton>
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
        <h2 id="list" className="sr-only">Prospects</h2>
        <form method="get" className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,13rem)_minmax(0,12rem)_auto] lg:items-end">
          <label className="grid gap-1 text-sm">
            Rechercher
            <input name="q" defaultValue={filters.q} placeholder="Nom ou ville" className="input w-full min-w-0" />
          </label>
          <label className="grid gap-1 text-sm">
            Statut d&apos;approche
            <select name="status" defaultValue={filters.status} className="input w-full min-w-0">
              <option value="">Tous</option>
              {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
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
            {filtered && <Link href="/outreach" className="text-sm underline" style={{ color: "var(--muted)" }}>Réinitialiser</Link>}
          </div>
        </form>

        {rows.length === 0 ? (
          <p className="rounded-lg border p-6 text-sm" style={{ borderColor: "var(--line)", color: "var(--muted)" }}>
            {filtered ? "Aucun prospect ne correspond à ces filtres." : "Aucun prospect analysé. L'approche se prépare à partir d'un audit : lancez d'abord l'Auditor."}
          </p>
        ) : (
          <DataTable>
              <thead>
                <tr>
                  <th scope="col">Entreprise</th>
                  <th scope="col">Statut d&apos;approche</th>
                  <th scope="col">Audit</th>
                  <th scope="col">Démonstration</th>
                  <th scope="col">Messages</th>
                  <th scope="col">Relance</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.businessId}>
                    <td data-label="Entreprise">
                      <Link href={`/outreach/${r.businessId}`} className="font-medium underline-offset-2 hover:underline">{r.name}</Link>
                      <div className="text-xs" style={{ color: "var(--muted)" }}>{r.city ?? "ville inconnue"}, {SECTOR_LABEL_FR[r.sector as Sector] ?? r.sector}</div>
                      {r.suppressed && <div className="mt-1 text-xs font-medium text-rose-700 dark:text-rose-300">Liste de suppression : aucun message</div>}
                    </td>
                    <td data-label="Statut d&apos;approche"><StatusChip status={r.status} />{!r.started && <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>non démarrée</div>}</td>
                    <td data-label="Audit" className="text-xs">{r.classification ?? "n/a"}{r.priority ? <div style={{ color: "var(--muted)" }}>priorité {r.priority}</div> : null}</td>
                    <td data-label="Démonstration" className="text-xs">{DEMO_LABEL[r.demo]}</td>
                    <td data-label="Messages" className="text-xs tabular-nums">{r.pending} en attente · {r.validated} validé(s) · {r.sent} envoyé(s)</td>
                    <td data-label="Relance" className="text-xs">{r.followupDrafted ? <strong>à valider</strong> : r.nextFollowupAt ? <>le {frDate(r.nextFollowupAt)}</> : <span style={{ color: "var(--muted)" }}>aucune</span>}</td>
                    <td data-label="Action"><Link href={`/outreach/${r.businessId}`} className="text-sm underline underline-offset-2">Ouvrir</Link></td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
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
          <label className="grid gap-1">Délais (jours, séparés par des virgules)<input name="delays" defaultValue={campaign.delaysDays.join(", ")} className="input w-full min-w-0" /></label>
          <label className="grid gap-1">Relances au plus<input type="number" name="maxFollowups" min={0} max={5} defaultValue={campaign.maxFollowups} className="input w-full min-w-0" /></label>
          <SubmitButton variant="secondary">Enregistrer</SubmitButton>
        </form>
      </section>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
