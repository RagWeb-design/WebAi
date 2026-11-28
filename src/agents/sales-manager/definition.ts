import type { AgentDefinition } from "@/core/agent";

export const definition: AgentDefinition = {
  id: "sales-manager",
  number: 7,
  name: "Sales Manager",
  summary: "Suit prospects, paiements et échéances, propose les relances et les statistiques.",
  zones: ["prospecting"],
  autonomy: "A2",
  consumes: ["follow_up"],
  produces: [],
  status: "planned",
};
