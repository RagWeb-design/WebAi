import { SECTORS, SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { loadProspectingEnv } from "@/core/env";
import { STATUS_LABEL_FR, type LeadStatus } from "@/core/status";
import { getAppDb } from "@/db/app-db";
import { launchSearch } from "./actions";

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
}

interface RunRow {
  id: string;
  status: string;
  counters: Record<string, number>;
  started_at: string;
  campaign: string;
}

function webPresence(b: BusinessRow): { label: string; tone: "ok" | "warn" | "bad" } {
  if (b.website_url) {
    return b.website_url.startsWith("http://")
      ? { label: "Site en http (non sécurisé)", tone: "warn" }
      : { label: "Site web", tone: "ok" };
  }
  if (b.facebook_url) return { label: "Page Facebook seulement", tone: "warn" };
  return { label: "Aucun site", tone: "bad" };
}

const TONE = {
  ok: "border-emerald-600/40 text-emerald-700 dark:text-emerald-300",
  warn: "border-amber-600/50 text-amber-700 dark:text-amber-300",
  bad: "border-rose-600/50 text-rose-700 dark:text-rose-300",
} as const;

export default async function ProspectorPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { db } = await getAppDb();
  const [businesses, runs] = await Promise.all([
    db.query<BusinessRow>(
      `select id, name, sector, sector_confidence, website_url, facebook_url, phone_e164, status, source, city
         from agency.businesses order by created_at desc, name limit 200`,
    ),
    db.query<RunRow>(
      `select r.id, r.status, r.counters, r.started_at, c.name as campaign
         from agency.runs r join agency.campaigns c on c.id = r.campaign_id order by r.started_at desc limit 5`,
    ),
  ]);

  let provider = "fixture";
  try {
    provider = loadProspectingEnv(process.env).PROSPECTOR_PROVIDER;
  } catch {
    /* l'action affichera l'erreur d'environnement */
  }
  const paid = provider === "google_places";
  const last = runs.rows[0];

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <header>
        <h1 className="text-2xl font-semibold">Prospector</h1>
        <p className="mt-1 max-w-2xl text-sm" style={{ color: "var(--muted)" }}>
          Recherche d&apos;entreprises, sans doublon ni prospect exclu. Chaque nouveau prospect est enregistré avec ses faits sourcés puis transmis à
          l&apos;audit.
        </p>
      </header>

      {sp.error && (
        <p role="alert" className="rounded-md border border-rose-600/50 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">
          {sp.error}
        </p>
      )}
      {sp.ok && last && (
        <p role="status" className="rounded-md border border-emerald-600/40 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">
          Recherche terminée : {last.counters.created ?? 0} nouveau(x), {last.counters.duplicates ?? 0} doublon(s), {last.counters.suppressed ?? 0} exclu(s),{" "}
          {last.counters.invalid ?? 0} invalide(s), {last.counters.errors ?? 0} erreur(s).
        </p>
      )}

      <section aria-labelledby="launch" className="rounded-lg border p-4" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="launch" className="font-medium">
            Lancer une recherche
          </h2>
          <span className="rounded-full border px-2 py-0.5 text-xs" style={{ borderColor: "var(--line)", color: "var(--muted)" }}>
            source : {paid ? "Google Places (payant)" : "données de test fictives"}
          </span>
        </div>
        <form action={launchSearch} className="mt-4 grid gap-4 sm:grid-cols-[1fr_1fr_8rem_auto] sm:items-end">
          <label className="grid gap-1 text-sm">
            Secteur
            <select name="sector" defaultValue="any" className="rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }}>
              <option value="any">Tous les secteurs</option>
              {SECTORS.filter((s) => s !== "unknown").map((s) => (
                <option key={s} value={s}>
                  {SECTOR_LABEL_FR[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Ville
            <input name="city" required defaultValue="Conakry" className="rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }} />
          </label>
          <label className="grid gap-1 text-sm">
            Maximum
            <input
              name="limit" type="number" min={1} max={200} defaultValue={20}
              className="rounded-md border bg-transparent px-2 py-2" style={{ borderColor: "var(--line)" }}
            />
          </label>
          <button type="submit" className="rounded-md px-4 py-2 text-sm font-medium text-white" style={{ background: "var(--accent)" }}>
            Lancer
          </button>
          {paid && (
            <label className="flex items-start gap-2 text-sm sm:col-span-4">
              <input type="checkbox" name="confirmPaid" value="yes" className="mt-1" />
              Je confirme que cette recherche est facturée par Google.
            </label>
          )}
        </form>
      </section>

      {runs.rows.length > 0 && (
        <section aria-labelledby="runs">
          <h2 id="runs" className="mb-2 font-medium">
            Dernières exécutions
          </h2>
          <ul className="grid gap-1 text-sm" style={{ color: "var(--muted)" }}>
            {runs.rows.map((r) => (
              <li key={r.id}>
                <span className="font-medium" style={{ color: "var(--fg)" }}>
                  {r.campaign}
                </span>{" "}
                · {new Date(r.started_at).toLocaleString("fr-FR")} · {r.status === "succeeded" ? "terminée" : r.status} · {r.counters.found ?? 0} trouvé(s),{" "}
                {r.counters.created ?? 0} nouveau(x)
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="results">
        <h2 id="results" className="mb-2 font-medium">
          Prospects enregistrés ({businesses.rows.length})
        </h2>
        {businesses.rows.length === 0 ? (
          <p className="text-sm" style={{ color: "var(--muted)" }}>
            Aucun prospect pour l&apos;instant. Lancez une recherche ci-dessus.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border" style={{ borderColor: "var(--line)" }}>
            <table className="w-full min-w-[44rem] text-left text-sm">
              <thead style={{ background: "var(--surface)", color: "var(--muted)" }}>
                <tr>
                  <th className="px-3 py-2 font-medium">Entreprise</th>
                  <th className="px-3 py-2 font-medium">Secteur</th>
                  <th className="px-3 py-2 font-medium">Présence web</th>
                  <th className="px-3 py-2 font-medium">Téléphone</th>
                  <th className="px-3 py-2 font-medium">Statut</th>
                </tr>
              </thead>
              <tbody>
                {businesses.rows.map((b) => {
                  const w = webPresence(b);
                  const conf = Math.round(Number(b.sector_confidence) * 100);
                  return (
                    <tr key={b.id} className="border-t" style={{ borderColor: "var(--line)" }}>
                      <td className="px-3 py-2">
                        <div className="font-medium">{b.name}</div>
                        <div className="text-xs" style={{ color: "var(--muted)" }}>
                          {b.city ?? "ville inconnue"} · {b.source}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        {SECTOR_LABEL_FR[b.sector]}
                        <div className="text-xs" style={{ color: "var(--muted)" }}>
                          confiance {conf} %{conf < 70 ? " · à vérifier" : ""}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <span className={`rounded-full border px-2 py-0.5 text-xs ${TONE[w.tone]}`}>{w.label}</span>
                      </td>
                      <td className="px-3 py-2 tabular-nums">{b.phone_e164 ?? <span style={{ color: "var(--muted)" }}>non renseigné</span>}</td>
                      <td className="px-3 py-2">{STATUS_LABEL_FR[b.status]}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
