import { FixtureProvider } from "@/agents/prospector/fixture-provider";
import { runDiscovery } from "@/agents/prospector/prospector";
import { DisabledBrowserAnalyzer } from "@/agents/website-auditor/browser";
import { FIXTURE_SUFFIX, startFixtureServer } from "@/agents/website-auditor/fixtures/sites";
import { DnsError } from "@/agents/website-auditor/ssrf";
import { loadProspectingEnv } from "@/core/env";
import { hashInput } from "@/core/jobs";
import { getDevDb } from "@/db/dev";
import { asRole } from "@/db/role-client";
import { buildProspectingHandlers } from "@/runners/handlers";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";

/**
 * Démonstration HORS LIGNE du Website Builder : aucun trafic externe, aucun service payant, aucun hébergement.
 *   npm run demo:builder
 * 1. le Prospector enregistre les prospects fictifs de test ; quelques-uns reçoivent l'adresse d'un site FICTIF servi en local ;
 * 2. la recherche constitue leurs dossiers ; les dossiers COMPLETS déclenchent `build_demo` ;
 * 3. le Builder génère les sites et les vérifie dans un vrai Chromium (mobile, tablette, ordinateur).
 * Les dossiers incomplets (garage contradictoire, site pauvre) restent à générer à la main depuis /builder.
 * Réservé à la base locale : à lancer serveur Next arrêté. Résultat visible dans /builder.
 */
const SITES: { name: string; host: string; source: string; rename: string }[] = [
  { name: "Clinique Exemple Santé", host: "vitrine", source: "openstreetmap", rename: "Chez Soleil" },
  { name: "Hôtel Exemple Kaloum", host: "hotel", source: "openstreetmap", rename: "Hôtel Palmeraie" },
  { name: "Garage Exemple Auto Plus", host: "cabinet", source: "openstreetmap", rename: "Cabinet Équilibre" },
  { name: "Boutique Exemple Mode", host: "boutique", source: "openstreetmap", rename: "Boutique Wax Élégance" },
  { name: "Salon Exemple Beauté", host: "contradictoire", source: "openstreetmap", rename: "Garage Horizon" },
  { name: "Café Exemple Express", host: "pauvre", source: "openstreetmap", rename: "Atelier Anonyme" },
];

async function main(): Promise<void> {
  const runner = startProspectingRunner(process.env);
  const { db } = await getDevDb();
  const prospecting = asRole(db, "app_prospecting");
  await runDiscovery({ db: prospecting, provider: new FixtureProvider(), maxResultsCap: 40 }, { sector: "any", city: "Conakry", limit: 40, trigger: "manual" });
  const ids: string[] = [];
  for (const s of SITES) {
    const r = await db.query<{ id: string }>(
      `update agency.businesses set website_url = $2, website_domain = $3, facebook_url = null, source = $4, source_id = source_id || '-demo', name = $5, normalized_name = lower($5)
        where name = $1 returning id`,
      [s.name, `https://${s.host}${FIXTURE_SUFFIX}/`, `${s.host}${FIXTURE_SUFFIX}`, s.source, s.rename],
    );
    if (r.rows[0]) {
      ids.push(r.rows[0].id);
      await db.query("update agency.businesses set status = 'analyzed' where id = $1 and status = 'detected'", [r.rows[0].id]); // l'Auditor est passé
    }
  }
  for (const id of ids) {
    const input = { businessId: id, demo: "builder" };
    await db.query("select agency.enqueue_job('research', $1::uuid, null, $2::jsonb, $3, $4)", [id, JSON.stringify({ businessId: id }), `demo-builder-research-${id}`, hashInput(input)]);
  }
  const fx = await startFixtureServer();
  const env = loadProspectingEnv({ ...process.env });
  const { handlers, close } = buildProspectingHandlers({
    db: prospecting, env, minDelayMs: 0, browser: new DisabledBrowserAnalyzer(),
    network: { policy: fx.policy, resolver: async (h) => { if (h.endsWith(FIXTURE_SUFFIX)) return ["127.0.0.1"]; throw new DnsError("not_found", h); } },
  });
  try {
    for (const step of ["research", "build_demo"] as const) {
      let n = 0;
      for (;;) {
        const r = await processNextJob({ db: prospecting, handlers: { [step]: handlers[step]! }, allowedSteps: runner.allowedSteps.filter((s) => s === step), workerId: "demo" });
        if (!r) break;
        n++;
        process.stdout.write(`${step} ${n} : ${r.outcome}${r.error ? ` (${r.error})` : ""}\n`);
      }
    }
  } finally {
    await close();
    await fx.close();
  }
  const rows = await db.query("select b.name, s.version, s.template_slug, s.verdict, s.partial, s.review_status, jsonb_array_length(s.screenshots) shots from agency.site_builds s join agency.businesses b on b.id = s.business_id order by b.name");
  console.log(JSON.stringify(rows.rows, null, 1));
  await db.close();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
