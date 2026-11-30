import { randomUUID } from "node:crypto";
import type { Dossier } from "@/agents/business-research/dossier";
import { researchBusiness } from "@/agents/business-research/engine";
import { startFixtureServer, type FixtureServer } from "@/agents/website-auditor/fixtures/sites";
import { fetcherFor, subjectOf } from "./research";

export { startFixtureServer };
export type { FixtureServer };

/** Les cinq entreprises fictives de la phase 6 : (hôte du site fictif, nom de la fiche, secteur de la fiche). */
export const SCENARIOS = {
  restaurant: { host: "vitrine", name: "Chez Soleil", sector: "restaurant" },
  hotel: { host: "hotel", name: "Hôtel Palmeraie", sector: "hotel" },
  cabinet: { host: "cabinet", name: "Cabinet Équilibre", sector: "professional_services" },
  boutique: { host: "boutique", name: "Boutique Wax Élégance", sector: "retail" },
  services: { host: "contradictoire", name: "Garage Horizon", sector: "auto" },
} as const;
export type ScenarioName = keyof typeof SCENARIOS;

/** Dossier RÉEL produit par la recherche sur un site fictif local (aucun appel externe). */
export async function realDossier(fx: FixtureServer, name: ScenarioName | "pauvre" | "injection", over: Record<string, unknown> = {}): Promise<{ dossier: Dossier; businessName: string }> {
  const sc = name in SCENARIOS ? SCENARIOS[name as ScenarioName] : name === "pauvre" ? { host: "pauvre", name: "Atelier Anonyme", sector: "unknown" } : { host: "injection", name: "Boutique Étoile", sector: "retail" };
  const { dossier } = await researchBusiness(
    subjectOf({ businessId: randomUUID(), name: sc.name, sector: sc.sector, prospectSource: "openstreetmap", websiteUrl: `https://${sc.host}.fixture.test/`, ...over }),
    { fetcher: fetcherFor(fx), options: { providers: ["internal", "website"] }, now: () => new Date("2026-12-01T10:00:00Z") },
  );
  return { dossier, businessName: sc.name };
}
