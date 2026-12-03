import type { AgentId } from "@/core/agent";
import { AGENTS } from "@/agents";
import type { JobStep } from "@/core/jobs";

/**
 * Graphe du flux. Deux sortes d'arêtes, jamais mélangées :
 *  - AUTOMATIQUES : dérivées des contrats (`produces` → `consumes`). Aucune n'est écrite à la main ici.
 *  - HUMAINES : passages de relais qui n'existent PAS en automatique ; un humain (ou une validation) les déclenche. Chacune cite sa justification.
 * Ne jamais ajouter une arête automatique sans la retrouver dans un contrat d'agent.
 */
export interface Edge { from: AgentId; to: AgentId; kind: "automatic" | "human"; step: JobStep | null; label: string }

export function automaticEdges(): Edge[] {
  const out: Edge[] = [];
  for (const a of AGENTS) for (const step of a.produces) {
    const consumer = AGENTS.find((b) => b.id !== a.id && b.consumes.includes(step));
    if (consumer) out.push({ from: a.id, to: consumer.id, kind: "automatic", step, label: `Tâche « ${step} » mise en file automatiquement` });
  }
  return out;
}

/** Relais humains documentés (voir docs/OUTREACH.md, SALES-MANAGER.md, CLIENT-ONBOARDING.md). */
export const HUMAN_HANDOFFS: readonly Edge[] = [
  { from: "demo-publisher", to: "outreach", kind: "human", step: null, label: "Démonstration publiée et partage autorisé par un humain avant tout message" },
  { from: "outreach", to: "sales-manager", kind: "human", step: null, label: "Réponse « intéressé » enregistrée par un humain : l'opportunité est ouverte dans Ventes" },
  { from: "sales-manager", to: "client-onboarding", kind: "human", step: null, label: "Dossier de transfert validé par un humain (acompte confirmé) : le projet est ouvert" },
];

export function workflowEdges(): Edge[] { return [...automaticEdges(), ...HUMAN_HANDOFFS]; }

/** Ordre des étapes du flux (ordre des agents), utilisé par la vue du flux. */
export const WORKFLOW_ORDER: readonly AgentId[] = AGENTS.map((a) => a.id);

/** Agent propriétaire d'une étape, d'après les contrats (`consumes`). */
export function agentForStep(step: JobStep): AgentId | null {
  return AGENTS.find((a) => a.consumes.includes(step))?.id ?? null;
}
export function stepsOf(agentId: AgentId): readonly JobStep[] {
  return AGENTS.find((a) => a.id === agentId)?.consumes ?? [];
}
/** Agents dont dépend un agent (arêtes automatiques ET humaines entrantes). */
export function upstreamOf(agentId: AgentId): Edge[] { return workflowEdges().filter((e) => e.to === agentId); }
export function downstreamOf(agentId: AgentId): Edge[] { return workflowEdges().filter((e) => e.from === agentId); }
