import { ProspectorAgent, createProvider } from "@/agents/prospector/prospector";
import { hashInput } from "@/core/jobs";
import { getDevDb } from "@/db/dev";
import { asRole } from "@/db/role-client";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";

/**
 * Lance une recherche du Prospector sur la base locale de développement.
 *   npm run agent:prospect -- --sector restaurant --city Conakry --limit 20
 * À exécuter serveur Next arrêté (PGlite n'accepte qu'un processus à la fois).
 */
const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
};

async function main(): Promise<void> {
  const sector = arg("sector", "any");
  const city = arg("city", "Conakry");
  const limit = Number(arg("limit", "20"));

  const runner = startProspectingRunner(process.env);
  if (runner.env.PROSPECTOR_PROVIDER === "google_places" && !process.argv.includes("--confirm-paid")) {
    console.error("Google Places est facturé : relancez avec --confirm-paid pour confirmer.");
    process.exit(1);
  }
  const { db } = await getDevDb();
  const prospecting = asRole(db, "app_prospecting");
  const payload = { sector, city, limit, trigger: "manual" as const };
  const input = { ...payload, at: Date.now() };
  await db.query("select agency.enqueue_job('discover', null, null, $1::jsonb, $2, $3)", [
    JSON.stringify(payload), `discover-${hashInput(input)}`, hashInput(input),
  ]);
  const report = await processNextJob({
    db: prospecting,
    handlers: { discover: new ProspectorAgent({ db: prospecting, provider: createProvider(runner.env), maxResultsCap: runner.env.PROSPECTOR_MAX_RESULTS_PER_RUN }) },
    allowedSteps: runner.allowedSteps,
    workerId: "cli",
  });
  const run = await db.query("select counters from agency.runs order by started_at desc limit 1");
  console.log(report, JSON.stringify(run.rows[0]));
  await db.close();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
