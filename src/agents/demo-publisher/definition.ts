import type { AgentDefinition } from "@/core/agent";

export const definition: AgentDefinition = {
  id: "demo-publisher",
  number: 5,
  name: "Demo Publisher",
  summary: "Publie les démonstrations mutualisées, les fait expirer et les purge.",
  zones: ["prospecting"],
  autonomy: "A3",
  consumes: ["publish_demo", "purge_demo"],
  produces: ["draft_outreach"],
  status: "planned",
};
