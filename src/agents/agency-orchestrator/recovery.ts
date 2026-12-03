import type { OrchestratorRepository } from "./repository";

/**
 * Reprise après panne, SANS second mécanisme : on réutilise `agency.requeue_expired_jobs` (tâches dont le bail a expiré : remises en file ou échouées si les essais
 * sont épuisés) et `agency.cmd_recover_dispatches` (réclamations d'un orchestrateur interrompu : retour en attente ; au troisième essai : refus, intervention humaine).
 * Rien n'est supprimé : chaque tentative interrompue garde sa ligne dans `cmd_job_runs` (issue « expirée ») et alimente un incident.
 */
export async function recover(repo: OrchestratorRepository): Promise<{ jobs: number; dispatches: number }> {
  return { jobs: await repo.requeueExpiredJobs(), dispatches: await repo.recoverDispatches() };
}
