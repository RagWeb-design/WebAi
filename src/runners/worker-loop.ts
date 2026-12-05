/**
 * Boucle du worker externe : tourne sans surveillance (conteneur, planificateur) et se remet seule d'une panne passagère.
 *
 * - une « passe » traite les tâches disponibles jusqu'à ce qu'il n'y en ait plus (ou que l'arrêt soit demandé) ;
 * - avant chaque passe, les tâches dont le bail a expiré (worker tué en cours de route) sont remises en file ;
 * - une erreur de passe (base injoignable, connexion coupée) ne fait pas tomber le processus : attente exponentielle bornée, puis nouvel essai ;
 * - `once` : une seule passe, code de sortie non nul si elle échoue (pour un planificateur) ;
 * - `maxRuntimeMs` : arrêt propre au-delà de cette durée (limite d'un job d'intégration continue).
 * Aucun secret n'est journalisé : seuls les messages d'erreur sont écrits.
 */
export interface LoopPass {
  /** Traite des tâches jusqu'à épuisement ; renvoie le nombre de tâches traitées. */
  handle(shouldStop: () => boolean): Promise<number>;
  /** Remet en file les tâches dont le bail a expiré ; renvoie leur nombre. */
  recover(): Promise<number>;
}

export interface LoopOptions {
  once: boolean;
  intervalMs: number;
  maxRuntimeMs?: number | undefined;
  maxBackoffMs?: number | undefined;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  /** Appelé à la fin de chaque passe (supervision : sonde de santé, signal de vie). */
  onPass?: (info: { ok: boolean; handled: number }) => void;
}

export interface LoopResult {
  passes: number;
  handled: number;
  recovered: number;
  failedPasses: number;
  /** Vrai si la dernière passe s'est terminée normalement. */
  healthy: boolean;
}

export async function runWorkerLoop(pass: LoopPass, opts: LoopOptions, stopSignal: { stop: boolean } = { stop: false }): Promise<LoopResult> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = opts.log ?? (() => undefined);
  const maxBackoff = opts.maxBackoffMs ?? 5 * 60_000;
  const started = now();
  const expired = () => opts.maxRuntimeMs !== undefined && now() - started >= opts.maxRuntimeMs;
  const shouldStop = () => stopSignal.stop || expired();

  const result: LoopResult = { passes: 0, handled: 0, recovered: 0, failedPasses: 0, healthy: true };
  let consecutiveFailures = 0;
  do {
    result.passes += 1;
    try {
      const recovered = await pass.recover();
      result.recovered += recovered;
      if (recovered > 0) log(`${recovered} tâche(s) à bail expiré remise(s) en file.`);
      const handled = await pass.handle(shouldStop);
      result.handled += handled;
      result.healthy = true;
      consecutiveFailures = 0;
      log(`Passe ${result.passes} : ${handled} tâche(s) traitée(s).`);
      opts.onPass?.({ ok: true, handled });
    } catch (e) {
      result.failedPasses += 1;
      result.healthy = false;
      consecutiveFailures += 1;
      log(`Passe ${result.passes} en échec : ${(e as Error).message}`);
      opts.onPass?.({ ok: false, handled: 0 });
    }
    if (opts.once || shouldStop()) break;
    const wait = consecutiveFailures === 0 ? opts.intervalMs : Math.min(maxBackoff, opts.intervalMs * 2 ** Math.min(consecutiveFailures, 10));
    await sleep(wait);
  } while (!shouldStop());
  return result;
}
