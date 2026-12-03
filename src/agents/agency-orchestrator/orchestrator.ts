import { dispatchPending, type DispatchReport } from "./dispatcher";
import { monitor, type MonitoringReport } from "./monitoring";
import type { OrchestratorRepository } from "./repository";
import { recover } from "./recovery";

export const LOCK_NAME = "orchestrator";
export interface TickOptions {
  workerId: string;
  /** Redépose les tâches perdues d'une chaîne du CONTRAT (jamais une étape sans arête de contrat). */
  repairChains?: boolean;
  notifyApprovals?: boolean;
  limit?: number;
  now?: Date;
}
export type TickReport =
  | { skipped: "locked" }
  | { skipped: null; recovered: { jobs: number; dispatches: number }; monitoring: MonitoringReport; repaired: number; dispatch: DispatchReport };

/**
 * Orchestrateur : UNE passe (`tick`) à la fois, protégée par un verrou à bail. Il n'exécute AUCUN agent et n'a aucune autorisation propre :
 *  1. reprise après panne ; 2. observation (incidents, notifications) ; 3. réparation des chaînes du contrat ; 4. dépôt des demandes dans la file existante.
 * Les runners (prospection / production) restent seuls à réclamer et exécuter les tâches : l'orchestrateur ne transforme aucun agent de préparation en agent d'exécution.
 * Appelé périodiquement par un runner ou un planificateur (rien n'est planifié automatiquement par ce dépôt) ; sans appel, rien ne se passe.
 */
export class Orchestrator {
  constructor(private readonly repo: OrchestratorRepository, private readonly leaseSeconds = 120) {}

  async tick(o: TickOptions): Promise<TickReport> {
    if (!(await this.repo.acquireLock(LOCK_NAME, o.workerId, this.leaseSeconds))) return { skipped: "locked" };
    try {
      const recovered = await recover(this.repo);
      const monitoring = await monitor(this.repo, { approvals: o.notifyApprovals ?? true });
      let repaired = 0;
      if (o.repairChains ?? true) {
        for (const g of await this.repo.brokenResearchChains()) {
          if (await this.repo.requestDispatch({ step: "build_demo", businessId: g.businessId, payload: { businessId: g.businessId, dossierId: g.dossierId, chain: "research→build_demo" }, priority: 6, requestKey: `repair:build_demo:${g.dossierId}`, reason: "Réparation de la chaîne du contrat Business Research → Website Builder." })) repaired++;
        }
      }
      const dispatch = await dispatchPending(this.repo, o.workerId, { ...(o.limit ? { limit: o.limit } : {}), ...(o.now ? { now: o.now } : {}) });
      if (recovered.jobs + recovered.dispatches + monitoring.opened + repaired + dispatch.dispatched + dispatch.refused > 0) {
        await this.repo.logEvent("orchestrator.tick", "orchestrator", o.workerId, null, { recovered, monitoring, repaired, dispatch });
      }
      return { skipped: null, recovered, monitoring, repaired, dispatch };
    } finally {
      await this.repo.releaseLock(LOCK_NAME, o.workerId);
    }
  }
}
