import { describe, expect, it } from "vitest";
import { ForbiddenEnvironmentError, assertNoInfraSecrets, loadProspectingEnv } from "@/core/env";
import { startProspectingRunner } from "@/runners/prospecting";

describe("séparation prospection / production (environnement)", () => {
  it("accepte un environnement de prospection propre", () => {
    const { env, allowedSteps } = startProspectingRunner({ PROSPECTOR_MAX_RESULTS_PER_RUN: "25" });
    expect(env.PROSPECTOR_MAX_RESULTS_PER_RUN).toBe(25);
    expect(allowedSteps).not.toContain("provision");
  });

  it("utilise les valeurs par défaut quand les variables sont vides", () => {
    const env = loadProspectingEnv({ DATABASE_URL: "", GOOGLE_PLACES_API_KEY: "" });
    expect(env.PROSPECTOR_MAX_RESULTS_PER_RUN).toBe(40);
    expect(env.GOOGLE_PLACES_API_KEY).toBeUndefined();
  });

  it.each(["VERCEL_TOKEN", "VERCEL_API_TOKEN", "SUPABASE_ACCESS_TOKEN", "REGISTRAR_API_KEY", "CLIENT_ACME_TOKEN", "STRIPE_SECRET_KEY", "DATABASE_URL_ADMIN", "DATABASE_URL_PRODUCTION", "SUPABASE_SERVICE_ROLE_KEY"])(
    "refuse de démarrer si %s est présente",
    (name) => {
      expect(() => startProspectingRunner({ [name]: "secret-value" })).toThrow(ForbiddenEnvironmentError);
    },
  );

  it("ignore une variable interdite vide (non définie en pratique)", () => {
    expect(() => assertNoInfraSecrets({ VERCEL_TOKEN: "" })).not.toThrow();
  });

  it("liste toutes les variables fautives dans le message", () => {
    try {
      assertNoInfraSecrets({ VERCEL_TOKEN: "x", SUPABASE_ACCESS_TOKEN: "y" });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).toContain("SUPABASE_ACCESS_TOKEN");
      expect((e as Error).message).toContain("VERCEL_TOKEN");
    }
  });
});
