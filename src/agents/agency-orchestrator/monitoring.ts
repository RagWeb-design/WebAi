import { approvalQueue } from "./approvals";
import { agentForStep } from "./dependencies";
import type { OrchestratorRepository } from "./repository";
import { STEP_LABEL, type IncidentSource, type Severity } from "./types";

export interface MonitoringReport { opened: number; recurrences: number; notified: number }

/**
 * Détections. RÈGLES FERMES :
 *  - chaque tentative en échec devient (ou alimente) un incident, MÊME si une tentative suivante réussit : un incident ne se ferme jamais tout seul ;
 *  - une observation (tentative) n'est comptée qu'une fois (clé d'observation consommée dans la même transaction que l'incident) ;
 *  - ici, on ne dispatche rien, on ne relance rien : on constate.
 */
export async function monitor(repo: OrchestratorRepository, opts: { approvals?: boolean } = {}): Promise<MonitoringReport> {
  const report: MonitoringReport = { opened: 0, recurrences: 0, notified: 0 };
  const notifyIfNeeded = async (r: OrchestratorRepository, id: string, created: boolean, severity: Severity, title: string) => {
    // grave : notifié dès que la gravité est atteinte (y compris par escalade d'un incident existant) ; moyenne : à l'ouverture seulement
    if (severity !== "critical" && severity !== "high" && !(created && severity === "medium")) return;
    if (await r.notify({ kind: "incident", severity, title, link: `/command-center/monitoring/${id}`, dedupeKey: `incident:${id}:${severity}` })) report.notified++;
  };

  for (const run of await repo.finishedRunsToReview()) {
    const biz = run.businessId ?? "none";
    const label = STEP_LABEL[run.step];
    const agent = agentForStep(run.step);
    let source: IncidentSource, severity: Severity, fingerprint: string, title: string;
    if (run.outcome === "expired") { source = "job_expired"; severity = "medium"; fingerprint = `job_expired:${run.step}:${biz}`; title = `Bail expiré : exécution interrompue — ${label}`; }
    else if (run.outcome === "needs_human") { source = "job_needs_human"; severity = "medium"; fingerprint = `needs_human:${run.jobId}`; title = `Intervention humaine requise — ${label}`; }
    else if (run.outcome === "failed") { source = "job_failed"; severity = run.errorClass === "permanent" ? "high" : "medium"; fingerprint = `job_failed:${run.step}:${biz}`; title = `Échec définitif — ${label}`; }
    else { source = "job_failed"; severity = "low"; fingerprint = `job_failed:${run.step}:${biz}`; title = `Tentative en échec (nouvelle tentative prévue) — ${label}`; }
    await repo.inTransaction(async (r) => {
      if (!(await r.firstTime(`run:${run.id}`, "monitor.run_reviewed", "job", run.jobId, run.businessId, { outcome: run.outcome, attempt: run.attempt }))) return;
      const res = await r.recordIncident({ fingerprint, source, severity, title, detail: run.error, agentId: agent, step: run.step, jobId: run.jobId, businessId: run.businessId });
      if (res.created) report.opened++; else report.recurrences++;
      await notifyIfNeeded(r, res.id, res.created, severity, title);
    });
  }
  for (const j of await repo.stuckJobs()) {
    const title = `Tâche en file sans démarrage depuis plus de 30 min — ${STEP_LABEL[j.step]}`;
    const res = await repo.recordIncident({ fingerprint: `job_stuck:${j.id}`, source: "job_stuck", severity: "medium", title, detail: "Aucun runner ne l'a réclamée : agent non branché, runner arrêté ou étape non prise en charge.", agentId: agentForStep(j.step), step: j.step, jobId: j.id, businessId: j.businessId }, { bump: false });
    if (res.created) { report.opened++; await notifyIfNeeded(repo, res.id, true, "medium", title); }
  }
  for (const j of await repo.runningWithoutRun()) {
    const res = await repo.recordIncident({ fingerprint: `data_inconsistency:run_missing:${j.id}`, source: "data_inconsistency", severity: "low", title: "Tâche en cours sans tentative consignée", detail: "Le journal des tentatives est incomplet pour cette tâche.", agentId: agentForStep(j.step), step: j.step, jobId: j.id, businessId: j.businessId }, { bump: false });
    if (res.created) report.opened++;
  }
  for (const g of await repo.brokenResearchChains()) {
    const res = await repo.recordIncident({ fingerprint: `dependency_missing:research_build:${g.dossierId}`, source: "dependency_missing", severity: "low", title: "Dossier de recherche complet sans démonstration prévue",
      detail: "Le contrat Business Research → Website Builder prévoit une tâche build_demo ; elle est absente. L'orchestrateur la redépose avec la clé d'idempotence du contrat (sans doublon possible).", agentId: "business-research", step: "build_demo", businessId: g.businessId }, { bump: false });
    if (res.created) report.opened++;
  }
  if (opts.approvals) {
    for (const it of await approvalQueue(repo.sql, { includeAmounts: false })) {
      if (it.actionable && !it.decision && await repo.notify({ kind: "approval", severity: "info", title: `Validation à traiter : ${it.title}`, body: it.businessName, link: "/command-center/approvals", dedupeKey: `approval:${it.key}:${it.version}` })) report.notified++;
    }
  }
  return report;
}
