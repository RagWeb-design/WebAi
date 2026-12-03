import type { AgentDefinition } from "@/core/agent";

export const definition: AgentDefinition = {
  id: "client-onboarding",
  number: 8,
  name: "Client Onboarding & Deployment",
  summary:
    "Gère le cycle de vie du projet client après l'acceptation commerciale : dossier client, collecte, cahier des charges versionné, plan de réalisation, contrats d'infrastructure (comptes du client), validations, tests, livraison. Prépare ; chaque acte engageant est humain ; aucun compte, domaine ni déploiement réel.",
  zones: ["preparation", "production"],
  autonomy: "A1",
  consumes: ["prepare_package", "provision"],
  produces: [],
  status: "in_progress",
};
