import type { AgentDefinition } from "@/core/agent";

export const definition: AgentDefinition = {
  id: "sales-manager",
  number: 7,
  name: "Sales Manager",
  summary: "Transforme les prospects intéressés en opportunités : qualification, devis versionnés, suivi des acomptes confirmés par un humain, dossier de transfert (aucun paiement, aucune infrastructure).",
  zones: ["prospecting"],
  autonomy: "A1",
  consumes: ["follow_up"],
  produces: [],
  status: "in_progress",
};
