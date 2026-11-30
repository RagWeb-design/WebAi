import type { AgentDefinition } from "@/core/agent";

export const definition: AgentDefinition = {
  id: "website-builder",
  number: 4,
  name: "Website Builder",
  summary: "Génère une démonstration locale (vrai site statique), la vérifie et conserve l'historique de ses versions.",
  zones: ["prospecting", "preparation"],
  autonomy: "A2",
  consumes: ["build_demo"],
  produces: ["publish_demo"],
  status: "in_progress",
};
