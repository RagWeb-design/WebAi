import type { Job, JobStep, NewJob } from "./jobs";

/** Zones d'autorisation : voir docs/ARCHITECTURE.md. */
export type Zone = "prospecting" | "preparation" | "production";

/** A1 : propose, l'humain valide. A2 : agit, l'humain contrôle après coup. A3 : autonome dans des plafonds. */
export type Autonomy = "A1" | "A2" | "A3";

export type AgentId =
  | "prospector"
  | "website-auditor"
  | "business-research"
  | "website-builder"
  | "demo-publisher"
  | "outreach"
  | "sales-manager"
  | "client-onboarding";

export type ImplementationStatus = "planned" | "in_progress" | "ready";

export interface AgentDefinition {
  id: AgentId;
  number: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  name: string;
  summary: string;
  /** Zones dans lesquelles l'agent peut s'exécuter. Seul l'agent 8 touche la zone production. */
  zones: readonly Zone[];
  autonomy: Autonomy;
  /** Étapes de tâche que l'agent sait traiter. */
  consumes: readonly JobStep[];
  /** Étapes qu'il met en file à la fin de son travail. */
  produces: readonly JobStep[];
  status: ImplementationStatus;
}

export interface AgentContext {
  now(): Date;
  log(event: string, data?: Record<string, unknown>): void;
}

export type AgentOutcome =
  | { kind: "done"; next: NewJob[] }
  | { kind: "needs_human"; reason: string };

/**
 * Un agent traite une tâche à la fois et renvoie ses suites. Les erreurs sont levées
 * avec les classes de `errors.ts` ; les effets de bord passent par des dépôts injectés.
 */
export interface AgentHandler {
  run(job: Job, ctx: AgentContext): Promise<AgentOutcome>;
}
