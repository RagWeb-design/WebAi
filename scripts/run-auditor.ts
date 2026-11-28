import { getDevDb } from "@/db/dev";
import { asRole } from "@/db/role-client";
import { buildProspectingHandlers } from "@/runners/handlers";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";

/**
 * Traite les tâches d'audit en attente sur la base locale, avec le réseau RÉEL (protégé contre les attaques SSRF).
 *   npm run agent:audit -- --max 5
 * À exécuter serveur Next arrêté (PGlite n'accepte qu'un processus à la fois).
 */
async function main(): Promise<void> {
  const i = process.argv.indexOf("--max");
  const max = i !== -1 ? Number(process.argv[i + 1]) : 5;
  const runner = startProspectingRunner(process.env);
  const { db } = await getDevDb();
  const prospecting = asRole(db, "app_prospecting");
  const { handlers, close } = buildProspectingHandlers({ db: prospecting, env: runner.env });
  try {
    for (let n = 0; n < max; n++) {
      const r = await processNextJob({ db: prospecting, handlers: { audit: handlers.audit }, allowedSteps: ["audit"], workerId: "cli-auditor" });
      if (!r) break;
      console.log(`audit ${n + 1} : ${r.outcome}${r.error ? ` (${r.error})` : ""}`);
    }
  } finally {
    await close();
    await db.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
