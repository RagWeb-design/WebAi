import Link from "next/link";
import { notFound } from "next/navigation";
import { loadProspectingEnv } from "@/core/env";
import { quoteRows, verifyIntegrity } from "@/agents/sales-manager/quotes";
import { formatMoney } from "@/agents/sales-manager/money";
import { SalesRepository } from "@/agents/sales-manager/repository";
import { VERSION_STATUS_LABEL } from "@/agents/sales-manager/types";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { PrintButton } from "../../../print-button";

export const dynamic = "force-dynamic";

/** Devis imprimable (les menus de la plateforme sont masqués à l'impression). Aucun envoi : l'impression ou le PDF servent à un envoi MANUEL. */
export default async function QuotePrintPage({ params }: { params: Promise<{ id: string; versionId: string }> }) {
  const { id, versionId } = await params;
  const { db } = await getAppDb();
  const repo = new SalesRepository(asRole(db, "app_prospecting"));
  const v = await repo.version(versionId);
  if (!v || v.opportunityId !== id) notFound();
  const cur = (await repo.currencies()).find((c) => c.code === v.currency);
  const agency = loadProspectingEnv(process.env).OUTREACH_AGENCY_NAME ?? null;
  const rows = quoteRows(v, cur ?? { code: v.currency, name: v.currency, symbol: v.currency, minorUnits: 0, active: true });
  const integrity = v.status === "draft" ? null : verifyIntegrity(v);
  const fmt = (n: number) => formatMoney(n, cur, v.currency);
  return (
    <article className="grid min-w-0 gap-6 print:text-black">
      <div className="flex items-center justify-between gap-3 print:hidden">
        <Link href={`/sales/${id}`} className="text-sm underline" style={{ color: "var(--muted)" }}>← Fiche de l&apos;opportunité</Link>
        <div className="flex gap-3"><a href={`/sales/${id}/quote/${versionId}/pdf`} className="rounded-md border px-3 py-1.5 text-sm font-medium" style={{ borderColor: "var(--line)" }}>Télécharger le PDF</a><PrintButton /></div>
      </div>
      <header className="grid gap-1">
        {agency && <p className="text-sm font-semibold">{agency}</p>}
        <h1 className="text-2xl font-semibold">Devis {v.number} — version {v.version}</h1>
        <p className="text-sm">Statut : {VERSION_STATUS_LABEL[v.status]} · valable jusqu&apos;au {v.validUntil}</p>
        {v.status === "draft" && <p className="text-sm font-semibold">BROUILLON — non validé, non envoyé, sans valeur contractuelle.</p>}
        {integrity && !integrity.ok && <p className="text-sm font-semibold text-rose-700">ALERTE d&apos;intégrité : {integrity.problems.join(" ")}</p>}
      </header>
      <section aria-labelledby="client" className="grid gap-1 text-sm">
        <h2 id="client" className="font-semibold">Client</h2>
        <p>{v.client.companyName}{v.client.contactName ? ` — contact : ${v.client.contactName}` : ""}</p>
        {v.client.channels.map((c, i) => <p key={i}>{c.channel} : {c.value}</p>)}
      </section>
      <section aria-labelledby="project" className="grid gap-1 text-sm"><h2 id="project" className="font-semibold">Projet</h2><p>{v.projectDescription}</p></section>
      <section aria-labelledby="lines" className="grid gap-2">
        <h2 id="lines" className="text-sm font-semibold">Prestations</h2>
        <div className="relative overflow-x-auto"><table className="w-full min-w-[32rem] border-collapse text-left text-sm">
          <thead><tr className="border-b"><th scope="col" className="py-1 pr-3 font-medium">Désignation</th><th scope="col" className="py-1 pr-3 font-medium">Qté</th><th scope="col" className="py-1 pr-3 font-medium">Prix unitaire</th><th scope="col" className="py-1 text-right font-medium">Total</th></tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i} className="border-b align-top"><td className="py-1 pr-3">{r.label}{r.note && <div className="text-xs">{r.note}</div>}</td><td className="py-1 pr-3 tabular-nums">{r.qty}</td><td className="py-1 pr-3 tabular-nums">{r.unit}</td><td className="py-1 text-right tabular-nums">{r.total}</td></tr>)}</tbody>
          <tfoot>
            <tr><td className="pt-2" colSpan={3}>Sous-total</td><td className="pt-2 text-right tabular-nums">{fmt(v.subtotal)}</td></tr>
            {v.discountTotal !== 0 && <tr><td colSpan={3}>Réductions</td><td className="text-right tabular-nums">{fmt(v.discountTotal)}</td></tr>}
            <tr className="font-semibold"><td colSpan={3}>Total</td><td className="text-right tabular-nums">{fmt(v.total)}</td></tr>
          </tfoot>
        </table></div>
      </section>
      <section aria-labelledby="terms" className="grid gap-1 text-sm">
        <h2 id="terms" className="font-semibold">Conditions</h2>
        <p><strong>Paiement :</strong> {v.paymentTerms}</p>
        <p><strong>Délai prévisionnel :</strong> {v.deliveryDays ? `${v.deliveryDays} jours` : "à convenir"}</p>
        {v.particularConditions && <p><strong>Conditions particulières :</strong> {v.particularConditions}</p>}
      </section>
      {v.contentHash && <p className="break-all text-xs">Empreinte du contenu (SHA-256) : {v.contentHash}</p>}
    </article>
  );
}
