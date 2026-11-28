import type { AgentDefinition } from "@/core/agent";

export const definition: AgentDefinition = {
  id: "client-onboarding",
  number: 8,
  name: "Client Onboarding & Deployment",
  summary: "Prépare le paquet de production, puis (après acompte) déploie chez le client.",
  zones: ["preparation", "production"],
  autonomy: "A1",
  consumes: ["prepare_package", "provision"],
  produces: [],
  status: "planned",
};
