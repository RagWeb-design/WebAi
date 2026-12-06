import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { loadIntegrationsConfig } from "@/integrations/config";
import { EventsQuotaLedger, QuotaGuard, type QuotaUsage, type UsageRow } from "@/integrations/quota";
import { quotaRules } from "@/integrations/rules";
import { PROVIDER_IDS, REGISTRY } from "@/agents/prospector/provider-registry";
import { Badge } from "@/components/ui/badge";
import { FlashNotices, Notice } from "@/components/ui/notice";
import { SubmitButton } from "@/components/ui/submit-button";
import { testConnection } from "./actions";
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
async function loadUsage(): Promise<{ usage: QuotaUsage[]; history: UsageRow[]; labels: Map<string, string> } | null> {
  try {
    const { db } = await getAppDb();
    const cfg = loadIntegrationsConfig(process.env);
    const cap = Math.max(1, Math.min(100, Math.floor(Number(process.env["OVERPASS_DAILY_REQUEST_CAP"] ?? 20)) || 20));
    const rules = quotaRules(cfg, cap);
    const guard = new QuotaGuard(new EventsQuotaLedger(asRole(db, "app_prospecting")), rules);
    return { usage: await guard.usage(), history: await guard.history(new Date(Date.now() - 14 * 86_400_000)), labels: new Map(rules.map((r) => [r.service, r.label])) };
  } catch {
    return null; // base indisponible : la page reste lisible
  }
}

export default async function ConfigurationPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const icfg = loadIntegrationsConfig(process.env);
  const sections = evaluateReadiness(process.env);
  const loaded = await loadUsage();
  const usage = loaded?.usage ?? null;
  const history = loaded?.history ?? [];
  const estimated = history.reduce((n, r) => n + r.costMicros, 0) / 1e6;
  const todo = countTodo(sections);
  return (
    <div className="grid min-w-0 gap-6 [&>*]:min-w-0">
      <PageHeader
        title="Configuration"
        description="Ce qui est réellement configuré et ce qui reste à décider avant que la plateforme soit opérationnelle. Les valeurs se définissent dans les variables d'environnement du serveur ; aucune clé n'est affichée ici."
      />
      <FlashNotices ok={sp.ok} error={sp.error} />
      <Notice tone={todo === 0 ? "ok" : "warn"}>{todo === 0 ? "Tous les éléments à renseigner le sont." : `${todo} élément(s) à renseigner. Aucune valeur n'est inventée : tant qu'elle manque, la fonction concernée reste limitée ou désactivée.`}</Notice>
      <Section id="cfg-sources" title="Sources d'entreprises" hint="Une source à la fois, choisie par PROSPECTOR_PROVIDER ; l'import CSV est toujours disponible. Ajouter ou remplacer une source ne demande de modifier qu'un fichier : le registre des sources.">
        <ul className="divide-y divide-[var(--line)] overflow-hidden rounded-[var(--radius-lg)] border border-[var(--line)] bg-[var(--surface)]">
          {PROVIDER_IDS.map((id) => {
            const r = REGISTRY[id];
            const active = (process.env["PROSPECTOR_PROVIDER"]?.trim() || "fixture") === id;
            return (
              <li key={id} className="grid gap-1 px-3 py-3 sm:px-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-words text-sm font-medium">{r.label}</span>
                  <span className="flex flex-wrap gap-2">
                    <Badge tone={r.kind === "test" ? "info" : r.kind === "free" ? "ok" : "warn"}>{r.kind === "test" ? "Données fictives" : r.kind === "free" ? "Gratuite" : "Payante"}</Badge>
                    {active && <Badge tone="brand">Active</Badge>}
                  </span>
                </div>
                <p className="break-words text-xs text-[var(--muted)]">{r.realData ? "Entreprises réelles." : "Entreprises fictives : jamais présentées comme réelles, exclues des listes de contact."}{r.attribution ? ` Attribution : ${r.attribution}.` : ""} Variables : {r.env.join(", ")}.</p>
              </li>
            );
          })}
          <li className="grid gap-1 px-3 py-3 sm:px-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-words text-sm font-medium">Import CSV de vos listes</span>
              <span className="flex flex-wrap gap-2"><Badge tone="ok">Gratuit</Badge><Badge tone="brand">Toujours disponible</Badge></span>
            </div>
            <p className="break-words text-xs text-[var(--muted)]">Entreprises réelles fournies par l&apos;agence, enregistrées avec la source « manual ». Page Prospector, section « Importer une liste d&apos;entreprises ».</p>
          </li>
        </ul>
      </Section>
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
      <Section id="cfg-history" title="Historique de consommation (14 jours)" hint={`Coût estimé sur la période : ${estimated.toFixed(2)} $ (offres gratuites : 0). Préparé pour un suivi par client, utilisateur et abonnement.`}>
        {history.length === 0 ? <p className="text-sm text-[var(--muted)]">Aucune consommation enregistrée.</p> : (
          <ul className="divide-y divide-[var(--line)] overflow-hidden rounded-[var(--radius-lg)] border border-[var(--line)] bg-[var(--surface)]">
            {history.slice(0, 40).map((r) => (
              <li key={`${r.day}-${r.service}-${r.scope}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm sm:px-4">
                <span className="min-w-0 break-words">{r.day} · {loaded?.labels.get(r.service) ?? r.service}{r.provider ? ` (${r.provider})` : ""}{r.scope !== "global" ? ` [${r.scope}]` : ""}</span>
                <Badge tone="neutral">{r.units} · {(r.costMicros / 1e6).toFixed(2)} $</Badge>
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
          {((s.id === "assistant" && icfg.llm.apiKeyPresent) || (s.id === "hunter" && icfg.hunter.apiKeyPresent)) && (
            <form action={testConnection} className="flex flex-wrap items-center gap-3">
              <input type="hidden" name="service" value={s.id === "assistant" ? "groq" : "hunter"} />
              <SubmitButton pendingLabel="Test en cours…">Tester la connexion {s.id === "assistant" ? "Groq" : "Hunter"}</SubmitButton>
              <span className="text-xs text-[var(--muted)]">{s.id === "assistant" ? "Liste les modèles disponibles pour votre clé (aucune génération)." : "Lit le compteur de crédits (gratuit, aucun crédit consommé)."} La clé n&apos;est jamais affichée.</span>
            </form>
          )}
        </Section>
      ))}
    </div>
  );
}
