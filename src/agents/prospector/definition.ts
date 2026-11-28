import type { AgentDefinition } from "@/core/agent";

export const definition: AgentDefinition = {
  id: "prospector",
  number: 1,
  name: "Prospector",
  summary: "Découvre des entreprises par secteur et ville, dédoublonne et crée les fiches.",
  zones: ["prospecting"],
  autonomy: "A3",
  consumes: ["discover"],
  produces: ["audit"],
  status: "in_progress",
};
