import type { AgentDefinition } from "@/core/agent";
import { AGENTS } from "@/agents";
import type { AgentStats, HealthState, OperationalState } from "./types";

/**
 * Deux états INDÉPENDANTS, calculés sur des données réelles :
 *  - opérationnel : que fait l'agent maintenant (charge de travail) ;
 *  - santé : fiabilité observée sur une fenêtre récente (issues des tentatives).
 * Un agent peut être « en cours de travail » ET « en erreur », ou « disponible » ET « sain ». On ne déduit jamais l'un de l'autre.
 */
export function operationalState(def: Pick<AgentDefinition, "status">, s: Pick<AgentStats, "running" | "queued" | "held" | "needsHuman">): OperationalState {
  if (def.status === "planned") return "not_wired";
  if (s.running > 0) return "working";
  if (s.queued > 0 || s.needsHuman > 0) return "waiting";
  return "available";
}

export interface HealthThresholds { degradedRate: number; failingRate: number; minSample: number }
export const DEFAULT_THRESHOLDS: HealthThresholds = { degradedRate: 0.2, failingRate: 0.5, minSample: 3 };

/** Santé : taux d'échecs (échec définitif, nouvelle tentative, bail expiré) sur la fenêtre ; « inconnu » sans assez de tentatives. Une tâche bloquée dégrade toujours. */
export function healthState(s: Pick<AgentStats, "window" | "stuck">, t: HealthThresholds = DEFAULT_THRESHOLDS): HealthState {
  const w = s.window;
  const bad = w.failed + w.retry + w.expired;
  const n = w.done + bad + w.needsHuman;
  if (s.stuck > 0 && n < t.minSample) return "degraded";
  if (n < t.minSample) return "unknown";
  const rate = bad / n;
  if (rate >= t.failingRate) return "failing";
  if (rate >= t.degradedRate || s.stuck > 0) return "degraded";
  return "healthy";
}

/** Taux de réussite sur toutes les tentatives terminées d'une tâche (réussie / terminées) ; null sans donnée. */
export function successRate(s: Pick<AgentStats, "total">): number | null {
  const finished = s.total.done + s.total.failed;
  return finished === 0 ? null : s.total.done / finished;
}

export interface AgentView { def: AgentDefinition; stats: AgentStats; operational: OperationalState; health: HealthState; successRate: number | null }
export function viewOf(def: AgentDefinition, stats: AgentStats): AgentView {
  return { def, stats, operational: operationalState(def, stats), health: healthState(stats), successRate: successRate(stats) };
}
export function emptyStats(agentId: AgentStats["agentId"]): AgentStats {
  return { agentId, running: 0, queued: 0, held: 0, needsHuman: 0, stuck: 0, window: { done: 0, retry: 0, failed: 0, expired: 0, needsHuman: 0 }, total: { done: 0, failed: 0, attempts: 0 }, avgDurationMs: null, lastActivityAt: null, lastError: null };
}
export const AGENT_LIST: readonly AgentDefinition[] = AGENTS;
