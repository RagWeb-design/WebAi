import { createHash } from "node:crypto";

/**
 * Contrat des tâches échangées entre agents.
 * Les agents ne se parlent jamais directement : chacun lit une tâche, écrit son résultat en base
 * et met en file la tâche suivante.
 */

export const JOB_STEPS = [
  "discover", // Prospector
  "audit", // Website Auditor
  "research", // Business Research
  "build_demo", // Website Builder (démonstration)
  "publish_demo", // Demo Publisher
  "draft_outreach", // Outreach
  "follow_up", // Sales Manager
  "prepare_package", // Client Onboarding & Deployment, mode préparation (P2, sans identifiants)
  "provision", // Client Onboarding & Deployment, mode production (P3, après acompte)
  "purge_demo", // Orchestrateur : expiration et suppression des démonstrations
] as const;
export type JobStep = (typeof JOB_STEPS)[number];

/**
 * Zone d'exécution de chaque étape. Un runner ne réclame que les étapes de ses zones :
 * `provision` (création de projets chez le client) n'existe que dans la zone production.
 */
export const STEP_ZONE: Record<JobStep, "prospecting" | "preparation" | "production"> = {
  discover: "prospecting",
  audit: "prospecting",
  research: "prospecting",
  build_demo: "prospecting",
  publish_demo: "prospecting",
  draft_outreach: "prospecting",
  follow_up: "prospecting",
  purge_demo: "prospecting",
  prepare_package: "preparation",
  provision: "production",
};

export function stepsForZones(zones: readonly ("prospecting" | "preparation" | "production")[]): JobStep[] {
  return JOB_STEPS.filter((s) => zones.includes(STEP_ZONE[s]));
}

export type JobStatus = "queued" | "running" | "done" | "failed" | "needs_human" | "cancelled";

export interface Job {
  id: string;
  runId: string | null;
  leadId: string | null;
  step: JobStep;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  idempotencyKey: string;
  inputHash: string;
  payload: Record<string, unknown>;
}

export interface NewJob {
  step: JobStep;
  leadId?: string | undefined;
  runId?: string | undefined;
  payload?: Record<string, unknown> | undefined;
  maxAttempts?: number | undefined;
  /**
   * Entrée servant à calculer la clé d'idempotence. Par défaut elle dépend de la tâche parente : fournir une entrée
   * stable (ex. identifiant du prospect) empêche qu'un même travail soit mis en file deux fois par deux tâches parentes.
   */
  idempotencyInput?: unknown;
}

/** JSON stable (clés triées) : deux entrées équivalentes donnent la même empreinte. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export function hashInput(input: unknown): string {
  return createHash("sha256").update(stableStringify(input)).digest("hex");
}

/**
 * Clé d'idempotence : (prospect, étape, entrée, version de la logique).
 * Une étape déjà terminée avec la même clé n'est jamais rejouée après une reprise.
 */
export function idempotencyKey(args: {
  leadId: string | null;
  step: JobStep;
  input: unknown;
  version: string;
}): string {
  return hashInput({ lead: args.leadId, step: args.step, input: args.input, v: args.version });
}
