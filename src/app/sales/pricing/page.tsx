import Link from "next/link";
import { SalesRepository } from "@/agents/sales-manager/repository";
import { BILLING_LABEL, PRICE_KINDS, PRICE_KIND_LABEL, PROJECT_TYPES, PROJECT_TYPE_LABEL } from "@/agents/sales-manager/types";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { saveCurrency, saveDiscount, saveItem, saveMethod, savePrice, saveSettings } from "../actions";
import { border, btn, btnStrong, field, money } from "../ui";

export const dynamic = "force-dynamic";

function Block({ id, title, hint, children }: { id: string; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="grid min-w-0 gap-3">
      <div><h2 id={id} className="text-lg font-semibold">{title}</h2>{hint && <p className="text-sm" style={{ color: "var(--muted)" }}>{hint}</p>}</div>
      {children}
    </section>
  );
}

/** Configuration commerciale : l'administrateur fixe les tarifs. L'agent n'en invente aucun et ne peut rien modifier ici. */
export default async function PricingPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { db } = await getAppDb();
  const repo = new SalesRepository(asRole(db, "app_prospecting"));
  const [currencies, catalog, discounts, methods, settings] = await Promise.all([repo.currencies(), repo.catalog(), repo.discounts(), repo.paymentMethods(), repo.settings()]);
  const active = currencies.filter((c) => c.active);
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <nav aria-label="Fil d'Ariane" className="text-sm"><Link href="/sales" className="underline" style={{ color: "var(--muted)" }}>← Ventes</Link></nav>
      <header>
        <h1 className="text-2xl font-semibold">Tarifs et réglages</h1>
        <p className="mt-1 max-w-2xl text-sm" style={{ color: "var(--muted)" }}>
          Les prix sont ceux que <strong>vous</strong> fixez : l&apos;agent n&apos;en invente aucun et ne les modifie pas. Chaque devise a ses propres tarifs : aucun taux de change n&apos;est supposé,
          rien n&apos;est converti. Toute modification de tarif est consignée (ancien montant, nouveau montant, auteur).
        </p>
      </header>
      {sp.error && <p role="alert" className="rounded-md border border-rose-600/50 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">{sp.error}</p>}
      {sp.ok && <p role="status" className="rounded-md border border-emerald-600/40 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">{sp.ok}</p>}

      <Block id="settings" title="Réglages commerciaux">
        <form action={saveSettings} className="grid gap-3 rounded-lg border p-4 text-sm sm:grid-cols-2 lg:grid-cols-3" style={border}>
          <label className="grid gap-1">Devise par défaut<select name="defaultCurrency" defaultValue={settings.defaultCurrency} className={field} style={border}>{active.map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}</select></label>
          <label className="grid gap-1">Acompte par défaut (%, minimum {settings.minDepositBps / 100} % non réductible)<input type="number" name="defaultDepositPercent" min={settings.minDepositBps / 100} max={100} step="0.01" defaultValue={settings.defaultDepositBps / 100} className={field} style={border} /></label>
          <label className="grid gap-1">Validité d&apos;un devis (jours)<input type="number" name="quoteValidityDays" min={1} max={365} defaultValue={settings.quoteValidityDays} className={field} style={border} /></label>
          <label className="grid gap-1">Remise maximale applicable par l&apos;agent (%)<input type="number" name="agentMaxDiscountPercent" min={0} max={100} step="0.01" defaultValue={settings.agentMaxDiscountBps / 100} className={field} style={border} /></label>
          <label className="grid gap-1">Délai de livraison par défaut (jours, vide = à convenir)<input type="number" name="defaultDeliveryDays" min={1} max={365} defaultValue={settings.defaultDeliveryDays ?? ""} className={field} style={border} /></label>
          <label className="flex items-center gap-2 self-end"><input type="checkbox" name="requireDistinctConfirmer" defaultChecked={settings.requireDistinctConfirmer} /> Le paiement doit être confirmé par un autre humain que le déclarant</label>
          <label className="grid gap-1 sm:col-span-2 lg:col-span-3">Conditions de règlement du solde<textarea name="balanceTerms" rows={2} required defaultValue={settings.balanceTerms} className={field} style={border} /></label>
          <label className="grid gap-1 sm:col-span-2 lg:col-span-3">Conditions particulières (reprises dans les nouveaux devis)<textarea name="particularConditions" rows={2} defaultValue={settings.particularConditions ?? ""} className={field} style={border} /></label>
          <div className="sm:col-span-2 lg:col-span-3"><button type="submit" className={btnStrong} style={border}>Enregistrer les réglages</button></div>
        </form>
      </Block>

      <Block id="catalog" title="Catalogue de prestations" hint="Un tarif par devise (en montant décimal : « 2 000 000 » pour le GNF, « 250,00 » pour l'USD ou l'EUR). Une prestation sans tarif dans une devise n'est pas proposée dans cette devise.">
        {catalog.length === 0 && <p className="rounded-lg border p-4 text-sm" style={{ ...border, color: "var(--muted)" }}>Le catalogue est vide : aucun prix n&apos;est pré-rempli. Ajoutez vos prestations ci-dessous ; sans tarif, l&apos;agent ne prépare aucun devis chiffré.</p>}
        <ul className="grid gap-3">
          {catalog.map((it) => (
            <li key={it.id} className="grid gap-3 rounded-lg border p-4 text-sm" style={border}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span><strong>{it.label}</strong> <code className="text-xs">{it.code}</code> <span className="text-xs" style={{ color: "var(--muted)" }}>· {PRICE_KIND_LABEL[it.kind]} · {BILLING_LABEL[it.billing]}{it.includedPages ? ` · ${it.includedPages} page(s) incluses` : ""}{it.projectTypes.length ? ` · ${it.projectTypes.map((t) => PROJECT_TYPE_LABEL[t]).join(", ")}` : ""}</span></span>
                <span className={`chip ${it.active ? "chip-excellent" : "chip-unknown"}`}>{it.active ? "actif" : "inactif"}</span>
              </div>
              <div className="flex flex-wrap gap-3">
                {active.map((c) => (
                  <form key={c.code} action={savePrice} className="flex items-end gap-2">
                    <input type="hidden" name="itemId" value={it.id} /><input type="hidden" name="currency" value={c.code} />
                    <label className="grid gap-0.5 text-xs">Tarif {c.code}{it.prices[c.code] !== undefined && <span style={{ color: "var(--muted)" }}> (actuel : {money(it.prices[c.code]!, currencies, c.code)})</span>}
                      <input name="amount" required inputMode="decimal" placeholder={it.prices[c.code] !== undefined ? String(it.prices[c.code]! / 10 ** c.minorUnits) : "non défini"} className={`${field} w-36`} style={border} />
                    </label>
                    <button type="submit" className={btn} style={border}>Fixer</button>
                  </form>
                ))}
              </div>
            </li>
          ))}
        </ul>
        <details className="rounded-lg border p-4" style={border}>
          <summary className="cursor-pointer text-sm font-medium underline">Ajouter ou modifier une prestation</summary>
          <form action={saveItem} className="mt-3 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
            <label className="grid gap-1">Code (existant = modification)<input name="code" required pattern="[a-z0-9_]{2,40}" className={field} style={border} /></label>
            <label className="grid gap-1">Libellé<input name="label" required className={field} style={border} /></label>
            <label className="grid gap-1">Nature<select name="kind" className={field} style={border}>{PRICE_KINDS.map((k) => <option key={k} value={k}>{PRICE_KIND_LABEL[k]}</option>)}</select></label>
            <label className="grid gap-1">Facturation<select name="billing" className={field} style={border}><option value="one_time">Ponctuelle</option><option value="monthly">Mensuelle</option><option value="yearly">Annuelle</option></select></label>
            <label className="grid gap-1">Unité<input name="unit" required defaultValue="unité" className={field} style={border} /></label>
            <label className="grid gap-1">Pages incluses (prestation de base)<input type="number" name="includedPages" min={0} className={field} style={border} /></label>
            <label className="grid gap-1">Quantité min.<input type="number" name="minQty" min={1} defaultValue={1} className={field} style={border} /></label>
            <label className="grid gap-1">Quantité max.<input type="number" name="maxQty" min={1} defaultValue={100} className={field} style={border} /></label>
            <label className="flex items-center gap-2 self-end"><input type="checkbox" name="active" defaultChecked /> Active</label>
            <fieldset className="sm:col-span-2 lg:col-span-3"><legend className="mb-1">Types de projet concernés (aucun = tous)</legend><div className="flex flex-wrap gap-3">{PROJECT_TYPES.map((t) => <label key={t} className="flex items-center gap-1"><input type="checkbox" name="projectTypes" value={t} /> {PROJECT_TYPE_LABEL[t]}</label>)}</div></fieldset>
            <label className="grid gap-1 sm:col-span-2 lg:col-span-3">Description<input name="description" className={field} style={border} /></label>
            <div className="sm:col-span-2 lg:col-span-3"><button type="submit" className={btnStrong} style={border}>Enregistrer la prestation</button></div>
          </form>
        </details>
      </Block>

      <Block id="discounts" title="Remises autorisées" hint="Seules ces remises existent. L'agent ne peut appliquer que celles marquées « applicable par l'agent », dans la limite du plafond ci-dessus.">
        <ul className="grid gap-1 text-sm">{discounts.map((d) => <li key={d.code}><strong>{d.label}</strong> <code className="text-xs">{d.code}</code> — {d.percentBps / 100} % · {d.agentApplicable ? "applicable par l'agent" : "humain seulement"} · {d.active ? "active" : "inactive"}</li>)}{discounts.length === 0 && <li style={{ color: "var(--muted)" }}>Aucune remise.</li>}</ul>
        <form action={saveDiscount} className="grid gap-3 rounded-lg border p-4 text-sm sm:grid-cols-2 lg:grid-cols-5 lg:items-end" style={border}>
          <label className="grid gap-1">Code<input name="code" required pattern="[a-z0-9_]{2,40}" className={field} style={border} /></label>
          <label className="grid gap-1">Libellé<input name="label" required className={field} style={border} /></label>
          <label className="grid gap-1">Pourcentage<input type="number" name="percent" min={0.01} max={100} step="0.01" required className={field} style={border} /></label>
          <div className="grid gap-1"><label className="flex items-center gap-2"><input type="checkbox" name="agentApplicable" /> Applicable par l&apos;agent</label><label className="flex items-center gap-2"><input type="checkbox" name="active" defaultChecked /> Active</label></div>
          <button type="submit" className={btn} style={border}>Enregistrer la remise</button>
        </form>
      </Block>

      <Block id="methods" title="Moyens de paiement" hint="Instructions affichées à l'équipe. N'inscrivez ici aucun identifiant de connexion ; aucun paiement n'est exécuté par la plateforme.">
        <ul className="grid gap-1 text-sm">{methods.map((m) => <li key={m.code}><strong>{m.label}</strong> <code className="text-xs">{m.code}</code> · {m.active ? "actif" : "inactif"}{m.instructions ? ` — ${m.instructions}` : ""}</li>)}</ul>
        <form action={saveMethod} className="grid gap-3 rounded-lg border p-4 text-sm sm:grid-cols-2 lg:grid-cols-4 lg:items-end" style={border}>
          <label className="grid gap-1">Code<input name="code" required pattern="[a-z0-9_]{2,40}" className={field} style={border} /></label>
          <label className="grid gap-1">Libellé<input name="label" required className={field} style={border} /></label>
          <label className="grid gap-1">Type<select name="kind" className={field} style={border}><option value="bank_transfer">Virement bancaire</option><option value="mobile_money">Mobile Money</option><option value="orange_money">Orange Money</option><option value="other">Autre</option></select></label>
          <label className="flex items-center gap-2"><input type="checkbox" name="active" defaultChecked /> Actif</label>
          <label className="grid gap-1 sm:col-span-2 lg:col-span-3">Instructions<input name="instructions" className={field} style={border} /></label>
          <button type="submit" className={btn} style={border}>Enregistrer</button>
        </form>
      </Block>

      <Block id="currencies" title="Devises" hint="GNF, USD et EUR sont prévues. Aucun taux de change : chaque devise se tarife séparément.">
        <ul className="grid gap-1 text-sm">{currencies.map((c) => <li key={c.code}><strong>{c.code}</strong> — {c.name} ({c.symbol}, {c.minorUnits} décimale(s)) · {c.active ? "active" : "inactive"}</li>)}</ul>
        <form action={saveCurrency} className="grid gap-3 rounded-lg border p-4 text-sm sm:grid-cols-2 lg:grid-cols-5 lg:items-end" style={border}>
          <label className="grid gap-1">Code ISO<input name="code" required pattern="[A-Z]{3}" className={field} style={border} /></label>
          <label className="grid gap-1">Nom<input name="name" required className={field} style={border} /></label>
          <label className="grid gap-1">Symbole<input name="symbol" required className={field} style={border} /></label>
          <label className="grid gap-1">Décimales<input type="number" name="minorUnits" min={0} max={3} defaultValue={2} className={field} style={border} /></label>
          <div className="flex items-center gap-3"><label className="flex items-center gap-2"><input type="checkbox" name="active" defaultChecked /> Active</label><button type="submit" className={btn} style={border}>Enregistrer</button></div>
        </form>
      </Block>
    </div>
  );
}
