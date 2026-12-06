import Link from "next/link";
import { FileSearch, Search } from "lucide-react";
import { SECTORS, SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { providerInfo, sourceLabel } from "@/agents/prospector/provider-registry";
import { loadProspectingEnv } from "@/core/env";
import { LEAD_STATUSES, STATUS_LABEL_FR, type LeadStatus } from "@/core/status";
import { getAppDb } from "@/db/app-db";
import { Avatar, Badge, Card, DataTable, EmptyState, FlashNotices, PageHeader, Section } from "@/components/ui";
import { SubmitButton } from "@/components/ui/submit-button";
import { ZONE_IDS, countriesOf } from "@/workspace/zones";
import { importProspects, launchSearch } from "./actions";

export const dynamic = "force-dynamic";

interface BusinessRow {
  id: string;
  name: string;
  sector: Sector;
  sector_confidence: string;
  website_url: string | null;
  facebook_url: string | null;
  phone_e164: string | null;
  status: LeadStatus;
  source: string;
  city: string | null;
  audit_id: string | null;
}

interface RunRow {
  id: string;
  status: string;
  counters: Record<string, number>;
  started_at: string;
  campaign: string;
}

function webPresence(b: Pick<BusinessRow, "website_url" | "facebook_url">): { label: string; tone: "ok" | "warn" | "danger" } {
  if (b.website_url) {
    return b.website_url.startsWith("http://") ? { label: "Site en http (non sécurisé)", tone: "warn" } : { label: "Site web", tone: "ok" };
  }
  if (b.facebook_url) return { label: "Page Facebook seulement", tone: "warn" };
  return { label: "Aucun site", tone: "danger" };
}

const MAX_ROWS = 200;

export default async function ProspectorPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const q = (sp.q ?? "").trim().slice(0, 80);
  const status = (LEAD_STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as LeadStatus) : "";
  const sector = (SECTORS as readonly string[]).includes(sp.sector ?? "") ? (sp.sector as Sector) : "";
  const origin = sp.origin === "real" || sp.origin === "test" ? sp.origin : "";
  const filtered = q !== "" || status !== "" || sector !== "" || origin !== "";
  const { db } = await getAppDb();
  const [businesses, runs, total] = await Promise.all([
    db.query<BusinessRow>(
      `select b.id, b.name, b.sector, b.sector_confidence, b.website_url, b.facebook_url, b.phone_e164, b.status, b.source, b.city, a.id as audit_id
         from agency.businesses b
         left join lateral (select id from agency.audits where business_id = b.id and classification is not null order by fetched_at desc limit 1) a on true
        where ($1::text = '' or b.name ilike '%' || $1 || '%' or coalesce(b.city, '') ilike '%' || $1 || '%' or coalesce(b.website_domain, '') ilike '%' || $1 || '%')
          and ($2::text = '' or b.status = $2) and ($3::text = '' or b.sector = $3)
          and ($4::text = '' or ($4 = 'test' and b.source = 'fixture') or ($4 = 'real' and b.source <> 'fixture'))
        order by b.created_at desc, b.name limit ${MAX_ROWS}`,
      [q, status, sector, origin],
    ),
    db.query<RunRow>(
      `select r.id, r.status, r.counters, r.started_at, c.name as campaign
         from agency.runs r join agency.campaigns c on c.id = r.campaign_id order by r.started_at desc limit 5`,
    ),
    db.query<{ n: number }>("select count(*)::int as n from agency.businesses"),
  ]);

  let provider = "fixture";
  try {
    provider = loadProspectingEnv(process.env).PROSPECTOR_PROVIDER;
  } catch {
    /* l'action affichera l'erreur d'environnement */
  }
  const paid = providerInfo(provider).kind === "paid";
  const last = runs.rows[0];
  const allCount = Number(total.rows[0]?.n ?? 0);

  return (
    <div className="grid min-w-0 gap-8 [&>*]:min-w-0">
      <PageHeader
        title="Prospector"
        description="Recherche d'entreprises, sans doublon ni prospect exclu. Chaque nouveau prospect est enregistré avec ses faits sourcés puis transmis à l'audit."
      />

      <FlashNotices error={sp.imperr} ok={sp.imp} />
      <FlashNotices error={sp.error} ok={sp.ok && last ? `Recherche terminée : ${last.counters.created ?? 0} nouveau(x), ${last.counters.duplicates ?? 0} doublon(s), ${last.counters.suppressed ?? 0} exclu(s), ${last.counters.invalid ?? 0} invalide(s), ${last.counters.errors ?? 0} erreur(s).` : undefined} />

      <Section id="launch" title="Lancer une recherche" actions={<Badge>source : {providerInfo(provider).label}</Badge>}>
        <Card>
          <form action={launchSearch} className="grid gap-4 sm:grid-cols-[1fr_1fr_8rem_auto] sm:items-end">
            <label className="grid gap-1.5 text-sm font-medium">
              Secteur
              <select name="sector" defaultValue="any" className="input">
                <option value="any">Tous les secteurs</option>
                {SECTORS.filter((s) => s !== "unknown").map((s) => (
                  <option key={s} value={s}>{SECTOR_LABEL_FR[s]}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm font-medium">
              Ville
              <input name="city" required defaultValue="Conakry" className="input" />
            </label>
            <label className="grid gap-1.5 text-sm font-medium">
              Maximum
              <input name="limit" type="number" min={1} max={200} defaultValue={20} className="input" />
            </label>
            <SubmitButton variant="primary">Lancer</SubmitButton>
            {paid && (
              <label className="flex items-start gap-2 text-sm sm:col-span-4">
                <input type="checkbox" name="confirmPaid" value="yes" className="check mt-1" />
                Je confirme que cette recherche est facturée par Google.
              </label>
            )}
          </form>
        </Card>
      </Section>

      <Section id="import" title="Importer une liste d'entreprises (CSV)" hint="Vos propres listes d'entreprises réelles : gratuit, aucun service externe. Mêmes règles que la recherche : doublons et exclusions respectés.">
        <Card>
          <form action={importProspects} className="grid gap-4">
            <div className="grid gap-4 sm:grid-cols-[1fr_14rem]">
              <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                Fichier CSV (200 lignes et 256 Kio au plus)
                <input type="file" name="file" accept=".csv,text/csv,text/plain" required className="input" />
              </label>
              <label className="grid gap-1.5 text-sm font-medium">
                Pays par défaut
                <select name="country" defaultValue="GN" className="input">
                  {ZONE_IDS.flatMap((z) => countriesOf(z)).sort((a, b) => a.name.localeCompare(b.name, "fr")).map((c) => <option key={c.code} value={c.code}>{c.name} ({c.code})</option>)}
                </select>
              </label>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="enqueueAudit" value="yes" defaultChecked className="check mt-1" />
              <span>Mettre l&apos;analyse du site en file d&apos;attente pour chaque nouvelle entreprise (comme après une recherche). Décochée : les entreprises sont enregistrées sans analyse.</span>
            </label>
            <div className="flex flex-wrap gap-3">
              <SubmitButton name="mode" value="preview" pendingLabel="Lecture…">Aperçu (rien n&apos;est enregistré)</SubmitButton>
              <SubmitButton name="mode" value="import" variant="primary" pendingLabel="Import…">Importer</SubmitButton>
            </div>
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">Format du fichier</summary>
              <div className="mt-2 grid gap-2 text-[var(--muted)]">
                <p>Première ligne = en-têtes. Colonne obligatoire : <code>nom</code>. Colonnes reconnues : <code>ville</code>, <code>pays</code> (code ISO ou nom), <code>téléphone</code> (format international, par exemple +224…), <code>site</code>, <code>adresse</code>, <code>secteur</code> (restaurant, hôtel, santé, auto, commerce, beauté, construction, éducation, immobilier, services), <code>e-mail</code>. Séparateur virgule, point-virgule ou tabulation.</p>
                <pre className="overflow-x-auto rounded-md bg-[var(--surface-2)] p-3 text-xs">{"nom;ville;pays;téléphone;site;secteur;e-mail\nMaquis du Port;Conakry;Guinée;+224 622 11 22 33;maquis-du-port.example;Restaurant;contact@maquis-du-port.example"}</pre>
                <p>Une donnée douteuse (numéro, site, e-mail) est ignorée avec un avertissement, jamais corrigée. Vous garantissez que ces coordonnées sont professionnelles et que vous avez le droit de les utiliser.</p>
              </div>
            </details>
          </form>
        </Card>
      </Section>

      {runs.rows.length > 0 && (
        <Section id="runs" title="Dernières exécutions">
          <Card className="p-0 sm:p-0">
            <ul className="divide-y divide-[var(--line)] text-sm">
              {runs.rows.map((r) => (
                <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3">
                  <span className="font-medium">{r.campaign}</span>
                  <span className="text-[var(--muted)]">
                    {new Date(r.started_at).toLocaleString("fr-FR")} · {r.status === "succeeded" ? "terminée" : r.status} · {r.counters.found ?? 0} trouvé(s), {r.counters.created ?? 0} nouveau(x)
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </Section>
      )}

      <Section id="results" title={`Prospects enregistrés (${filtered ? `${businesses.rows.length} sur ${allCount}` : allCount})`}>
        <form method="get" className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_repeat(3,minmax(0,11rem))_auto] sm:items-end">
          <label className="grid gap-1.5 text-sm font-medium">
            Rechercher
            <span className="relative block">
              <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
              <input name="q" defaultValue={q} placeholder="Nom, ville ou site" className="input pl-9" />
            </span>
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            Statut
            <select name="status" defaultValue={status} className="input">
              <option value="">Tous</option>
              {LEAD_STATUSES.map((s) => (
                <option key={s} value={s}>{STATUS_LABEL_FR[s]}</option>
              ))}
            </select>
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            Secteur
            <select name="sector" defaultValue={sector} className="input">
              <option value="">Tous</option>
              {SECTORS.map((s) => (
                <option key={s} value={s}>{SECTOR_LABEL_FR[s]}</option>
              ))}
            </select>
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            Origine
            <select name="origin" defaultValue={origin} className="input">
              <option value="">Toutes</option>
              <option value="real">Entreprises réelles</option>
              <option value="test">Données de test</option>
            </select>
          </label>
          <div className="flex items-center gap-3">
            <button type="submit" className="btn">Filtrer</button>
            {filtered && <Link href="/prospector" className="inline-flex min-h-10 items-center text-sm text-[var(--muted)] underline">Réinitialiser</Link>}
          </div>
        </form>

        {businesses.rows.some((b) => b.source === "openstreetmap") && <p className="text-xs text-[var(--muted)]">Données d&apos;entreprises © les contributeurs d&apos;OpenStreetMap, licence ODbL.</p>}
        {businesses.rows.length === 0 ? (
          <EmptyState title={filtered ? "Aucun prospect ne correspond à ces filtres" : "Aucun prospect pour l'instant"}>
            {filtered ? "Modifiez ou réinitialisez les filtres." : "Lancez une recherche ci-dessus : les prospects trouvés apparaîtront ici."}
          </EmptyState>
        ) : (
          <DataTable>
            <thead>
              <tr>
                <th>Entreprise</th>
                <th>Secteur</th>
                <th>Présence web</th>
                <th>Téléphone</th>
                <th>Statut</th>
                <th><span className="sr-only">Rapport</span></th>
              </tr>
            </thead>
            <tbody>
              {businesses.rows.map((b) => {
                const w = webPresence(b);
                const conf = Math.round(Number(b.sector_confidence) * 100);
                return (
                  <tr key={b.id}>
                    <td data-label="Entreprise">
                      <div className="flex items-center gap-3">
                        <span className="max-md:hidden"><Avatar name={b.name} size={36} /></span>
                        <span className="min-w-0">
                          <span className="block font-medium">{b.name}</span>
                          <span className="block text-xs text-[var(--muted)]">{b.city ?? "ville inconnue"} · {b.source === "fixture" ? <strong className="text-[var(--warning-text)]">{sourceLabel(b.source)}</strong> : sourceLabel(b.source)}</span>
                        </span>
                      </div>
                    </td>
                    <td data-label="Secteur">
                      {SECTOR_LABEL_FR[b.sector]}
                      <div className="text-xs text-[var(--muted)]">confiance {conf} %{conf < 70 ? " · à vérifier" : ""}</div>
                    </td>
                    <td data-label="Présence web"><Badge tone={w.tone}>{w.label}</Badge></td>
                    <td data-label="Téléphone" className="tabular-nums">{b.phone_e164 ?? <span className="text-[var(--muted)]">non renseigné</span>}</td>
                    <td data-label="Statut">{STATUS_LABEL_FR[b.status]}</td>
                    <td className="cell-actions text-right">
                      <Link href={`/outreach/${b.id}`} className="btn btn-sm mr-2 whitespace-nowrap" aria-label={`Fiche et coordonnées : ${b.name}`}>Fiche contact</Link>
                      {b.audit_id ? (
                        <Link href={`/auditor/${b.audit_id}`} className="btn btn-sm whitespace-nowrap" aria-label={`Voir le rapport d'audit : ${b.name}`}><FileSearch size={15} aria-hidden />Rapport d&apos;audit</Link>
                      ) : (
                        <span className="text-xs text-[var(--muted)]">pas encore audité</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
        )}
        {allCount > businesses.rows.length && !filtered && <p className="text-xs text-[var(--muted)]">Les {MAX_ROWS} prospects les plus récents sont affichés.</p>}
      </Section>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
