import type { Intent, IntentKind } from "./intents";

/**
 * Classes d'actions de l'assistant. Il n'a pas de pouvoirs illimités :
 *  - read      : consulter des données autorisées ;
 *  - prepare   : préparer une opération SANS l'exécuter (brouillons, listes) ;
 *  - execute   : lancer une opération autorisée, sans risque (recherche, analyse, génération) ;
 *  - sensitive : exige une confirmation EXPLICITE de l'utilisateur (envoi, suppression, publication, dépense, paramètres sensibles).
 * Les petites opérations internes sans risque n'exigent jamais de confirmation.
 */
export type ActionClass = "read" | "prepare" | "execute" | "sensitive";

export const ACTION_CLASS: Record<IntentKind, ActionClass> = {
  help: "read", show_campaign_results: "read", show_sales: "read", show_prospects: "read", show_tasks: "read", show_agents: "read",
  prepare_whatsapp: "prepare", prepare_email_campaign: "prepare", prepare_campaign: "prepare",
  find_prospects: "execute", analyze_prospects: "execute", create_site: "execute",
  send_email_campaign: "sensitive",
};

export const CLASS_LABEL: Record<ActionClass, string> = {
  read: "Consultation", prepare: "Préparation (rien n'est exécuté)", execute: "Exécution", sensitive: "Action sensible : confirmation requise",
};

export interface PolicyContext {
  /** La source de recherche est payante (Google Places) : la recherche devient sensible (dépense). */
  paidProvider: boolean;
}

/** Classe effective d'une étape : une recherche sur source payante est une dépense, donc sensible. */
export function classOf(intent: Pick<Intent, "kind">, ctx: PolicyContext): ActionClass {
  if (intent.kind === "find_prospects" && ctx.paidProvider) return "sensitive";
  return ACTION_CLASS[intent.kind];
}

export const needsConfirmation = (c: ActionClass): boolean => c === "sensitive";

/** Un plan exige une confirmation si UNE de ses étapes est sensible. */
export function planNeedsConfirmation(intents: readonly Pick<Intent, "kind">[], ctx: PolicyContext): boolean {
  return intents.some((i) => needsConfirmation(classOf(i, ctx)));
}
