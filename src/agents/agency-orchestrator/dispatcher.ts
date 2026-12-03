import { hashInput, idempotencyKey, STEP_ZONE } from "@/core/jobs";
import { DISPATCH_VERSION, FORBIDDEN_STEPS, dispatchRefusal, relaunchRefusal } from "./policies";
import type { DispatchRow, OrchestratorRepository } from "./repository";
import { order, readiness } from "./scheduler";

export interface DispatchReport { dispatched: number; refused: number; released: number; waiting: number }

/**
 * Transforme les demandes retenues en tâches de la file EXISTANTE (`agency.enqueue_job`). Le dispatcher ne lance aucun agent, ne contourne aucune zone :
 *  - `provision` et toute étape de la zone production sont refusées ici, en plus du refus de la base ;
 *  - une demande refusée garde sa raison, jamais supprimée ;
 *  - une erreur technique remet la demande en attente (3 essais, puis refus et incident via la reprise).
 */
export async function dispatchPending(repo: OrchestratorRepository, worker: string, opts: { limit?: number; now?: Date } = {}): Promise<DispatchReport> {
  const now = opts.now ?? new Date();
  const report: DispatchReport = { dispatched: 0, refused: 0, released: 0, waiting: 0 };
  const claimed = order((await repo.claimDispatches(worker, opts.limit ?? 10)).map((d) => ({ ...d, createdAt: d.createdAt, afterId: d.afterDispatchId, notBefore: d.notBefore })));
  for (const d of claimed) {
    try {
      const dep = d.afterDispatchId ? await repo.dependencyOutcome(d.afterDispatchId) : "none";
      const ready = readiness({ id: d.id, priority: d.priority, createdAt: d.createdAt, afterId: d.afterDispatchId, notBefore: d.notBefore, expiresAt: d.expiresAt }, dep, now);
      if (!ready.ready) { // la base ne livre que les demandes prêtes ; ceci double la vérification
        if (dep === "failed") { await repo.markRefused(d.id, "La dépendance n'a pas abouti."); report.refused++; } else { await repo.releaseDispatch(d.id); report.waiting++; }
        continue;
      }
      const reason = await process(repo, d);
      if (reason.kind === "refused") { await repo.markRefused(d.id, reason.reason); report.refused++; await repo.logEvent("dispatch.refused", "dispatch", d.id, d.businessId, { step: d.step, reason: reason.reason }); }
      else { await repo.markDispatched(d.id, reason.jobId); report.dispatched++; await repo.logEvent("dispatch.enqueued", "dispatch", d.id, d.businessId, { step: d.step, jobId: reason.jobId, by: d.requestedByKind }); }
    } catch (e) {
      if (d.attempts >= 3) { await repo.markRefused(d.id, `Erreur technique répétée : ${(e as Error).message}`); report.refused++; }
      else { await repo.releaseDispatch(d.id); report.released++; }
    }
  }
  return report;
}

type Outcome = { kind: "dispatched"; jobId: string } | { kind: "refused"; reason: string };

async function process(repo: OrchestratorRepository, d: DispatchRow): Promise<Outcome> {
  if ((FORBIDDEN_STEPS as readonly string[]).includes(d.step) || STEP_ZONE[d.step] === "production") return { kind: "refused", reason: "Étape de la zone production : jamais mise en file par le centre de contrôle." };
  if (d.relaunchOfJob) return relaunch(repo, d);
  const biz = await repo.businessStatus(d.businessId);
  const equivalentActive = await repo.equivalentActive(d.step, d.businessId);
  const dossierId = d.step === "build_demo" && d.businessId ? await repo.latestCompleteDossier(d.businessId) : null;
  const chain = typeof d.payload["chain"] === "string";
  // Une réparation de chaîne du contrat n'est pas une planification manuelle : mêmes garde-fous métier, mais l'étape est celle du contrat.
  const refusal = !biz && chain ? "Prospect introuvable."
    : dispatchRefusal({ step: d.step, businessId: d.businessId, businessStatus: biz?.status ?? null, equivalentActive, hasPrerequisite: d.step === "build_demo" ? dossierId !== null : true });
  if (refusal) return { kind: "refused", reason: refusal };
  const payload: Record<string, unknown> = d.step === "build_demo" ? { businessId: d.businessId, dossierId } : { businessId: d.businessId };
  // Réparation de chaîne : MÊME clé que l'agent amont (contrat) → aucun doublon possible avec sa propre mise en file.
  const input = chain ? { businessId: d.businessId, dossierId } : { ...payload, request: d.requestKey };
  const key = idempotencyKey({ leadId: d.businessId, step: d.step, input, version: chain ? "1" : DISPATCH_VERSION });
  const jobId = await repo.enqueue({ step: d.step, businessId: d.businessId, payload, key, hash: hashInput(input) });
  return jobId ? { kind: "dispatched", jobId } : { kind: "refused", reason: "Une tâche équivalente existe déjà (idempotence) : rien n'a été dupliqué." };
}

async function relaunch(repo: OrchestratorRepository, d: DispatchRow): Promise<Outcome> {
  const job = await repo.job(d.relaunchOfJob!);
  if (!job) return { kind: "refused", reason: "Tâche d'origine introuvable." };
  const biz = await repo.businessStatus(job.businessId);
  const refusal = relaunchRefusal({
    step: job.step, status: job.status, errorClass: job.errorClass, businessStatus: biz?.status ?? null, businessId: job.businessId,
    priorRelaunches: Math.max(0, (await repo.relaunchCount(job.id)) - 1), equivalentActive: await repo.equivalentActive(job.step, job.businessId),
  });
  if (refusal) return { kind: "refused", reason: refusal };
  // Même clé et même entrée : une tâche échouée sort de l'index d'unicité, une tâche en file ou terminée n'y sort pas → jamais de doublon.
  const jobId = await repo.enqueue({ step: job.step, businessId: job.businessId, runId: job.runId, payload: job.payload, key: job.idempotencyKey, hash: job.inputHash, maxAttempts: job.maxAttempts });
  return jobId ? { kind: "dispatched", jobId } : { kind: "refused", reason: "Une tâche équivalente existe déjà (idempotence)." };
}
