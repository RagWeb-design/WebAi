import { NextResponse } from "next/server";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { buildProspectingHandlers } from "@/runners/handlers";
import { startProspectingRunner } from "@/runners/prospecting";
import { runTick } from "@/runners/tick";
import { processNextJob } from "@/runners/worker";

/**
 * Passe de traitement de la file `agency.jobs`, déclenchée par un planificateur gratuit (pg_cron + pg_net de Supabase, voir
 * deploy/supabase/schedule-worker-tick.sql). Même agents, même rôle (`app_prospecting`), même file que le worker Docker et que les
 * boutons de l'interface : rien n'est dupliqué. POST seulement. Elle est derrière la garde d'accès de l'application (HTTP Basic),
 * comme toute autre route : aucun contournement n'est introduit.
 */
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const BUDGET_MS = 240_000; // marge sous les 300 s de la fonction
const MIN_REMAINING_MS = 75_000; // une tâche avec navigateur peut durer plus d'une minute

export async function POST(): Promise<NextResponse> {
  try {
    const runner = startProspectingRunner(process.env); // refuse toute clé d'infrastructure dans l'environnement
    const { db } = await getAppDb();
    const prospecting = asRole(db, "app_prospecting");
    const { handlers, close } = buildProspectingHandlers({ db: prospecting, env: runner.env });
    try {
      const workerId = `tick-${process.env.VERCEL_DEPLOYMENT_ID?.slice(-8) ?? "local"}`;
      const result = await runTick({
        recover: async () => Number((await prospecting.query<{ n: number }>("select agency.requeue_expired_jobs() n")).rows[0]?.n ?? 0),
        next: () => processNextJob({ db: prospecting, handlers, allowedSteps: runner.allowedSteps, workerId }),
      }, { budgetMs: BUDGET_MS, minRemainingMs: MIN_REMAINING_MS });
      return NextResponse.json({ ok: true, ...result }, { headers: { "cache-control": "no-store" } });
    } finally {
      await close();
    }
  } catch (e) {
    // Message d'erreur seulement (jamais la chaîne de connexion) ; le planificateur ne réessaie pas, la passe suivante reprend.
    return NextResponse.json({ ok: false, error: (e as Error).message.slice(0, 300) }, { status: 500, headers: { "cache-control": "no-store" } });
  }
}
