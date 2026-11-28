import type { AgentDefinition } from "@/core/agent";

export const definition: AgentDefinition = {
  id: "business-research",
  number: 3,
  name: "Business Research",
  summary: "Constitue le dossier de faits publics vérifiés, avec leurs sources et leur niveau de fiabilité.",
  zones: ["prospecting"],
  autonomy: "A2",
  consumes: ["research"],
  produces: ["build_demo"],
  status: "in_progress",
};
