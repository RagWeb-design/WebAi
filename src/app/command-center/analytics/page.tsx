import { analytics, type Metric } from "@/agents/agency-orchestrator/analytics";
import { periodSchema } from "@/agents/agency-orchestrator/validation";
import { allowed, session } from "../data";
import { Bars, Card, Denied, PageHeader, Section, Stat, StatGrid, border, btn, field, money, muted } from "../ui";
import { SubmitButton } from "@/components/ui/submit-button";
import { Notice as UiNotice } from "@/components/ui/notice";

const show = (m: Metric): string => (m.unit === "percent" ? `${m.value} %` : m.unit === "days" ? `${m.value} j` : String(m.value));
const preset = (days: number): { from: string; to: string } => {
  const to = new Date(); const from = new Date(to.getTime() - (days - 1) * 86_400_000);
  const d = (x: Date) => x.toISOString().slice(0, 10);
  return { from: d(from), to: d(to) };
};

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const s = await session();
  if (!allowed(s, "analytics.view")) return <Denied permission="analytics.view" role={s.me.role} />;
  const parsed = periodSchema.safeParse({ from: sp.from || undefined, to: sp.to || undefined });
  const period = parsed.success ? { from: parsed.data.from ?? null, to: parsed.data.to ?? null } : { from: null, to: null };
  const invalid = !parsed.success || (period.from !== null && period.to !== null && period.from > period.to);
  const effective = invalid ? { from: null, to: null } : period;
  const r = await analytics(s.read.sql, effective, { includeFinance: allowed(s, "finance.view") });
  const qs = new URLSearchParams(Object.entries({ from: effective.from ?? "", to: effective.to ?? "" }).filter(([, v]) => v)).toString();
  const groups: [string, string, Metric[]][] = [["prospecting", "Prospection", r.prospecting], ["production", "Production", r.production], ["commercial", "Commercial", r.commercial], ["delivery", "Livraison", r.delivery]];
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <PageHeader title="Analyses" actions={allowed(s, "analytics.export") ? <a className={btn} style={border} href={`/command-center/analytics/export${qs ? `?${qs}` : ""}`}>Exporter en CSV</a> : null}>
        Chiffres calculés en direct sur les données réelles : aucune statistique fictive. Chaque prospect, opportunité ou projet est compté <strong>une seule fois</strong> par indicateur ; les montants ne viennent que des paiements <strong>confirmés par un humain</strong>, par devise.
      </PageHeader>
      {invalid && <UiNotice tone="error">Période invalide : toutes les données sont affichées.</UiNotice>}
      <form method="get" className="flex flex-wrap items-end gap-2" aria-label="Période">
        <label className="grid gap-1 text-sm"><span className="text-muted">Du</span><input type="date" name="from" defaultValue={effective.from ?? ""} className={field} style={border} /></label>
        <label className="grid gap-1 text-sm"><span className="text-muted">Au</span><input type="date" name="to" defaultValue={effective.to ?? ""} className={field} style={border} /></label>
        <SubmitButton variant="secondary">Appliquer</SubmitButton>
        {[[7, "7 jours"], [30, "30 jours"], [90, "90 jours"]].map(([d, l]) => { const p = preset(d as number); return <a key={d} className={btn} style={border} href={`/command-center/analytics?from=${p.from}&to=${p.to}`}>{l}</a>; })}
        <a className={btn} style={border} href="/command-center/analytics">Tout</a>
      </form>
      <p className="text-sm text-muted">Période : {effective.from ?? "début"} → {effective.to ?? "aujourd'hui"}.</p>
      {groups.map(([id, title, ms]) => (
        <Section key={id} id={id} title={title}>
          <StatGrid>{ms.map((m) => <Stat key={m.key} label={m.label} value={show(m)} {...(m.note ? { note: m.note } : {})} />)}</StatGrid>
          {id === "prospecting" && r.sectors.length > 0 && <Card className="mt-3"><p className="mb-2 text-sm font-medium">Prospects par secteur</p><Bars label="Prospects par secteur" rows={r.sectors.map((x) => ({ label: x.sector, value: x.count }))} /></Card>}
        </Section>
      ))}
      <Section id="finance" title="Finances" hint="Paiements confirmés uniquement.">
        {r.finance === null ? <Card className="text-sm">Les indicateurs financiers sont réservés aux rôles disposant du droit « finance.view ».</Card> : (
          <StatGrid>
            <Stat label="Paiements confirmés" value={r.finance.confirmedPayments} />
            <Stat label="Chiffre d'affaires encaissé" value={r.finance.revenue.length ? r.finance.revenue.map((m) => money(m.amount, m.currency)).join(" · ") : "—"} />
            <Stat label="Acomptes confirmés" value={r.finance.deposits.length ? r.finance.deposits.map((m) => money(m.amount, m.currency)).join(" · ") : "—"} />
            <Stat label="Solde restant dû" value={r.finance.remaining.length ? r.finance.remaining.map((m) => money(m.amount, m.currency)).join(" · ") : "—"} />
          </StatGrid>
        )}
      </Section>
    </div>
  );
}
