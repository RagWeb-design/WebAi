import { createPgClient } from "@/db/pg";
import { asRole } from "@/db/role-client";
import { buildProspectingHandlers } from "@/runners/handlers";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";

/**
 * Worker EXTERNE : traite la file unique `agency.jobs` depuis une machine qui possède Chromium (Vercel n'en fournit pas).
 *   DATABASE_URL=… npx tsx scripts/worker.ts [--once] [--interval 15]
 * Il se connecte avec le même rôle de connexion `app_web` que l'application et agit sous `app_prospecting` : AUCUNE clé d'infrastructure.
 * Ce n'est pas une seconde file : il réclame les mêmes tâches (`claim_job`, bail, idempotence) que les boutons du tableau de bord.
 */
const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? undefined : process.argv[i + 1] ?? ""; };
const flag = (name: string) => process.argv.includes(`--${name}`);

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL n'est pas configurée (rôle de connexion app_web, jamais un rôle propriétaire).");
  if (/^postgres(ql)?:\/\/(postgres|supabase_admin|service_role)[:.@]/i.test(url)) throw new Error("Cette chaîne utilise un rôle propriétaire : le worker n'accepte que le rôle de connexion app_web.");
  const runner = startProspectingRunner(process.env); // refuse tout secret d'infrastructure dans l'environnement
  const pg = createPgClient({ connectionString: url, caPem: process.env.DATABASE_SSL_CA?.replace(/\\n/g, "\n"), disableTls: process.env.DATABASE_SSL === "disable" });
  const db = asRole(Object.assign(pg.scoped("app_prospecting"), { scoped: pg.scoped }), "app_prospecting");
  const { handlers, close } = buildProspectingHandlers({ db, env: runner.env });
  const workerId = `external-${process.pid}`;
  const interval = Math.max(5, Number(arg("interval") ?? "15")) * 1000;
  let stop = false;
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { stop = true; });
  console.log(`Worker externe démarré (${flag("once") ? "une passe" : `toutes les ${interval / 1000} s`}).`);
  do {
    let handled = 0;
    for (;;) {
      const r = await processNextJob({ db, handlers, allowedSteps: runner.allowedSteps, workerId });
      if (!r) break;
      handled += 1;
      console.log(`${r.step} ${r.jobId} → ${r.outcome}${r.error ? ` (${r.error})` : ""}`);
      if (stop) break;
    }
    if (flag("once") || stop) { console.log(`${handled} tâche(s) traitée(s).`); break; }
    await new Promise((res) => setTimeout(res, interval));
  } while (!stop);
  await close();
  await pg.close();
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
