import type { AgentDefinition, AgentId, Zone } from "@/core/agent";
import { definition as prospector } from "./prospector/definition";
import { definition as websiteAuditor } from "./website-auditor/definition";
import { definition as businessResearch } from "./business-research/definition";
import { definition as websiteBuilder } from "./website-builder/definition";
import { definition as demoPublisher } from "./demo-publisher/definition";
import { definition as outreach } from "./outreach/definition";
import { definition as salesManager } from "./sales-manager/definition";
import { definition as clientOnboarding } from "./client-onboarding/definition";

/** Les huit agents, dans l'ordre du pipeline. */
export const AGENTS: readonly AgentDefinition[] = [
  prospector,
  websiteAuditor,
  businessResearch,
  websiteBuilder,
  demoPublisher,
  outreach,
  salesManager,
  clientOnboarding,
];

export function getAgent(id: AgentId): AgentDefinition {
  const agent = AGENTS.find((a) => a.id === id);
  if (!agent) throw new Error(`Agent inconnu : ${id}`);
  return agent;
}

export function agentsForZone(zone: Zone): AgentDefinition[] {
  return AGENTS.filter((a) => a.zones.includes(zone));
}
