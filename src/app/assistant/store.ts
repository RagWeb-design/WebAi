import type { AssistantReply } from "@/workspace/types";

/**
 * Historique des conversations. STOCKAGE LOCAL au navigateur (localStorage) : aucune donnée de conversation n'est écrite en base.
 * Conséquence assumée : l'historique est propre à cet appareil et ce navigateur. L'enregistrement en base (conversations partagées entre
 * appareils) demande de nouvelles tables : schéma proposé dans docs/WORKSPACE.md, en attente d'autorisation.
 * Les opérations RÉELLES exécutées par l'assistant, elles, sont tracées en base (tâches et événements) et retrouvables depuis leur identifiant.
 */

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  at: string;
  /** Présent sur les réponses de l'assistant. */
  reply?: AssistantReply;
  /** Requête d'origine d'une réponse qui attend une confirmation (pour la rejouer confirmée, avec le même identifiant). */
  pendingRequest?: { requestId: string; text: string };
}
export interface Conversation { id: string; title: string; createdAt: string; updatedAt: string; messages: ChatMessage[] }

const KEY = "webai.conversations.v1";
const MAX_CONVERSATIONS = 30;
const MAX_MESSAGES = 80;

export const newId = (): string => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`);

export function loadConversations(): Conversation[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as Conversation[];
    return Array.isArray(list) ? list.filter((c) => c && typeof c.id === "string" && Array.isArray(c.messages)) : [];
  } catch {
    return [];
  }
}

export function saveConversations(list: Conversation[]): void {
  try {
    const trimmed = [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, MAX_CONVERSATIONS).map((c) => ({ ...c, messages: c.messages.slice(-MAX_MESSAGES) }));
    window.localStorage.setItem(KEY, JSON.stringify(trimmed));
  } catch {
    /* stockage plein ou indisponible (navigation privée) : la conversation reste disponible tant que la page est ouverte */
  }
}

export const titleOf = (text: string): string => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > 48 ? `${t.slice(0, 47)}…` : t || "Nouvelle conversation";
};
