/**
 * Classes d'erreurs partagées par tous les agents.
 * L'orchestrateur décide du traitement à partir de la classe, jamais du message.
 */

export type ErrorClass = "transient" | "permanent" | "needs_human";

export abstract class AgentError extends Error {
  abstract readonly errorClass: ErrorClass;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** Réseau, quota temporaire, 429, 5xx : nouvel essai avec délai. */
export class TransientError extends AgentError {
  readonly errorClass = "transient" as const;
  constructor(
    message: string,
    public readonly retryAfterMs?: number,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** Entrée invalide, ressource inexistante : inutile de réessayer. */
export class PermanentError extends AgentError {
  readonly errorClass = "permanent" as const;
}

/** Ambiguïté ou risque qu'un humain doit trancher (secteur incertain, faits contradictoires). */
export class NeedsHumanError extends AgentError {
  readonly errorClass = "needs_human" as const;
}

export class NotImplementedError extends PermanentError {}
