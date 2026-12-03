import { FixtureProvider } from "@/agents/prospector/fixture-provider";
import { runDiscovery } from "@/agents/prospector/prospector";
import { DisabledBrowserAnalyzer } from "@/agents/website-auditor/browser";
import { FIXTURE_SUFFIX, startFixtureServer } from "@/agents/website-auditor/fixtures/sites";
import { DnsError } from "@/agents/website-auditor/ssrf";
import { PublisherAdminRepository } from "@/agents/demo-publisher/repository";
import { BuilderReviewRepository } from "@/agents/website-builder/repository";
import { loadProspectingEnv } from "@/core/env";
import { hashInput } from "@/core/jobs";
import { getDevDb } from "@/db/dev";
import { asRole } from "@/db/role-client";
import { buildProspectingHandlers } from "@/runners/handlers";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";

/**
 * Démonstration HORS LIGNE du Demo Publisher : aucun trafic externe, aucun service payant, aucun hébergement.
 *   npm run demo:publisher
 * Génère des démonstrations FICTIVES avec le Builder, puis met en scène les états du tableau de bord :
 *   Chez Soleil : validée, partage autorisé, export préparé  |  Hôtel Palmeraie : validée, partage NON autorisé
 *   Cabinet Équilibre : en attente de validation             |  Boutique Wax Élégance : exportée puis désactivée
 * Les avis et autorisations sont des actes HUMAINS : ici ils sont posés avec l'humain déclaré de la base locale, uniquement pour la démonstration.
 * Réservé à la base locale : à lancer serveur Next arrêté. Résultat visible dans /publisher.
 */
const SITES: { name: string; host: string; rename: string }[] = [
  { name: "Clinique Exemple Santé", host: "vitrine", rename: "Chez Soleil" },
  { name: "Hôtel Exemple Kaloum", host: "hotel", rename: "Hôtel Palmeraie" },
  { name: "Garage Exemple Auto Plus", host: "cabinet", rename: "Cabinet Équilibre" },
  { name: "Boutique Exemple Mode", host: "boutique", rename: "Boutique Wax Élégance" },
];

async function main(): Promise<void> {
  const runner = startProspectingRunner(process.env);
  const { db, adminUserId } = await getDevDb();
  const prospecting = asRole(db, "app_prospecting");
  await runDiscovery({ db: prospecting, provider: new FixtureProvider(), maxResultsCap: 40 }, { sector: "any", city: "Conakry", limit: 40, trigger: "manual" });
  const ids: Record<string, string> = {};
  for (const s of SITES) {
    const r = await db.query<{ id: string }>(
      `update agency.businesses set website_url = $2, website_domain = $3, facebook_url = null, source = 'openstreetmap', source_id = source_id || '-pub', name = $4, normalized_name = lower($4)
        where name = $1 returning id`, [s.name, `https://${s.host}${FIXTURE_SUFFIX}/`, `${s.host}${FIXTURE_SUFFIX}`, s.rename]);
    if (r.rows[0]) {
      ids[s.rename] = r.rows[0].id;
      await db.query("update agency.businesses set status = 'analyzed' where id = $1 and status = 'detected'", [r.rows[0].id]);
      const input = { businessId: r.rows[0].id, demo: "publisher" };
      await db.query("select agency.enqueue_job('research', $1::uuid, null, $2::jsonb, $3, $4)", [r.rows[0].id, JSON.stringify({ businessId: r.rows[0].id }), `demo-publisher-research-${r.rows[0].id}`, hashInput(input)]);
    }
  }
  const fx = await startFixtureServer();
  const env = loadProspectingEnv({ ...process.env });
  const { handlers, close } = buildProspectingHandlers({
    db: prospecting, env, minDelayMs: 0, browser: new DisabledBrowserAnalyzer(),
    network: { policy: fx.policy, resolver: async (h) => { if (h.endsWith(FIXTURE_SUFFIX)) return ["127.0.0.1"]; throw new DnsError("not_found", h); } },
  });
  const drain = async (step: "research" | "build_demo" | "publish_demo") => {
    for (;;) {
      const r = await processNextJob({ db: prospecting, handlers: { [step]: handlers[step]! }, allowedSteps: runner.allowedSteps.filter((x) => x === step), workerId: "demo" });
      if (!r) break;
      process.stdout.write(`${step} : ${r.outcome}${r.error ? ` (${r.error})` : ""}\n`);
    }
  };
  try {
    await drain("research");
    await drain("build_demo");
    const admin = asRole(db, "app_admin", { adminUserId });
    const review = new BuilderReviewRepository(admin, adminUserId);
    const pub = new PublisherAdminRepository(admin, adminUserId);
    const buildOf = async (name: string) => (await db.query<{ id: string }>("select id from agency.site_builds where business_id = $1 order by version desc limit 1", [ids[name]])).rows[0]?.id;
    const publish = async (name: string, buildId: string) => {
      const payload = { businessId: ids[name], buildId, channel: "zip" };
      await db.query("select agency.enqueue_job('publish_demo', $1::uuid, null, $2::jsonb, $3, $4)", [ids[name], JSON.stringify(payload), `demo-pub-${buildId}`, hashInput(payload)]);
      await drain("publish_demo");
    };
    for (const name of ["Chez Soleil", "Hôtel Palmeraie", "Boutique Wax Élégance"]) {
      const b = await buildOf(name);
      if (b) process.stdout.write(`avis humain ${name} : ${JSON.stringify(await review.review(b, "validated", "Démonstration fictive validée pour la mise en scène"))}\n`);
    }
    for (const name of ["Chez Soleil", "Boutique Wax Élégance"]) {
      const b = await buildOf(name);
      if (!b) continue;
      const g = await pub.grantShare(b, { scope: "zip_export", days: 14, note: "Mise en scène (entreprise fictive)" });
      process.stdout.write(`autorisation ${name} : ${JSON.stringify(g)}\n`);
      if (g.ok) await publish(name, b);
    }
    const shop = await buildOf("Boutique Wax Élégance");
    if (shop) process.stdout.write(`désactivation Boutique : ${JSON.stringify(await pub.deactivateDemo(shop, "Mise en scène : proposition refusée"))}\n`);
  } finally {
    await close();
    await fx.close();
  }
  const rows = await db.query("select bs.name, s.version, s.review_status, (select status from agency.demo_shares x where x.site_build_id = s.id order by granted_at desc limit 1) as partage, (select status from agency.demo_publications x where x.site_build_id = s.id order by created_at desc limit 1) as export from agency.site_builds s join agency.businesses bs on bs.id = s.business_id order by bs.name");
  console.log(JSON.stringify(rows.rows, null, 1));
  await db.close();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
