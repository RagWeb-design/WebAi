import type { IntentKind } from "./intents";
import type { ActionClass } from "./policy";

/** Résultats affichables dans la conversation. Tout est sérialisable (renvoyé du serveur au navigateur). */
export type ResultCard =
  | { type: "metrics"; title: string; items: { label: string; value: string; note?: string }[] }
  | { type: "list"; title: string; rows: { title: string; subtitle?: string; href?: string; badge?: string; tone?: "ok" | "warn" | "danger" | "neutral" }[]; more?: string }
  | { type: "links"; links: { label: string; href: string }[] }
  | { type: "notice"; tone: "ok" | "warn" | "danger" | "info"; text: string };

/**
 * done            : l'opération a réellement été exécutée (ou la consultation réalisée) ;
 * partial         : exécutée en partie (voir le détail) ;
 * needs_input     : il manque une information : rien n'a été exécuté ;
 * blocked         : impossible dans l'état actuel de WebAI (raison donnée) : rien n'a été exécuté ;
 * failed          : tentée et échouée (erreur expliquée) ;
 * skipped         : non lancée parce qu'une étape précédente a échoué ou n'a pas abouti.
 */
export type StepStatus = "done" | "partial" | "needs_input" | "blocked" | "failed" | "skipped";

export interface StepResult {
  kind: IntentKind;
  actionClass: ActionClass;
  status: StepStatus;
  title: string;
  summary: string;
  cards: ResultCard[];
  /** Identifiants des tâches (`agency.jobs`) créées par cette étape : permettent de suivre et de retrouver l'exécution. */
  jobIds: string[];
  /** Entreprises concernées (sert d'entrée à l'étape suivante). */
  businessIds: string[];
}

export interface AssistantReply {
  /** Identifiant de la demande : le même identifiant ne s'exécute JAMAIS deux fois. */
  requestId: string;
  understood: boolean;
  text: string;
  steps: StepResult[];
  /** Présent quand une confirmation explicite est requise avant d'exécuter : aucune étape n'a été lancée. */
  confirmation?: { reasons: string[]; stepTitles: string[] };
  replayed?: boolean;
  at: string;
}
