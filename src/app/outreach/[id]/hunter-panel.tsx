import { loadIntegrationsConfig } from "@/integrations/config";
import { hunterEligibility } from "@/integrations/hunter";
import { EventsQuotaLedger, QuotaGuard } from "@/integrations/quota";
import { HUNTER_CREDITS, quotaRules } from "@/integrations/rules";
import type { SqlClient } from "@/db/sql";
import { SubmitButton } from "@/components/ui/submit-button";
import { Notice } from "@/components/ui/notice";
import { findEmail } from "../actions";

const fr = (iso: string) => new Date(iso).toLocaleDateString("fr-FR", { day: "2-digit", month: "short", year: "numeric" });

/** Bloc « Trouver l'e-mail » de la fiche prospect. Lecture seule ici : la recherche ne part que par le bouton (action humaine explicite). */
export async function HunterPanel({ db, businessId }: { db: SqlClient; businessId: string }) {
  const cfg = loadIntegrationsConfig(process.env);
  const el = await hunterEligibility(db, cfg.hunter, businessId);
  const usage = (await new QuotaGuard(new EventsQuotaLedger(db), quotaRules(cfg, 20)).usage()).find((u) => u.service === HUNTER_CREDITS);
  const worst = cfg.hunter.maxEmailsPerDomain;
  const exhausted = !!usage && usage.used + worst > usage.limit;
  return (
    <div className="grid gap-3 rounded-lg border p-4 text-sm" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
      <p>Recherche d&apos;adresses e-mail professionnelles du site <strong className="break-all">{el.domain ?? "inconnu"}</strong> avec Hunter (offre gratuite). <strong>Rien n&apos;est automatique</strong> : la recherche ne part que si vous cliquez.</p>
      <dl className="grid grid-cols-[10rem_minmax(0,1fr)] gap-x-3 gap-y-1">
        <dt className="text-muted">Crédits ce mois-ci</dt><dd>{usage ? `${usage.used} / ${usage.limit} (plafond WebAI ; maximum de l'offre : 50)` : "—"}</dd>
        <dt className="text-muted">Coût maximal</dt><dd>jusqu&apos;à {worst} crédit(s) ; le compteur réel de Hunter est lu avant et après</dd>
        <dt className="text-muted">Dernière recherche</dt><dd>{el.lastLookup ? `${fr(el.lastLookup.at)} : ${el.lastLookup.stored} adresse(s) enregistrée(s), ${el.lastLookup.credits} crédit(s)` : "jamais"}</dd>
      </dl>
      {!el.allowed && <Notice tone="info">{el.reason}</Notice>}
      {el.allowed && exhausted && <Notice tone="warn">Plafond de crédits du mois atteint : la recherche est bloquée jusqu&apos;au mois prochain. Rien ne sera facturé.</Notice>}
      <form action={findEmail}>
        <input type="hidden" name="businessId" value={businessId} />
        <SubmitButton variant="primary" disabled={!el.allowed || exhausted} pendingLabel="Recherche en cours…">Trouver l&apos;e-mail (jusqu&apos;à {worst} crédit{worst > 1 ? "s" : ""})</SubmitButton>
      </form>
    </div>
  );
}
