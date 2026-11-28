import { runDiscovery } from "@/agents/prospector/prospector";
import { FixtureProvider } from "@/agents/prospector/fixture-provider";
import { FIXTURE_SUFFIX, startFixtureServer } from "@/agents/website-auditor/fixtures/sites";
import { DnsError } from "@/agents/website-auditor/ssrf";
import { getDevDb } from "@/db/dev";
import { asRole } from "@/db/role-client";
import { loadProspectingEnv } from "@/core/env";
import { buildProspectingHandlers, DEFAULT_SCREENSHOT_DIR } from "@/runners/handlers";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";

/**
 * Démonstration HORS LIGNE de l'auditeur : aucun trafic externe.
 *   npm run demo:auditor
 * 1. le Prospector enregistre les prospects fictifs de test ;
 * 2. quelques-uns reçoivent l'adresse d'un site FICTIF servi en local (moderne, ancien, lent, noindex, page JavaScript…) ;
 * 3. l'auditeur les analyse avec un vrai Chromium, via le transport de test (jamais le réseau).
 * Réservé à la base locale : à lancer serveur Next arrêté.
 */
const SITES: Record<string, string> = {
  "Garage Exemple Auto Plus": "moderne",
  "Clinique Exemple Santé": "ancien",
  "Hôtel Exemple Kaloum": "lent",
  "Salon Exemple Beauté": "noindex",
  "Boutique Exemple Mode": "spa",
  "Ets Exemple BTP SARL": "erreur404",
  "École Exemple Horizon": "robots",
  "Café Exemple Express": "redirection",
};

async function main(): Promise<void> {
  const runner = startProspectingRunner(process.env);
  const { db } = await getDevDb();
  const prospecting = asRole(db, "app_prospecting");
  await runDiscovery({ db: prospecting, provider: new FixtureProvider(), maxResultsCap: 40 }, { sector: "any", city: "Conakry", limit: 40, trigger: "manual" });
  for (const [name, host] of Object.entries(SITES)) {
    await db.query("update agency.businesses set website_url = $2, website_domain = $3, facebook_url = null where name = $1 and status = 'detected'", [name, `https://${host}${FIXTURE_SUFFIX}/`, `${host}${FIXTURE_SUFFIX}`]);
  }
  const fx = await startFixtureServer();
  const env = loadProspectingEnv({ ...process.env, AUDITOR_MAX_PAGES: "4" });
  const { handlers, close } = buildProspectingHandlers({
    db: prospecting, env, minDelayMs: 0, screenshotDir: DEFAULT_SCREENSHOT_DIR,
    network: { policy: fx.policy, resolver: async (h) => { if (h.endsWith(FIXTURE_SUFFIX)) return ["127.0.0.1"]; throw new DnsError("not_found", h); } },
  });
  let n = 0;
  try {
    for (;;) {
      const r = await processNextJob({ db: prospecting, handlers: { audit: handlers.audit }, allowedSteps: runner.allowedSteps.filter((s) => s === "audit"), workerId: "demo" });
      if (!r) break;
      n++;
      process.stdout.write(`audit ${n} : ${r.outcome}\n`);
    }
  } finally {
    await close();
    await fx.close();
  }
  const summary = await db.query("select classification, commercial_priority, count(*) n from agency.audits group by 1, 2 order by 1, 2");
  console.log(JSON.stringify(summary.rows));
  await db.close();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
