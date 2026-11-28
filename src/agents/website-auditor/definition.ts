import type { AgentDefinition } from "@/core/agent";

export const definition: AgentDefinition = {
  id: "website-auditor",
  number: 2,
  name: "Website Auditor",
  summary: "Audite le site ou la présence en ligne et note l'obsolescence.",
  zones: ["prospecting"],
  autonomy: "A3",
  consumes: ["audit"],
  produces: ["research"],
  status: "in_progress",
};
