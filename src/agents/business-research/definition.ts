import type { AgentDefinition } from "@/core/agent";

export const definition: AgentDefinition = {
  id: "business-research",
  number: 3,
  name: "Business Research",
  summary: "Constitue les faits publics vérifiés, avec leur source.",
  zones: ["prospecting"],
  autonomy: "A2",
  consumes: ["research"],
  produces: ["build_demo"],
  status: "planned",
};
