import type { JobReport } from "./worker";

/**
 * Une « passe » de traitement déclenchée de l'extérieur (planificateur gratuit : pg_cron de Supabase → cette route sur Vercel).
 * Traite des tâches jusqu'à épuisement de la file ou du budget de temps, puis rend la main : une fonction Vercel est limitée en durée
 * (300 s sur l'offre gratuite) ; une tâche interrompue garde son bail, qui expire, et reprend à la passe suivante.
 * Aucune donnée de tâche n'est renvoyée : seulement des compteurs.
 */
export interface TickDeps {
  /** Réclame et traite UNE tâche ; null s'il n'y en a plus. */
  next: () => Promise<JobReport | null>;
  /** Remet en file les tâches dont le bail a expiré. */
  recover: () => Promise<number>;
  now?: () => number;
}

export interface TickOptions {
  /** Durée maximale de la passe. */
  budgetMs: number;
  /** On ne démarre pas une nouvelle tâche s'il reste moins que cela (une tâche avec navigateur peut durer une minute). */
  minRemainingMs: number;
}

export interface TickResult {
  recovered: number;
  handled: number;
  byOutcome: Record<string, number>;
  /** Pourquoi la passe s'est arrêtée. */
  stoppedBy: "empty" | "budget";
  elapsedMs: number;
}

export async function runTick(deps: TickDeps, opts: TickOptions): Promise<TickResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const recovered = await deps.recover();
  const byOutcome: Record<string, number> = {};
  let handled = 0;
  let stoppedBy: TickResult["stoppedBy"] = "empty";
  for (;;) {
    if (opts.budgetMs - (now() - started) < opts.minRemainingMs) { stoppedBy = "budget"; break; }
    const r = await deps.next();
    if (!r) break;
    handled += 1;
    byOutcome[r.outcome] = (byOutcome[r.outcome] ?? 0) + 1;
  }
  return { recovered, handled, byOutcome, stoppedBy, elapsedMs: now() - started };
}
