import type { AgentDefinition } from "@/core/agent";

export const definition: AgentDefinition = {
  id: "demo-publisher",
  number: 5,
  name: "Demo Publisher",
  summary: "Prépare l'export ZIP des démonstrations validées et autorisées, gère leur expiration et leur désactivation ; hébergement distant désactivé.",
  zones: ["prospecting"],
  autonomy: "A2",
  consumes: ["publish_demo", "purge_demo"],
  produces: [],
  status: "in_progress",
};
