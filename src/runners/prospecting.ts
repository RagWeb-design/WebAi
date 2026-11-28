import { assertNoInfraSecrets, loadProspectingEnv, type ProspectingEnv } from "@/core/env";
import { stepsForZones, type JobStep } from "@/core/jobs";

/** Zones couvertes par ce runner : prospection (P1) et préparation locale (P2). Jamais la production. */
export const PROSPECTING_RUNNER_ZONES = ["prospecting", "preparation"] as const;

/**
 * Runner des zones P1 et P2.
 *
 * Il ne possède et ne doit jamais posséder de clé capable de créer des projets Vercel ou
 * Supabase individuels, d'acheter un domaine ou de payer un service. Il démarre uniquement
 * si l'environnement est propre, et ne réclame que les étapes de ses zones (jamais `provision`).
 */
export function startProspectingRunner(env: Record<string, string | undefined> = process.env): {
  env: ProspectingEnv;
  allowedSteps: JobStep[];
} {
  assertNoInfraSecrets(env); // échoue avant toute lecture de configuration
  return { env: loadProspectingEnv(env), allowedSteps: stepsForZones(PROSPECTING_RUNNER_ZONES) };
}
