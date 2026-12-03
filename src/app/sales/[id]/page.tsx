import Link from "next/link";
import { notFound } from "next/navigation";
import { OutreachRepository } from "@/agents/outreach/repository";
import { CHANNEL_LABEL, MESSAGE_STATUS_LABEL } from "@/agents/outreach/types";
import { formatMoney } from "@/agents/sales-manager/money";
import { PROOF_NOTICE, summarize } from "@/agents/sales-manager/payments";
import { verifyIntegrity } from "@/agents/sales-manager/quotes";
import { SalesRepository } from "@/agents/sales-manager/repository";
import { canSalesTransition, isTerminal } from "@/agents/sales-manager/rules";
import {
  BILLING_LABEL, DECISION_CHANNELS, DECISION_CHANNEL_LABEL, FIELDS, FIELD_LABEL, NEGOTIATION_LABEL, PROJECT_TYPE_LABEL, REQUIRED_FOR_HANDOFF, REQUIRED_FOR_PROPOSAL, REQ_STATUS_LABEL,
  STATUS_LABEL, VERIFICATION_LABEL, VERIFICATION_METHODS, type QuoteVersion, type RequirementField, type SalesStatus,
} from "@/agents/sales-manager/types";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import {
  addBlocker, addCatalogLine, addDiscountLine, addFreeLine, addNote, attachProof, changeTerms, confirmPayment, confirmRequirement, declarePayment, editDraft, markQuoteSent, markUnknown,
  prepareHandoff, prepareProposal, qualify, recordDecision, rejectPayment, removeLine, resolveBlocker, reviseVersion, transition, validateHandoff, validateVersion, withdrawHandoff, withdrawVersion,
} from "../actions";
import { PaymentChip, StatusChip, VersionChip, border, btn, btnStrong, field, frDate, money } from "../ui";

export const dynamic = "force-dynamic";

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
const REQ_CLS = { confirmed: "chip-excellent", inferred: "chip-needs_improvement", unknown: "chip-unknown" } as const;
const SRC_LABEL: Record<string, string> = {
  client_statement: "dit par le client", human_entry: "saisi par un humain", outreach_reply: "réponse Outreach", prospect_record: "fiche prospect", research: "recherche", audit: "audit", agent_inference: "déduction de l'agent",
};
const show = (v: unknown): string => {
  if (v === null || v === undefined) return "—";
  if (Array.isArray(v)) return v.map((x) => (typeof x === "object" && x !== null && "channel" in x ? `${(x as { channel: string }).channel} : ${(x as { value: string }).value}` : String(x))).join(" ; ") || "—";
  if (typeof v === "object") { const o = v as { amount?: number; currency?: string }; return o.amount !== undefined ? `${o.amount} ${o.currency ?? ""}` : JSON.stringify(v); }
  return String(v);
};
const HUMAN_TARGETS: SalesStatus[] = ["negotiation", "proposal_to_prepare", "deposit_expected", "balance_expected", "sale_done"];
const TARGET_HELP: Partial<Record<SalesStatus, string>> = {
  negotiation: "Le client discute les conditions.", proposal_to_prepare: "Retour à la préparation : nécessaire pour créer une nouvelle version du devis.",
  deposit_expected: "Le client a accepté : l'acompte est attendu (aucun prélèvement n'est fait d'ici).", balance_expected: "Le projet est transmis : le solde est attendu avant la mise en ligne finale.",
  sale_done: "Paiement complet confirmé et projet livré : clôture de la vente.",
};

export default async function SalesDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { db } = await getAppDb();
  const reader = asRole(db, "app_prospecting");
  const repo = new SalesRepository(reader);
  const opp = await repo.opportunity(id);
  if (!opp) notFound();
  const [requirements, versions, notes, blockers, handoffs, payments, decisions, documents, events, currencies, catalog, discounts, methods, settings, record] = await Promise.all([
    repo.requirements(id), repo.versions(id), repo.notes(id), repo.blockers(id), repo.handoffs(id), repo.payments(id), repo.decisions(id), repo.documents(id), repo.events(id),
    repo.currencies(), repo.catalog(), repo.discounts(), repo.paymentMethods(), repo.settings(), repo.prospectRecord(opp.businessId),
  ]);
  const outreach = new OutreachRepository(reader);
  const [messages, comms] = await Promise.all([outreach.messages(opp.businessId), outreach.communications(opp.businessId)]);
  const cur = currencies.find((c) => c.code === opp.currency);
  const fmt = (n: number) => formatMoney(n, cur, opp.currency);
  const accepted = versions.find((v) => v.id === opp.acceptedQuoteVersionId) ?? null;
  const summary = accepted ? summarize(accepted.total, accepted.depositBps, payments) : null;
  const terminal = isTerminal(opp.status);
  const hasQuote = versions.length > 0;
  const reqByField = new Map(requirements.map((r) => [r.field, r]));
  const missingProposal = REQUIRED_FOR_PROPOSAL.filter((f) => reqByField.get(f)?.status !== "confirmed");
  const missingHandoff = REQUIRED_FOR_HANDOFF.filter((f) => reqByField.get(f)?.status !== "confirmed");
  const openBlockers = blockers.filter((b) => b.status === "open");
  const targets = HUMAN_TARGETS.filter((t) => canSalesTransition(opp.status, t, true));
  const sentOrLater = versions.filter((v) => ["sent_manually", "accepted"].includes(v.status));
  const businessName = record?.name ?? "Prospect";
  const activeCatalog = catalog.filter((c) => c.active && c.prices[opp.currency] !== undefined);
  const activeDiscounts = discounts.filter((d) => d.active);
  const activeMethods = methods.filter((m) => m.active);

  const quoteCard = (v: QuoteVersion) => {
    const integrity = v.status === "draft" ? null : verifyIntegrity(v);
    const decision = decisions.find((d) => d.versionId === v.id);
    const editable = v.status === "draft" && !terminal;
    const openUnpriced = blockers.filter((b) => b.status === "open" && b.sourceKey?.startsWith("unpriced:"));
    return (
      <article key={v.id} className="grid min-w-0 gap-3 rounded-lg border p-4" style={border}>
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">Devis {v.number} — version {v.version} <VersionChip status={v.status} /></h3>
          <div className="flex gap-3 text-sm">
            <Link href={`/sales/${id}/quote/${v.id}`} className="underline">Imprimer</Link>
            <a href={`/sales/${id}/quote/${v.id}/pdf`} className="underline">PDF</a>
          </div>
        </header>
        <p className="text-xs" style={{ color: "var(--muted)" }}>
          Créé le {frDate(v.createdAt)} par {v.createdByKind === "agent" ? "l'agent (brouillon)" : "un humain"} · valable jusqu&apos;au {v.validUntil} · acompte {v.depositBps / 100} % · délai {v.deliveryDays ? `${v.deliveryDays} jours` : "à convenir"}
          {v.validatedAt ? <> · validé le {frDate(v.validatedAt)}</> : null}{v.sentAt ? <> · envoyé manuellement le {frDate(v.sentAt)}</> : null}
        </p>
        {integrity && (
          <p className={`text-xs ${integrity.ok ? "" : "font-semibold text-rose-700 dark:text-rose-300"}`} style={integrity.ok ? { color: "var(--muted)" } : undefined}>
            {integrity.ok ? `Contenu figé, intègre (empreinte ${v.contentHash?.slice(0, 16)}…).` : `ALERTE d'intégrité : ${integrity.problems.join(" ")}`}
          </p>
        )}
        <div className="relative overflow-x-auto rounded-md border" style={border}>
          <table className="w-full min-w-[34rem] text-left text-sm">
            <thead style={{ background: "var(--surface)", color: "var(--muted)" }}>
              <tr><th scope="col" className="px-3 py-2 font-medium">Prestation</th><th scope="col" className="px-3 py-2 font-medium">Qté</th><th scope="col" className="px-3 py-2 font-medium">Prix unitaire</th><th scope="col" className="px-3 py-2 text-right font-medium">Total</th>{editable && <th scope="col" className="px-3 py-2"><span className="sr-only">Retirer</span></th>}</tr>
            </thead>
            <tbody>
              {[...v.lines].sort((a, b) => a.position - b.position).map((l) => (
                <tr key={l.position} className="border-t align-top" style={border}>
                  <td className="px-3 py-2">{l.label}{l.billing !== "one_time" && <span className="text-xs" style={{ color: "var(--muted)" }}> ({BILLING_LABEL[l.billing]})</span>}
                    {l.priceOverridden && <div className="text-xs text-amber-700 dark:text-amber-300">Prix dérogatoire (humain) : {l.overrideReason}</div>}
                  </td>
                  <td className="px-3 py-2 tabular-nums">{l.kind === "discount" ? "" : l.quantity}</td>
                  <td className="px-3 py-2 tabular-nums">{l.kind === "discount" ? (l.discountBps ? `${l.discountBps / 100} %` : "") : money(l.unitAmount, currencies, v.currency)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{money(l.lineTotal, currencies, v.currency)}</td>
                  {editable && (
                    <td className="px-3 py-2 text-right">
                      <form action={removeLine}><input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="versionId" value={v.id} /><input type="hidden" name="position" value={l.position} /><button type="submit" className="text-xs underline">Retirer</button></form>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t" style={border}><td className="px-3 py-2" colSpan={3}>Sous-total</td><td className="px-3 py-2 text-right tabular-nums">{money(v.subtotal, currencies, v.currency)}</td>{editable && <td />}</tr>
              {v.discountTotal !== 0 && <tr><td className="px-3 py-2" colSpan={3}>Réductions</td><td className="px-3 py-2 text-right tabular-nums">{money(v.discountTotal, currencies, v.currency)}</td>{editable && <td />}</tr>}
              <tr><td className="px-3 py-2 font-semibold" colSpan={3}>Total</td><td className="px-3 py-2 text-right font-semibold tabular-nums">{money(v.total, currencies, v.currency)}</td>{editable && <td />}</tr>
              {(v.recurringMonthly > 0 || v.recurringYearly > 0) && <tr><td className="px-3 py-2 text-xs" colSpan={3}>Récurrent</td><td className="px-3 py-2 text-right text-xs tabular-nums">{v.recurringMonthly > 0 && `${money(v.recurringMonthly, currencies, v.currency)} /mois `}{v.recurringYearly > 0 && `${money(v.recurringYearly, currencies, v.currency)} /an`}</td>{editable && <td />}</tr>}
            </tfoot>
          </table>
        </div>
        <details>
          <summary className="cursor-pointer text-sm underline">Projet, conditions et clauses</summary>
          <div className="mt-2 grid gap-1 text-sm">
            <p><strong>Projet :</strong> {v.projectDescription}</p>
            <p><strong>Paiement :</strong> {v.paymentTerms}</p>
            {v.particularConditions && <p><strong>Conditions particulières :</strong> {v.particularConditions}</p>}
          </div>
        </details>

        {decision && (
          <p className="rounded-md border px-3 py-2 text-sm" style={{ ...border, background: "var(--surface)" }}>
            <strong>{decision.decision === "accepted" ? "Acceptée" : "Refusée"} par {decision.decidedByName}</strong> ({DECISION_CHANNEL_LABEL[decision.channel as (typeof DECISION_CHANNELS)[number]] ?? decision.channel}, {frDate(decision.occurredAt)}) — preuve : {decision.evidence}
            <span className="block text-xs" style={{ color: "var(--muted)" }}>Enregistrement humain lié à l&apos;empreinte {decision.contentHash.slice(0, 16)}… de cette version exacte.</span>
          </p>
        )}

        {editable && (
          <div className="grid gap-4 border-t pt-3" style={border}>
            <form action={editDraft} className="grid gap-2 text-sm">
              <input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="versionId" value={v.id} />
              <label className="grid gap-1">Description du projet<textarea name="projectDescription" rows={3} required defaultValue={v.projectDescription} className={field} style={border} /></label>
              <label className="grid gap-1">Conditions de paiement<textarea name="paymentTerms" rows={3} required defaultValue={v.paymentTerms} className={field} style={border} /></label>
              <label className="grid gap-1">Conditions particulières<textarea name="particularConditions" rows={2} defaultValue={v.particularConditions ?? ""} className={field} style={border} /></label>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="grid gap-1">Valable jusqu&apos;au<input type="date" name="validUntil" required defaultValue={v.validUntil} className={field} style={border} /></label>
                <label className="grid gap-1">Délai estimé (jours, vide = à convenir)<input type="number" name="deliveryDays" min={1} max={365} defaultValue={v.deliveryDays ?? ""} className={field} style={border} /></label>
              </div>
              <div><button type="submit" className={btn} style={border}>Enregistrer les textes</button></div>
            </form>

            <div className="grid gap-3 lg:grid-cols-3">
              <form action={addCatalogLine} className="grid content-start gap-2 rounded-md border p-3 text-sm" style={border}>
                <strong>Ajouter une prestation du catalogue</strong>
                <input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="versionId" value={v.id} />
                <select name="itemCode" required className={field} style={border} aria-label="Prestation">{activeCatalog.map((c) => <option key={c.code} value={c.code}>{c.label} — {money(c.prices[opp.currency]!, currencies, opp.currency)}</option>)}</select>
                <input type="number" name="quantity" min={1} defaultValue={1} className={field} style={border} aria-label="Quantité" />
                <button type="submit" className={btn} style={border} disabled={activeCatalog.length === 0}>Ajouter</button>
                {activeCatalog.length === 0 && <span className="text-xs" style={{ color: "var(--muted)" }}>Aucun tarif en {opp.currency} : configurez-le dans « Tarifs et réglages ».</span>}
              </form>
              <form action={addDiscountLine} className="grid content-start gap-2 rounded-md border p-3 text-sm" style={border}>
                <strong>Appliquer une remise du catalogue</strong>
                <input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="versionId" value={v.id} />
                <select name="discountCode" required className={field} style={border} aria-label="Remise">{activeDiscounts.map((d) => <option key={d.code} value={d.code}>{d.label} — {d.percentBps / 100} %</option>)}</select>
                <button type="submit" className={btn} style={border} disabled={activeDiscounts.length === 0}>Appliquer</button>
              </form>
              <form action={addFreeLine} className="grid content-start gap-2 rounded-md border p-3 text-sm" style={border}>
                <strong>Ligne hors catalogue (dérogation)</strong>
                <input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="versionId" value={v.id} />
                <input name="label" required placeholder="Libellé" className={field} style={border} />
                <div className="grid grid-cols-[1fr_5rem] gap-2"><input name="amount" required placeholder={`Prix unitaire (${opp.currency})`} inputMode="decimal" className={field} style={border} /><input type="number" name="quantity" min={1} defaultValue={1} className={field} style={border} aria-label="Quantité" /></div>
                <input name="reason" required placeholder="Justification (consignée)" className={field} style={border} />
                <button type="submit" className={btn} style={border}>Ajouter</button>
              </form>
            </div>

            {openUnpriced.length > 0 && <p className="text-sm text-amber-700 dark:text-amber-300">Des prestations restent « à chiffrer » (points bloquants ouverts) : levez-les avant la validation.</p>}
            <div className="flex flex-wrap gap-2">
              <form action={validateVersion}><input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="versionId" value={v.id} /><button type="submit" className={btnStrong} style={border}>Valider ce devis (contenu et prix figés)</button></form>
              <form action={withdrawVersion}><input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="versionId" value={v.id} /><button type="submit" className={btn} style={border}>Retirer ce brouillon</button></form>
            </div>
          </div>
        )}

        {v.status === "validated" && !terminal && (
          <form action={markQuoteSent} className="grid gap-2 border-t pt-3 text-sm" style={border}>
            <input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="versionId" value={v.id} />
            <p style={{ color: "var(--muted)" }}>La plateforme n&apos;envoie jamais le devis : envoyez-le vous-même (PDF ou impression), puis déclarez-le.</p>
            <label className="flex items-start gap-2"><input type="checkbox" name="confirm" value="yes" className="mt-1" /> Je déclare avoir envoyé moi-même cette version exacte du devis au client.</label>
            <div className="flex flex-wrap gap-2"><button type="submit" className={btnStrong} style={border}>Déclarer « envoyé manuellement »</button></div>
          </form>
        )}
        {v.status === "sent_manually" && !terminal && (
          <form action={recordDecision} className="grid gap-2 border-t pt-3 text-sm" style={border}>
            <strong>Réponse du client à cette version</strong>
            <input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="versionId" value={v.id} />
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="grid gap-1">Décision<select name="decision" className={field} style={border}><option value="accepted">Acceptée</option><option value="refused">Refusée</option></select></label>
              <label className="grid gap-1">Donnée par<input name="decidedByName" required className={field} style={border} /></label>
              <label className="grid gap-1">Canal<select name="channel" className={field} style={border}>{DECISION_CHANNELS.map((c) => <option key={c} value={c}>{DECISION_CHANNEL_LABEL[c]}</option>)}</select></label>
            </div>
            <label className="grid gap-1">Preuve (message, courriel, signature : ce que le client a effectivement dit)<textarea name="evidence" rows={2} required className={field} style={border} /></label>
            <label className="flex items-start gap-2"><input type="checkbox" name="confirm" value="yes" className="mt-1" /> J&apos;atteste que le client a donné cette réponse (l&apos;agent n&apos;accepte jamais un devis à sa place).</label>
            <div><button type="submit" className={btnStrong} style={border}>Enregistrer la réponse du client</button></div>
          </form>
        )}
      </article>
    );
  };

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <nav aria-label="Fil d'Ariane" className="text-sm"><Link href="/sales" className="underline" style={{ color: "var(--muted)" }}>← Ventes</Link></nav>
      <header className="grid gap-2">
        <h1 className="text-2xl font-semibold">{businessName}</h1>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <StatusChip status={opp.status} />
          <span style={{ color: "var(--muted)" }}>Devise {opp.currency} · acompte minimal {opp.depositBps / 100} % · ouverte le {frDate(opp.createdAt)}</span>
          <Link href={`/outreach/${opp.businessId}`} className="underline">Fiche Outreach</Link>
        </div>
        {opp.lostReason && <p className="text-sm">Motif de perte : {opp.lostReason}</p>}
        {opp.cancelReason && <p className="text-sm">Motif d&apos;annulation : {opp.cancelReason}</p>}
        <p className="rounded-md border px-3 py-2 text-sm" style={{ ...border, background: "var(--surface)" }}>
          <strong>Aucun paiement n&apos;est encaissé, confirmé ni transféré par la plateforme.</strong>{" "}
          <span style={{ color: "var(--muted)" }}>Seul un humain déclare un paiement, vérifie le montant sur le relevé et le confirme ; une preuve du client n&apos;est pas une confirmation bancaire. Un devis validé ne change plus : toute modification crée une nouvelle version.</span>
        </p>
      </header>

      {sp.error && <p role="alert" className="rounded-md border border-rose-600/50 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">{sp.error}</p>}
      {sp.ok && <p role="status" className="rounded-md border border-emerald-600/40 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">{sp.ok}</p>}

      {!terminal && (
        <Block id="next" title="Prochaines étapes" hint="Ce que l'agent peut préparer, et les actes réservés à un humain.">
          <div className="flex flex-wrap items-start gap-2">
            <form action={qualify}><input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="businessId" value={opp.businessId} /><button type="submit" className={btn} style={border}>Mettre à jour la qualification (agent)</button></form>
            {["proposal_to_prepare", "needs_identified"].includes(opp.status) && (
              <form action={prepareProposal} className="flex flex-wrap items-center gap-2">
                <input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="businessId" value={opp.businessId} />
                {hasQuote && <input type="hidden" name="force" value="1" />}
                <select name="discount" className={`${field} w-auto`} style={border} aria-label="Remise à proposer"><option value="">Aucune remise</option>{discounts.filter((d) => d.active && d.agentApplicable).map((d) => <option key={d.code} value={d.code}>{d.label} ({d.percentBps / 100} %)</option>)}</select>
                <button type="submit" className={btnStrong} style={border}>{hasQuote ? "Régénérer un brouillon (agent)" : "Préparer le devis (agent)"}</button>
              </form>
            )}
            {["deposit_confirmed", "ready_for_onboarding", "balance_expected", "paid_in_full"].includes(opp.status) && (
              <form action={prepareHandoff}><input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="businessId" value={opp.businessId} /><button type="submit" className={btnStrong} style={border}>Préparer le dossier de transfert (agent)</button></form>
            )}
          </div>
          {missingProposal.length > 0 && <p className="text-sm text-amber-700 dark:text-amber-300">Avant tout devis, confirmez avec le client : {missingProposal.map((f) => FIELD_LABEL[f]).join(", ")}.</p>}
          {targets.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {targets.map((t) => (
                <form key={t} action={transition} title={TARGET_HELP[t]}>
                  <input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="to" value={t} />
                  <button type="submit" className={btn} style={border}>Passer à « {STATUS_LABEL[t]} »</button>
                </form>
              ))}
            </div>
          )}
          {(canSalesTransition(opp.status, "lost", true) || canSalesTransition(opp.status, "cancelled", true)) && (
            <details>
              <summary className="cursor-pointer text-sm underline">Clore cette opportunité (perdue / annulée)</summary>
              <form action={transition} className="mt-2 grid gap-2 rounded-md border p-3 text-sm sm:max-w-xl" style={border}>
                <input type="hidden" name="opportunityId" value={id} />
                <label className="grid gap-1">Issue<select name="to" className={field} style={border}>
                  {canSalesTransition(opp.status, "lost", true) && <option value="lost">Perdue (le client ne donne pas suite)</option>}
                  {canSalesTransition(opp.status, "cancelled", true) && <option value="cancelled">Annulée</option>}
                </select></label>
                <label className="grid gap-1">Motif<input name="reason" required className={field} style={border} /></label>
                <label className="flex items-start gap-2"><input type="checkbox" name="confirm" value="yes" className="mt-1" /> Je confirme cette clôture (définitive).</label>
                <div><button type="submit" className={btn} style={border}>Clore</button></div>
              </form>
            </details>
          )}
        </Block>
      )}

      <Block id="prospect" title="Profil du prospect et historique Outreach" hint="Faits issus du prospecteur et de l'approche : rien n'est inventé ici.">
        <div className="grid gap-4 md:grid-cols-2">
          <dl className="grid gap-1 text-sm">
            <div><dt className="inline" style={{ color: "var(--muted)" }}>Secteur : </dt><dd className="inline">{record?.sector ?? "inconnu"}</dd></div>
            {record?.contacts.map((c, i) => <div key={i}><dt className="inline" style={{ color: "var(--muted)" }}>{c.channel} : </dt><dd className="inline">{c.value}{c.optedOut ? " (désinscrit)" : ""}</dd></div>)}
          </dl>
          <div className="grid gap-1 text-sm">
            {comms.length === 0 && messages.length === 0 && <p style={{ color: "var(--muted)" }}>Aucun échange enregistré.</p>}
            {comms.map((c) => <p key={c.id}><span style={{ color: "var(--muted)" }}>{frDate(c.occurredAt)} · {c.direction === "inbound" ? "reçu" : "envoyé"} ({CHANNEL_LABEL[c.channel]})</span> — {c.summary}</p>)}
            {messages.filter((m) => m.status !== "superseded").slice(0, 6).map((m) => <p key={m.id} style={{ color: "var(--muted)" }}>Message {CHANNEL_LABEL[m.channel]} : {MESSAGE_STATUS_LABEL[m.status]}</p>)}
          </div>
        </div>
      </Block>

      <Block id="needs" title="Besoins du client et qualification" hint="Confirmé = dit par le client et saisi par un humain. Déduit = tiré d'une donnée existante, à confirmer. Inconnu = non établi : rien n'est inventé.">
        <div className="relative overflow-x-auto rounded-lg border" style={border}>
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead style={{ background: "var(--surface)", color: "var(--muted)" }}><tr><th scope="col" className="px-3 py-2 font-medium">Information</th><th scope="col" className="px-3 py-2 font-medium">Valeur</th><th scope="col" className="px-3 py-2 font-medium">Statut</th><th scope="col" className="px-3 py-2 font-medium">Source</th><th scope="col" className="px-3 py-2"><span className="sr-only">Action</span></th></tr></thead>
            <tbody>
              {FIELDS.map((f: RequirementField) => {
                const r = reqByField.get(f);
                const st = r?.status ?? "unknown";
                return (
                  <tr key={f} className="border-t align-top" style={border}>
                    <td className="px-3 py-2">{FIELD_LABEL[f]}{REQUIRED_FOR_PROPOSAL.includes(f) && <span className="text-xs" style={{ color: "var(--muted)" }}> · requis pour le devis</span>}{!REQUIRED_FOR_PROPOSAL.includes(f) && REQUIRED_FOR_HANDOFF.includes(f) && <span className="text-xs" style={{ color: "var(--muted)" }}> · requis pour le transfert</span>}</td>
                    <td className="px-3 py-2 break-words">{f === "project_type" && typeof r?.value === "string" ? (PROJECT_TYPE_LABEL as Record<string, string>)[r.value] ?? r.value : show(r?.value)}</td>
                    <td className="px-3 py-2"><span className={`chip ${REQ_CLS[st]}`}>{REQ_STATUS_LABEL[st]}</span></td>
                    <td className="px-3 py-2 text-xs" style={{ color: "var(--muted)" }}>{r ? `${SRC_LABEL[r.sourceKind] ?? r.sourceKind}${r.sourceRef ? ` — ${r.sourceRef}` : ""}${r.note ? ` (${r.note})` : ""}` : "—"}</td>
                    <td className="px-3 py-2 text-right">{st === "confirmed" && !terminal && <form action={markUnknown}><input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="field" value={f} /><button type="submit" className="text-xs underline">Retirer</button></form>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!terminal && (
          <form action={confirmRequirement} className="grid gap-2 rounded-lg border p-4 text-sm lg:grid-cols-[12rem_minmax(0,1fr)_12rem] lg:items-end" style={border}>
            <input type="hidden" name="opportunityId" value={id} />
            <label className="grid gap-1">Information à confirmer<select name="field" className={field} style={border}>{FIELDS.map((f) => <option key={f} value={f}>{FIELD_LABEL[f]}</option>)}</select></label>
            <label className="grid gap-1">Valeur (types de site : showcase, ecommerce, booking, hotel, restaurant, services, professional, catalog, custom ; listes séparées par des virgules ; coordonnées « canal:valeur ; … » ; budget « 1000000 GNF »)
              <input name="value" required className={field} style={border} /></label>
            <label className="grid gap-1">Source<select name="source" className={field} style={border}><option value="client_statement">Dit par le client</option><option value="human_entry">Constat d&apos;un humain</option></select></label>
            <label className="grid gap-1 lg:col-span-2">Référence de la source (message, appel, date)<input name="sourceRef" className={field} style={border} /></label>
            <label className="grid gap-1">Note<input name="note" className={field} style={border} /></label>
            <div><button type="submit" className={btnStrong} style={border}>Confirmer cette information</button></div>
          </form>
        )}
      </Block>

      <Block id="terms" title="Opportunité" hint="Devise et acompte se fixent avant le premier devis, puis ne changent plus (le devis reprend les tarifs de sa devise : aucune conversion).">
        {!hasQuote && !terminal ? (
          <form action={changeTerms} className="flex flex-wrap items-end gap-3 text-sm">
            <input type="hidden" name="opportunityId" value={id} />
            <label className="grid gap-1">Devise<select name="currency" defaultValue={opp.currency} className={`${field} w-32`} style={border}>{currencies.filter((c) => c.active).map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}</select></label>
            <label className="grid gap-1">Acompte minimal (%)<input type="number" name="depositPercent" min={50} max={100} step="0.01" defaultValue={opp.depositBps / 100} className={`${field} w-32`} style={border} /></label>
            <button type="submit" className={btn} style={border}>Enregistrer</button>
          </form>
        ) : <p className="text-sm">Devise : {opp.currency} · acompte minimal : {opp.depositBps / 100} %.</p>}
      </Block>

      <Block id="quotes" title="Offres et devis" hint="Un devis par opportunité, plusieurs versions. Une version validée garde son contenu et son prix exacts ; la plateforme n'envoie jamais un devis.">
        {versions.length === 0 ? <p className="text-sm" style={{ color: "var(--muted)" }}>Aucun devis. {missingProposal.length === 0 ? "Les informations requises sont confirmées : l'agent peut préparer un brouillon." : "Confirmez d'abord les informations requises."}</p>
          : <div className="grid gap-4">{[...versions].sort((a, b) => b.version - a.version).map(quoteCard)}</div>}
        {sentOrLater.length > 0 && opp.status === "proposal_to_prepare" && versions[0] && (
          <form action={reviseVersion}><input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="versionId" value={[...versions].sort((a, b) => b.version - a.version)[0]!.id} /><button type="submit" className={btn} style={border}>Créer une nouvelle version à partir de la dernière</button></form>
        )}
      </Block>

      <Block id="negotiation" title="Négociation" hint="Demandes du client, contre-propositions, concessions : tout reste consigné. Aucune remise n'est accordée par l'agent hors catalogue.">
        {notes.length === 0 ? <p className="text-sm" style={{ color: "var(--muted)" }}>Aucune note.</p> : (
          <ul className="grid gap-2 text-sm">{notes.map((n) => <li key={n.id} className="rounded-md border px-3 py-2" style={border}><span className="text-xs" style={{ color: "var(--muted)" }}>{frDate(n.createdAt)} · {(NEGOTIATION_LABEL as Record<string, string>)[n.kind] ?? n.kind}{n.humanAuthor ? "" : " (agent)"}</span><div>{n.body}</div></li>)}</ul>
        )}
        {!terminal && (
          <form action={addNote} className="grid gap-2 text-sm sm:grid-cols-[14rem_minmax(0,1fr)_auto] sm:items-end">
            <input type="hidden" name="opportunityId" value={id} />
            <label className="grid gap-1">Nature<select name="kind" className={field} style={border}><option value="client_request">Demande du client</option><option value="counter_offer">Contre-proposition</option><option value="concession">Concession de l&apos;agence</option><option value="our_response">Réponse de l&apos;agence</option></select></label>
            <label className="grid gap-1">Note<input name="body" required className={field} style={border} /></label>
            <button type="submit" className={btn} style={border}>Ajouter</button>
          </form>
        )}
        <div className="grid gap-2">
          <h3 className="font-medium">Points bloquants</h3>
          {blockers.length === 0 ? <p className="text-sm" style={{ color: "var(--muted)" }}>Aucun point bloquant.</p> : (
            <ul className="grid gap-2 text-sm">
              {blockers.map((b) => (
                <li key={b.id} className="rounded-md border px-3 py-2" style={border}>
                  <div className="flex flex-wrap items-center justify-between gap-2"><span><strong>{b.label}</strong> <span className={`chip ${b.status === "open" ? "chip-needs_improvement" : "chip-excellent"}`}>{b.status === "open" ? "ouvert" : "levé"}</span> <span className="text-xs" style={{ color: "var(--muted)" }}>ouvert par {b.openedByKind === "agent" ? "l'agent" : "un humain"} le {frDate(b.openedAt)}</span></span></div>
                  {b.detail && <div style={{ color: "var(--muted)" }}>{b.detail}</div>}
                  {b.resolutionNote && <div className="text-xs">Résolution : {b.resolutionNote}</div>}
                  {b.status === "open" && !terminal && (
                    <form action={resolveBlocker} className="mt-2 flex flex-wrap items-end gap-2"><input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="blockerId" value={b.id} /><input name="note" required placeholder="Comment il est levé" className={`${field} max-w-md`} style={border} /><button type="submit" className={btn} style={border}>Lever</button></form>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!terminal && (
            <form action={addBlocker} className="grid gap-2 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"><input type="hidden" name="opportunityId" value={id} /><label className="grid gap-1">Intitulé<input name="label" required className={field} style={border} /></label><label className="grid gap-1">Détail<input name="detail" className={field} style={border} /></label><button type="submit" className={btn} style={border}>Ouvrir un point</button></form>
          )}
        </div>
      </Block>

      <Block id="payments" title="Paiements" hint={`Acompte d'au moins ${opp.depositBps / 100} % confirmé par un humain avant tout démarrage ; solde confirmé avant la mise en ligne finale.`}>
        {!accepted || !summary ? <p className="text-sm" style={{ color: "var(--muted)" }}>Aucun devis accepté : aucun paiement ne peut être déclaré.</p> : (
          <>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-y py-4 sm:grid-cols-5" style={border}>
              {[
                ["Total du devis accepté", fmt(summary.total)],
                [`Acompte requis (${opp.depositBps / 100} %)`, fmt(summary.depositRequired)],
                ["Confirmé par un humain", `${fmt(summary.confirmedPaid)} (${summary.percentPaid} %)`],
                ["Déclaré, non vérifié", fmt(summary.pendingDeclared)],
                ["Reste à payer", fmt(summary.remaining)],
              ].map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-sm" style={{ color: "var(--muted)" }}>{k}</dt><dd className="break-words font-semibold tabular-nums">{v}</dd></div>)}
            </dl>
            <p className="text-sm">{summary.depositConfirmed ? "Acompte confirmé : le projet peut être transmis à l'onboarding." : `Acompte non confirmé : il manque ${fmt(summary.depositRemaining)}. Rien ne démarre avant.`} {summary.fullyPaid ? "Paiement complet confirmé." : "Livraison finale bloquée tant que le solde n'est pas confirmé."}</p>
          </>
        )}
        <p className="rounded-md border px-3 py-2 text-xs" style={{ ...border, background: "var(--surface)" }}>{PROOF_NOTICE}</p>
        {payments.length > 0 && (
          <ul className="grid gap-3">
            {payments.map((p) => (
              <li key={p.id} className="grid gap-2 rounded-lg border p-3 text-sm" style={border}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span><strong>{p.kind === "deposit" ? "Acompte" : "Solde"}</strong> déclaré : {fmt(p.amount)} · {activeMethods.concat(methods).find((m) => m.code === p.methodCode)?.label ?? p.methodCode} · réf. <code>{p.reference}</code></span>
                  <PaymentChip status={p.status} />
                </div>
                <p className="text-xs" style={{ color: "var(--muted)" }}>Déclaré le {frDate(p.declaredAt)}{p.payerName ? ` · payeur : ${p.payerName}` : ""}{p.occurredOn ? ` · effectué le ${p.occurredOn}` : ""}{p.proofDocumentId ? " · pièce jointe (preuve du client, non bancaire)" : " · aucune pièce jointe"}</p>
                {p.status === "confirmed" && <p>Confirmé : <strong>{fmt(p.confirmedAmount ?? 0)}</strong> — vérifié par : {p.verificationMethod ? VERIFICATION_LABEL[p.verificationMethod] : "?"} ({p.confirmedAt ? frDate(p.confirmedAt) : ""}){p.confirmationNote ? ` — ${p.confirmationNote}` : ""}</p>}
                {p.status === "rejected" && <p>Rejeté : {p.rejectionReason}</p>}
                {p.status === "declared" && !terminal && (
                  <div className="grid gap-3 border-t pt-3 lg:grid-cols-2" style={border}>
                    <form action={confirmPayment} className="grid gap-2">
                      <strong>Confirmer (acte humain, définitif)</strong>
                      <input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="paymentId" value={p.id} />
                      <label className="grid gap-1">Montant vérifié sur le relevé ({opp.currency})<input name="amount" required defaultValue={String(p.amount / 10 ** (cur?.minorUnits ?? 0))} inputMode="decimal" className={field} style={border} /></label>
                      <label className="grid gap-1">Vérifié par<select name="verification" className={field} style={border}>{VERIFICATION_METHODS.map((m) => <option key={m} value={m}>{VERIFICATION_LABEL[m]}</option>)}</select></label>
                      <label className="grid gap-1">Note<input name="note" className={field} style={border} /></label>
                      <label className="flex items-start gap-2"><input type="checkbox" name="confirm" value="yes" className="mt-1" /> J&apos;ai vérifié la réception de cet argent sur le relevé du compte ou de l&apos;opérateur.</label>
                      <div><button type="submit" className={btnStrong} style={border}>Confirmer le paiement</button></div>
                    </form>
                    <div className="grid content-start gap-3">
                      <form action={rejectPayment} className="grid gap-2">
                        <strong>Rejeter</strong>
                        <input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="paymentId" value={p.id} />
                        <input name="reason" required placeholder="Motif (introuvable sur le relevé…)" className={field} style={border} />
                        <div><button type="submit" className={btn} style={border}>Rejeter</button></div>
                      </form>
                      <form action={attachProof} encType="multipart/form-data" className="grid gap-2">
                        <strong>Joindre une preuve du client</strong>
                        <input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="paymentId" value={p.id} />
                        <input type="file" name="proof" accept="application/pdf,image/png,image/jpeg,image/webp" className="text-sm" aria-label="Preuve de paiement" />
                        <div><button type="submit" className={btn} style={border}>Joindre</button></div>
                      </form>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {accepted && !terminal && ["deposit_expected", "deposit_partial", "deposit_confirmed", "ready_for_onboarding", "balance_expected"].includes(opp.status) && (
          <form action={declarePayment} encType="multipart/form-data" className="grid gap-2 rounded-lg border p-4 text-sm sm:grid-cols-2 lg:grid-cols-3" style={border}>
            <strong className="sm:col-span-2 lg:col-span-3">Déclarer un paiement reçu (il ne compte pas tant qu&apos;il n&apos;est pas confirmé)</strong>
            <input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="versionId" value={accepted.id} />
            <label className="grid gap-1">Nature<select name="kind" className={field} style={border}><option value="deposit">Acompte</option><option value="balance">Solde</option></select></label>
            <label className="grid gap-1">Moyen de paiement<select name="method" className={field} style={border}>{activeMethods.map((m) => <option key={m.code} value={m.code}>{m.label}</option>)}</select></label>
            <label className="grid gap-1">Référence de l&apos;opération<input name="reference" required className={field} style={border} /></label>
            <label className="grid gap-1">Montant déclaré ({opp.currency})<input name="amount" required inputMode="decimal" className={field} style={border} /></label>
            <label className="grid gap-1">Payeur<input name="payerName" className={field} style={border} /></label>
            <label className="grid gap-1">Date de l&apos;opération<input type="date" name="occurredOn" className={field} style={border} /></label>
            <label className="grid gap-1 sm:col-span-2 lg:col-span-3">Pièce jointe (preuve du client : PDF, PNG, JPEG, WebP, 5 Mo)<input type="file" name="proof" accept="application/pdf,image/png,image/jpeg,image/webp" className="text-sm" /></label>
            <div className="sm:col-span-2 lg:col-span-3"><button type="submit" className={btnStrong} style={border}>Déclarer le paiement</button></div>
          </form>
        )}
        {activeMethods.length > 0 && <details><summary className="cursor-pointer text-sm underline">Moyens de paiement acceptés</summary><ul className="mt-2 grid gap-1 text-sm">{activeMethods.map((m) => <li key={m.code}><strong>{m.label}</strong>{m.instructions ? ` — ${m.instructions}` : ""}</li>)}</ul></details>}
      </Block>

      <Block id="handoff" title="Transfert vers Client Onboarding" hint="Conditions : devis accepté, accord enregistré, acompte confirmé par un humain, informations du projet confirmées, points bloquants levés. Aucune infrastructure n'est créée ici.">
        {missingHandoff.length > 0 && <p className="text-sm text-amber-700 dark:text-amber-300">Informations encore à confirmer pour le transfert : {missingHandoff.map((f) => FIELD_LABEL[f]).join(", ")}.</p>}
        {openBlockers.length > 0 && <p className="text-sm text-amber-700 dark:text-amber-300">{openBlockers.length} point(s) bloquant(s) ouvert(s).</p>}
        {handoffs.length === 0 ? <p className="text-sm" style={{ color: "var(--muted)" }}>Aucun dossier préparé.</p> : (
          <ul className="grid gap-3">
            {handoffs.map((h) => (
              <li key={h.id} className="grid gap-2 rounded-lg border p-3 text-sm" style={border}>
                <div className="flex flex-wrap items-center justify-between gap-2"><span><strong>Dossier {h.contractVersion}</strong> · préparé par {h.preparedByKind === "agent" ? "l'agent" : "un humain"} le {frDate(h.createdAt)} · empreinte {h.dossierHash.slice(0, 12)}…</span><span className={`chip ${h.status === "validated" ? "chip-excellent" : h.status === "draft" ? "chip-needs_improvement" : "chip-unknown"}`}>{h.status === "validated" ? "Validé par un humain" : h.status === "draft" ? "Brouillon" : h.status === "superseded" ? "Remplacé" : "Retiré"}</span></div>
                <details><summary className="cursor-pointer underline">Contenu du dossier</summary><pre className="mt-2 max-h-96 overflow-auto rounded-md border p-3 text-xs" style={border}>{JSON.stringify(h.dossier, null, 2)}</pre></details>
                {h.status === "draft" && !terminal && (
                  <div className="flex flex-wrap items-end gap-3">
                    <form action={validateHandoff} className="grid gap-2"><input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="handoffId" value={h.id} /><label className="flex items-start gap-2"><input type="checkbox" name="confirm" value="yes" className="mt-1" /> J&apos;ai relu ce dossier : il est complet et fidèle au devis accepté.</label><div><button type="submit" className={btnStrong} style={border}>Valider le transfert</button></div></form>
                    <form action={withdrawHandoff}><input type="hidden" name="opportunityId" value={id} /><input type="hidden" name="handoffId" value={h.id} /><button type="submit" className={btn} style={border}>Retirer</button></form>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block id="documents" title="Documents" hint="Pièces jointes enregistrées (preuves du client, non bancaires). Téléchargement uniquement.">
        {documents.length === 0 ? <p className="text-sm" style={{ color: "var(--muted)" }}>Aucun document.</p> : (
          <ul className="grid gap-1 text-sm">{documents.map((d) => <li key={d.id}><a href={`/sales/${id}/document/${d.id}`} className="underline">{d.filename}</a> <span className="text-xs" style={{ color: "var(--muted)" }}>· {d.kind} · {(d.sizeBytes / 1024).toFixed(0)} Ko · SHA-256 {d.sha256.slice(0, 12)}… · {frDate(d.createdAt)}</span></li>)}</ul>
        )}
      </Block>

      <Block id="history" title="Historique complet" hint="Ajout seul : chaque acte est consigné avec son auteur, humain ou agent. Il ne se modifie ni ne s'efface.">
        <div className="relative overflow-x-auto rounded-lg border" style={border}>
          <table className="w-full min-w-[40rem] text-left text-xs">
            <thead style={{ background: "var(--surface)", color: "var(--muted)" }}><tr><th scope="col" className="px-3 py-2 font-medium">Date</th><th scope="col" className="px-3 py-2 font-medium">Acte</th><th scope="col" className="px-3 py-2 font-medium">Auteur</th><th scope="col" className="px-3 py-2 font-medium">Détail</th></tr></thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id} className="border-t align-top" style={border}>
                  <td className="whitespace-nowrap px-3 py-1.5">{frDate(e.createdAt)}</td>
                  <td className="px-3 py-1.5">{e.entity} · {e.action}</td>
                  <td className="px-3 py-1.5">{e.actorKind === "human" ? "humain" : e.actorKind === "agent" ? "agent" : "système"}</td>
                  <td className="break-all px-3 py-1.5" style={{ color: "var(--muted)" }}>{Object.keys(e.data).length ? JSON.stringify(e.data).slice(0, 200) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Block>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
