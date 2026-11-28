import type { AgentDefinition } from "@/core/agent";

export const definition: AgentDefinition = {
  id: "outreach",
  number: 6,
  name: "Outreach",
  summary: "Rédige des brouillons transparents ; l'envoi reste toujours humain.",
  zones: ["prospecting"],
  autonomy: "A1",
  consumes: ["draft_outreach"],
  produces: [],
  status: "planned",
};
