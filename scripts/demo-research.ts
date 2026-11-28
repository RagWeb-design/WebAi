import { randomUUID } from "node:crypto";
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
 * Démonstration HORS LIGNE de la recherche commerciale : aucun trafic externe, aucun service payant.
 *   npm run demo:research
 * 1. le Prospector enregistre les prospects fictifs de test ;
 * 2. quelques-uns reçoivent l'adresse d'un site FICTIF servi en local (vitrine riche, site pauvre, informations contradictoires, page piégée) ;
 * 3. la recherche s'exécute avec le seul rôle de prospection, via le transport de test (jamais le réseau).
 * Un prospect issu de Google Places montre la décision D-013 : aucune de ses données n'est reprise.
 * Réservé à la base locale : à lancer serveur Next arrêté.
 */
const SITES: { name: string; host: string; source?: string; rename?: string }[] = [
  { name: "Garage Exemple Auto Plus", host: "contradictoire", source: "openstreetmap", rename: "Garage Horizon" },
  { name: "Clinique Exemple Santé", host: "vitrine", source: "openstreetmap", rename: "Chez Soleil" },
  { name: "Hôtel Exemple Kaloum", host: "pauvre" },
  { name: "Boutique Exemple Mode", host: "injection", source: "openstreetmap", rename: "Boutique Étoile" },
  { name: "Salon Exemple Beauté", host: "vitrine", source: "google_places" },
  { name: "Café Exemple Express", host: "robots" },
];

async function main(): Promise<void> {
  const runner = startProspectingRunner(process.env);
  const { db } = await getDevDb();
  const prospecting = asRole(db, "app_prospecting");
  await runDiscovery({ db: prospecting, provider: new FixtureProvider(), maxResultsCap: 40 }, { sector: "any", city: "Conakry", limit: 40, trigger: "manual" });
  const ids: string[] = [];
  for (const s of SITES) {
    const r = await db.query<{ id: string }>(
      `update agency.businesses set website_url = $2, website_domain = $3, facebook_url = null, source = coalesce($4, source),
              source_id = case when $4 is null then source_id else source_id || '-demo' end,
              name = coalesce($5, name), normalized_name = lower(coalesce($5, normalized_name))
        where name = $1 returning id`,
      [s.name, `https://${s.host}${FIXTURE_SUFFIX}/`, `${s.host}${FIXTURE_SUFFIX}`, s.source ?? null, s.rename ?? null],
    );
    if (r.rows[0]) ids.push(r.rows[0].id);
  }
  for (const id of ids) {
    const input = { businessId: id, demo: true };
    await db.query("select agency.enqueue_job('research', $1::uuid, null, $2::jsonb, $3, $4)", [id, JSON.stringify({ businessId: id }), `demo-research-${id}`, hashInput(input)]);
  }
  const fx = await startFixtureServer();
  const env = loadProspectingEnv({ ...process.env, RESEARCH_PROVIDERS: "internal,website,directory_fixture" });
  const { handlers, close } = buildProspectingHandlers({
    db: prospecting, env, minDelayMs: 0, browser: new DisabledBrowserAnalyzer(),
    network: { policy: fx.policy, resolver: async (h) => { if (h.endsWith(FIXTURE_SUFFIX)) return ["127.0.0.1"]; throw new DnsError("not_found", h); } },
  });
  let n = 0;
  try {
    for (;;) {
      const r = await processNextJob({ db: prospecting, handlers: { research: handlers.research }, allowedSteps: runner.allowedSteps.filter((s) => s === "research"), workerId: `demo-${randomUUID().slice(0, 4)}` });
      if (!r) break;
      n++;
      process.stdout.write(`recherche ${n} : ${r.outcome}\n`);
    }
  } finally {
    await close();
    await fx.close();
  }
  const summary = await db.query("select b.name, d.status, d.completeness, d.fact_counts from agency.research_dossiers d join agency.businesses b on b.id = d.business_id order by d.completeness desc");
  console.log(JSON.stringify(summary.rows, null, 1));
  await db.close();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
