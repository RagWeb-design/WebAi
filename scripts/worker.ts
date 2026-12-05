import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPgClient } from "@/db/pg";
import { asRole } from "@/db/role-client";
import { buildProspectingHandlers } from "@/runners/handlers";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";
import { runWorkerLoop } from "@/runners/worker-loop";
import { WorkerHealth, pingHeartbeat, startHealthServer, startWatchdog } from "@/runners/worker-health";

/**
 * Worker EXTERNE : traite la file unique `agency.jobs` depuis une machine qui possède Chromium (Vercel n'en fournit pas).
 *   DATABASE_URL=… npx tsx scripts/worker.ts [--once] [--interval 15] [--max-minutes 25]
 * Il se connecte avec le même rôle de connexion `app_web` que l'application et agit sous `app_prospecting` : AUCUNE clé d'infrastructure.
 * Ce n'est pas une seconde file : il réclame les mêmes tâches (`claim_job`, bail, idempotence) que les boutons du tableau de bord.
 * Hébergement : docs/ARCHITECTURE-WORKER.md (conteneur permanent, ou passes planifiées).
 * Code de sortie : 0 si la dernière passe s'est bien terminée, 1 sinon (planificateur) ; 2 si la configuration est refusée.
 */
const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? undefined : process.argv[i + 1] ?? ""; };
const flag = (name: string) => process.argv.includes(`--${name}`);

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL n'est pas configurée (rôle de connexion app_web, jamais un rôle propriétaire).");
  if (/^postgres(ql)?:\/\/(postgres|supabase_admin|service_role)[:.@]/i.test(url)) throw new Error("Cette chaîne utilise un rôle propriétaire : le worker n'accepte que le rôle de connexion app_web.");
  const runner = startProspectingRunner(process.env); // refuse tout secret d'infrastructure dans l'environnement
  // Autorité de certification : variable DATABASE_SSL_CA, sinon le certificat PUBLIC de Supabase fourni dans le dépôt (la vérification TLS reste active).
  const caFile = resolve(process.cwd(), process.env.DATABASE_SSL_CA_FILE ?? "docs/certs/supabase-root-2021-ca.pem");
  const caPem = process.env.DATABASE_SSL_CA?.replace(/\\n/g, "\n") ?? (existsSync(caFile) ? readFileSync(caFile, "utf8") : undefined);
  const pg = createPgClient({ connectionString: url, caPem, disableTls: process.env.DATABASE_SSL === "disable" });
  const db = asRole(Object.assign(pg.scoped("app_prospecting"), { scoped: pg.scoped }), "app_prospecting");
  const { handlers, close } = buildProspectingHandlers({ db, env: runner.env });
  const workerId = process.env.WORKER_ID?.trim() || `external-${process.pid}`;
  const intervalMs = Math.max(5, Number(arg("interval") ?? "15")) * 1000;
  const maxMinutes = arg("max-minutes") !== undefined ? Number(arg("max-minutes")) : undefined;
  const stopSignal = { stop: false };
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { stopSignal.stop = true; });
  const stamp = () => new Date().toISOString();
  const log = (line: string) => console.log(`${stamp()} ${line}`);
  log(`Worker externe démarré (${flag("once") ? "une passe" : `toutes les ${intervalMs / 1000} s`}${maxMinutes ? `, ${maxMinutes} min maximum` : ""}).`);

  // Supervision : sonde locale (WORKER_HEALTH_PORT), chien de garde (WORKER_STALL_MINUTES, 15 par défaut), signal de vie facultatif (HEARTBEAT_URL).
  const health = new WorkerHealth();
  const staleMs = Math.max(2, Number(process.env.WORKER_STALL_MINUTES ?? "15")) * 60_000;
  const healthPort = Number(process.env.WORKER_HEALTH_PORT ?? "0");
  if (healthPort > 0) startHealthServer(healthPort, health, staleMs);
  if (!flag("once")) {
    startWatchdog(health, staleMs, (idle) => {
      console.error(`${stamp()} Worker figé depuis ${Math.round(idle / 1000)} s : arrêt pour redémarrage automatique (les tâches en cours reprennent à l'expiration de leur bail).`);
      process.exit(3);
    });
  }

  const result = await runWorkerLoop({
    async recover() { health.activity(); return Number((await db.query<{ n: number }>("select agency.requeue_expired_jobs() n")).rows[0]?.n ?? 0); },
    async handle(shouldStop) {
      let handled = 0;
      for (;;) {
        const r = await processNextJob({ db, handlers, allowedSteps: runner.allowedSteps, workerId });
        health.activity();
        if (!r) break;
        handled += 1;
        log(`${r.step} ${r.jobId} → ${r.outcome}${r.error ? ` (${r.error})` : ""}`);
        if (shouldStop()) break;
      }
      return handled;
    },
  }, {
    once: flag("once"), intervalMs, maxRuntimeMs: maxMinutes ? maxMinutes * 60_000 : undefined, log,
    onPass: ({ ok, handled }) => { health.passDone(ok, handled); if (ok) void pingHeartbeat(process.env.HEARTBEAT_URL); },
  }, stopSignal);

  log(`Arrêt : ${result.passes} passe(s), ${result.handled} tâche(s) traitée(s), ${result.recovered} reprise(s) de bail, ${result.failedPasses} passe(s) en échec.`);
  await close();
  await pg.close();
  return result.healthy ? 0 : 1;
}

main().then((code) => process.exit(code), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(2); });
