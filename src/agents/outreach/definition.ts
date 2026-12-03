import type { AgentDefinition } from "@/core/agent";

export const definition: AgentDefinition = {
  id: "outreach",
  number: 6,
  name: "Outreach",
  summary: "Prépare des messages commerciaux personnalisés et les relances ; un humain valide chaque message et l'envoie lui-même (aucun envoi, aucun compte connecté).",
  zones: ["prospecting"],
  autonomy: "A1",
  consumes: ["draft_outreach"],
  produces: [],
  status: "in_progress",
};
