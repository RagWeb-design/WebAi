import type { AgentDefinition } from "@/core/agent";

export const definition: AgentDefinition = {
  id: "website-builder",
  number: 4,
  name: "Website Builder",
  summary: "Génère la démonstration (configuration + modèle) et le paquet de production.",
  zones: ["prospecting", "preparation"],
  autonomy: "A2",
  consumes: ["build_demo"],
  produces: ["publish_demo"],
  status: "planned",
};
