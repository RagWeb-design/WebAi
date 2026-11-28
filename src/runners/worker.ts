import type { AgentContext, AgentHandler } from "@/core/agent";
import { AgentError } from "@/core/errors";
import { hashInput, idempotencyKey, type Job, type JobStep } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";

export type Handlers = Partial<Record<JobStep, AgentHandler>>;

export interface WorkerOptions {
  db: SqlClient;
  handlers: Handlers;
  /** Étapes que ce runner a le droit de réclamer (jamais `provision` pour la prospection). */
  allowedSteps: readonly JobStep[];
  workerId: string;
  now?: () => Date;
}

export interface JobReport {
  jobId: string;
  step: JobStep;
  outcome: "done" | "needs_human" | "retry" | "failed";
  error?: string;
}

interface JobRow {
  id: string;
  run_id: string | null;
  business_id: string | null;
  step: JobStep;
  status: Job["status"];
  attempts: number;
  max_attempts: number;
  idempotency_key: string;
  input_hash: string;
  payload: Record<string, unknown>;
}

/**
 * Traite UNE tâche : la réclame, appelle son agent, puis la termine ou la fait échouer selon la classe
 * d'erreur. Renvoie null s'il n'y a rien à faire. Une erreur d'agent n'arrête jamais le runner.
 */
export async function processNextJob(opts: WorkerOptions): Promise<JobReport | null> {
  // On ne réclame que les étapes autorisées ET dotées d'un agent : une tâche dont l'agent n'existe pas encore
  // reste en file, intacte, au lieu d'être marquée en échec.
  const steps = opts.allowedSteps.filter((s) => opts.handlers[s] !== undefined);
  if (steps.length === 0) return null;
  const claimed = await opts.db.query<JobRow>("select * from agency.claim_job($1::text[], $2)", [steps, opts.workerId]);
  const row = claimed.rows[0];
  if (!row) return null;

  const job: Job = {
    id: row.id, runId: row.run_id, leadId: row.business_id, step: row.step, status: row.status, attempts: row.attempts,
    maxAttempts: row.max_attempts, idempotencyKey: row.idempotency_key, inputHash: row.input_hash, payload: row.payload,
  };
  const handler = opts.handlers[job.step];
  const ctx: AgentContext = {
    now: opts.now ?? (() => new Date()),
    log: (event, data) => void opts.db.query("select agency.log_event($1, $2::uuid, $3::jsonb)", [event, job.leadId, JSON.stringify(data ?? {})]),
  };

  const fail = async (errorClass: "transient" | "permanent" | "needs_human", message: string, retryAfterMs?: number) => {
    await opts.db.query("select agency.fail_job($1::uuid, $2, $3, make_interval(secs => $4::float8))", [
      job.id, errorClass, message.slice(0, 500), (retryAfterMs ?? 60_000) / 1000,
    ]);
  };

  if (!handler) {
    await fail("permanent", `Aucun agent n'est branché sur l'étape ${job.step}.`);
    return { jobId: job.id, step: job.step, outcome: "failed", error: "no_handler" };
  }

  try {
    const outcome = await handler.run(job, ctx);
    if (outcome.kind === "needs_human") {
      await fail("needs_human", outcome.reason);
      return { jobId: job.id, step: job.step, outcome: "needs_human" };
    }
    // Suites : mises en file de façon idempotente, avant de marquer la tâche terminée.
    for (const next of outcome.next) {
      const input = next.idempotencyInput ?? { from: job.id, payload: next.payload ?? {} };
      await opts.db.query("select agency.enqueue_job($1, $2::uuid, $3::uuid, $4::jsonb, $5, $6, $7)", [
        next.step, next.leadId ?? job.leadId, next.runId ?? job.runId, JSON.stringify(next.payload ?? {}),
        idempotencyKey({ leadId: next.leadId ?? job.leadId, step: next.step, input, version: "1" }), hashInput(input), next.maxAttempts ?? 3,
      ]);
    }
    await opts.db.query("select agency.complete_job($1::uuid)", [job.id]);
    return { jobId: job.id, step: job.step, outcome: "done" };
  } catch (e) {
    const errorClass = e instanceof AgentError ? e.errorClass : "transient"; // erreur inconnue : essais bornés par max_attempts
    const retryAfterMs = (e as { retryAfterMs?: number }).retryAfterMs;
    await fail(errorClass, (e as Error).message, retryAfterMs);
    const exhausted = errorClass === "transient" && job.attempts < job.maxAttempts;
    return {
      jobId: job.id, step: job.step, outcome: errorClass === "needs_human" ? "needs_human" : exhausted ? "retry" : "failed",
      error: (e as Error).message,
    };
  }
}
