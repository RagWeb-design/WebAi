import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { loadIntegrationsConfig } from "@/integrations/config";
import { EventsQuotaLedger, QuotaGuard, type QuotaUsage } from "@/integrations/quota";
import { quotaRules } from "@/integrations/rules";
import { Badge } from "@/components/ui/badge";
import { Notice } from "@/components/ui/notice";
import { PageHeader, Section } from "@/components/ui/page";
import { countTodo, evaluateReadiness, type ReadinessStatus } from "@/workspace/readiness";

export const dynamic = "force-dynamic";
export const metadata = { title: "Configuration" };

const BADGE: Record<ReadinessStatus, { label: string; tone: "ok" | "warn" | "info" | "neutral" }> = {
  ok: { label: "Configuré", tone: "ok" },
  todo: { label: "À renseigner", tone: "warn" },
  manual: { label: "À confirmer", tone: "info" },
  test: { label: "Données de test", tone: "info" },
  off: { label: "Désactivé", tone: "neutral" },
};

/** Lecture seule : état de préparation de la plateforme. Aucune valeur n'est modifiable ici et aucune clé n'est affichée. */
async function loadUsage(): Promise<QuotaUsage[] | null> {
  try {
    const { db } = await getAppDb();
    const cfg = loadIntegrationsConfig(process.env);
    const cap = Math.max(1, Math.min(100, Math.floor(Number(process.env["OVERPASS_DAILY_REQUEST_CAP"] ?? 20)) || 20));
    return await new QuotaGuard(new EventsQuotaLedger(asRole(db, "app_prospecting")), quotaRules(cfg, cap)).usage();
  } catch {
    return null; // base indisponible : la page reste lisible
  }
}

export default async function ConfigurationPage() {
  const sections = evaluateReadiness(process.env);
  const usage = await loadUsage();
  const todo = countTodo(sections);
  return (
    <div className="grid min-w-0 gap-6 [&>*]:min-w-0">
      <PageHeader
        title="Configuration"
        description="Ce qui est réellement configuré et ce qui reste à décider avant que la plateforme soit opérationnelle. Les valeurs se définissent dans les variables d'environnement du serveur ; aucune clé n'est affichée ici."
      />
      <Notice tone={todo === 0 ? "ok" : "warn"}>{todo === 0 ? "Tous les éléments à renseigner le sont." : `${todo} élément(s) à renseigner. Aucune valeur n'est inventée : tant qu'elle manque, la fonction concernée reste limitée ou désactivée.`}</Notice>
      <Section id="cfg-quotas" title="Consommation des offres gratuites" hint="Plafonds de WebAI, plus bas que les offres gratuites. Atteint : arrêt propre, rien n'est facturé.">
        {usage === null ? <Notice tone="warn">Compteurs indisponibles pour le moment.</Notice> : (
          <ul className="divide-y divide-[var(--line)] overflow-hidden rounded-[var(--radius-lg)] border border-[var(--line)] bg-[var(--surface)]">
            {usage.map((u) => (
              <li key={`${u.service}-${u.period}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 sm:px-4">
                <span className="min-w-0 break-words text-sm font-medium">{u.label} <span className="text-xs font-normal text-[var(--muted)]">({u.period === "day" ? "par jour" : "par mois"})</span></span>
                <Badge tone={u.used >= u.limit ? "warn" : "neutral"}>{u.used} / {u.limit}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {sections.map((s) => (
        <Section key={s.id} id={`cfg-${s.id}`} title={s.title} hint={s.summary}>
          <ul className="divide-y divide-[var(--line)] overflow-hidden rounded-[var(--radius-lg)] border border-[var(--line)] bg-[var(--surface)]">
            {s.items.map((i) => (
              <li key={i.id} className="grid gap-1 px-3 py-3 sm:px-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-words text-sm font-medium">{i.label}</span>
                  <Badge tone={BADGE[i.status].tone}>{BADGE[i.status].label}</Badge>
                </div>
                {i.value && <p className="break-words text-sm">{i.value}</p>}
                <p className="break-words text-xs text-[var(--muted)]">{i.detail}</p>
                {i.env && <p className="break-words text-xs text-[var(--muted)]">Variable(s) : {i.env.map((e) => <code key={e} className="mr-1 rounded bg-[var(--surface-2)] px-1">{e}</code>)}</p>}
              </li>
            ))}
          </ul>
        </Section>
      ))}
    </div>
  );
}
