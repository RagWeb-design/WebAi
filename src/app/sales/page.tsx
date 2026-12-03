import Link from "next/link";
import { SalesRepository } from "@/agents/sales-manager/repository";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { intake, openOpportunity, scanQuotes } from "./actions";
import { SORTS, SORT_LABEL, STATUSES, STATUS_LABEL, applyFilters, type Filters, type Sort } from "./data";
import { StatusChip, border, btn, field, frDate, money, moneyByCurrency } from "./ui";

export const dynamic = "force-dynamic";

export default async function SalesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const filters: Filters = {
    q: (sp.q ?? "").slice(0, 80),
    status: (STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as Filters["status"]) : "",
    sort: (SORTS as readonly string[]).includes(sp.sort ?? "") ? (sp.sort as Sort) : "attention",
    open: sp.open === "1",
  };
  const { db } = await getAppDb();
  const repo = new SalesRepository(asRole(db, "app_prospecting")); // lecture avec les seuls privilèges de la prospection
  const [stats, all, currencies, settings, waiting] = await Promise.all([repo.dashboard(), repo.pipeline(), repo.currencies(), repo.settings(), repo.interestedWithoutOpportunity(50)]);
  const rows = applyFilters(all, filters);
  const filtered = filters.q !== "" || filters.status !== "" || filters.open || sp.sort !== undefined;
  const metrics = [
    { label: "Prospects intéressés", value: String(stats.interestedProspects), note: `${stats.interestedWithoutOpportunity} sans opportunité` },
    { label: "Opportunités en cours", value: String(stats.opportunitiesInProgress), note: "hors perdues, annulées, terminées" },
    { label: "Propositions préparées", value: String(stats.proposalsPrepared), note: "brouillons à relire" },
    { label: "Devis en attente", value: String(stats.quotesAwaiting), note: "validés ou envoyés manuellement" },
    { label: "Devis acceptés", value: String(stats.quotesAccepted), note: "accord du client enregistré" },
    { label: "Ventes gagnées / perdues", value: `${stats.salesWon} / ${stats.salesLost}`, note: "accord enregistré / opportunités perdues" },
    { label: "Montant des opportunités", value: moneyByCurrency(stats.opportunityAmount, currencies), note: "devis en cours, par devise" },
    { label: "Acomptes attendus", value: moneyByCurrency(stats.depositsExpected, currencies), note: "reste à encaisser avant démarrage" },
    { label: "Acomptes confirmés", value: moneyByCurrency(stats.depositsConfirmed, currencies), note: "confirmés par un humain" },
    { label: "Soldes restants", value: moneyByCurrency(stats.balancesRemaining, currencies), note: "avant mise en ligne finale" },
    { label: "Chiffre d'affaires confirmé et encaissé", value: moneyByCurrency(stats.revenueConfirmed, currencies), note: "uniquement paiements confirmés" },
  ];

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Ventes</h1>
          <p className="mt-1 max-w-2xl text-sm" style={{ color: "var(--muted)" }}>
            Du prospect intéressé au dossier prêt pour l&apos;onboarding. L&apos;agent <strong>prépare</strong> (qualification, brouillon de devis aux tarifs du catalogue, dossier de transfert) ;
            un humain valide les devis, enregistre l&apos;accord du client et <strong>confirme chaque paiement</strong>. Aucun argent n&apos;est encaissé ni transféré d&apos;ici, aucun devis n&apos;est
            envoyé, aucune infrastructure n&apos;est créée.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <form action={intake}><button type="submit" className={btn} style={border}>Accueillir les prospects intéressés</button></form>
          <form action={scanQuotes}><button type="submit" className={btn} style={border}>Examiner les échéances</button></form>
          <Link href="/sales/pricing" className={btn} style={border}>Tarifs et réglages</Link>
        </div>
      </header>

      {sp.error && <p role="alert" className="rounded-md border border-rose-600/50 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">{sp.error}</p>}
      {sp.ok && <p role="status" className="rounded-md border border-emerald-600/40 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">{sp.ok}</p>}

      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 border-y py-5 sm:grid-cols-3 lg:grid-cols-4" style={border}>
        {metrics.map((m) => (
          <div key={m.label} className="min-w-0">
            <dt className="text-sm" style={{ color: "var(--muted)" }}>{m.label}</dt>
            <dd className="mt-0.5 break-words text-xl font-semibold tabular-nums">{m.value}</dd>
            <dd className="text-xs" style={{ color: "var(--muted)" }}>{m.note}</dd>
          </div>
        ))}
      </dl>
      <p className="-mt-4 text-xs" style={{ color: "var(--muted)" }}>Les montants de devises différentes ne s&apos;additionnent jamais (aucun taux de change n&apos;est supposé).</p>

      {waiting.length > 0 && (
        <section aria-labelledby="waiting" className="grid gap-3">
          <div>
            <h2 id="waiting" className="text-lg font-semibold">Prospects intéressés sans opportunité</h2>
            <p className="text-sm" style={{ color: "var(--muted)" }}>Ouvrez l&apos;opportunité vous-même (devise et acompte), ou laissez l&apos;agent les accueillir avec les réglages par défaut ({settings.defaultCurrency}, acompte {settings.defaultDepositBps / 100} %).</p>
          </div>
          <ul className="grid gap-2">
            {waiting.map((w) => (
              <li key={w.businessId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm" style={border}>
                <Link href={`/outreach/${w.businessId}`} className="font-medium underline-offset-2 hover:underline">{w.name}</Link>
                <form action={openOpportunity} className="flex flex-wrap items-end gap-2">
                  <input type="hidden" name="businessId" value={w.businessId} />
                  <label className="grid gap-0.5 text-xs">Devise
                    <select name="currency" defaultValue={settings.defaultCurrency} className={field} style={border}>{currencies.filter((c) => c.active).map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}</select>
                  </label>
                  <label className="grid gap-0.5 text-xs">Acompte %
                    <input type="number" name="depositPercent" min={50} max={100} step="0.01" defaultValue={settings.defaultDepositBps / 100} className={`${field} w-24`} style={border} />
                  </label>
                  <button type="submit" className={btn} style={border}>Ouvrir l&apos;opportunité</button>
                </form>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="list">
        <h2 id="list" className="sr-only">Opportunités</h2>
        <form method="get" className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_minmax(0,12rem)_auto_auto] lg:items-end">
          <label className="grid gap-1 text-sm">Rechercher
            <input name="q" defaultValue={filters.q} placeholder="Entreprise ou n° de devis" className={field} style={border} />
          </label>
          <label className="grid gap-1 text-sm">Statut
            <select name="status" defaultValue={filters.status} className={field} style={border}>
              <option value="">Tous</option>
              {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">Trier par
            <select name="sort" defaultValue={filters.sort} className={field} style={border}>{SORTS.map((s) => <option key={s} value={s}>{SORT_LABEL[s]}</option>)}</select>
          </label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="open" value="1" defaultChecked={filters.open} /> En cours seulement</label>
          <div className="flex items-center gap-3">
            <button type="submit" className={btn} style={border}>Filtrer</button>
            {filtered && <Link href="/sales" className="text-sm underline" style={{ color: "var(--muted)" }}>Réinitialiser</Link>}
          </div>
        </form>

        {rows.length === 0 ? (
          <p className="rounded-lg border p-6 text-sm" style={{ ...border, color: "var(--muted)" }}>
            {filtered ? "Aucune opportunité ne correspond à ces filtres." : "Aucune opportunité. Elles naissent des prospects « intéressés » de l'Outreach (décision humaine)."}
          </p>
        ) : (
          <div className="relative overflow-x-auto rounded-lg border" style={border}>
            <table className="w-full min-w-[56rem] text-left text-sm">
              <thead style={{ background: "var(--surface)", color: "var(--muted)" }}>
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Entreprise</th>
                  <th scope="col" className="px-3 py-2 font-medium">Statut</th>
                  <th scope="col" className="px-3 py-2 font-medium">Devis</th>
                  <th scope="col" className="px-3 py-2 font-medium">Montant</th>
                  <th scope="col" className="px-3 py-2 font-medium">Encaissé (confirmé)</th>
                  <th scope="col" className="px-3 py-2 font-medium">Dernier changement</th>
                  <th scope="col" className="px-3 py-2 font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t align-top" style={border}>
                    <td className="px-3 py-3"><Link href={`/sales/${r.id}`} className="font-medium underline-offset-2 hover:underline">{r.companyName}</Link></td>
                    <td className="px-3 py-3"><StatusChip status={r.status} /></td>
                    <td className="px-3 py-3 text-xs">{r.quoteNumber ?? <span style={{ color: "var(--muted)" }}>aucun</span>}</td>
                    <td className="px-3 py-3 tabular-nums">{r.total === null ? <span style={{ color: "var(--muted)" }}>—</span> : money(r.total, currencies, r.currency)}</td>
                    <td className="px-3 py-3 tabular-nums">{r.confirmedPaid > 0 ? money(r.confirmedPaid, currencies, r.currency) : <span style={{ color: "var(--muted)" }}>0</span>}</td>
                    <td className="px-3 py-3 text-xs">{frDate(r.statusChangedAt)}</td>
                    <td className="px-3 py-3"><Link href={`/sales/${r.id}`} className="text-sm underline underline-offset-2">Ouvrir</Link></td>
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
