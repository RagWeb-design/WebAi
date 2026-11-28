import { describe, expect, it } from "vitest";
import { HUMAN_ONLY, PIPELINE, REQUIRES_DEPOSIT, canTransition } from "@/core/status";

describe("transitions de statut", () => {
  it("autorise l'avancée d'une étape à la fois pour un agent", () => {
    expect(canTransition("detected", "analyzed", "agent").ok).toBe(true);
    expect(canTransition("analyzed", "demo_created", "agent").ok).toBe(true);
  });

  it("interdit de sauter une étape", () => {
    expect(canTransition("detected", "demo_created", "agent").ok).toBe(false);
    expect(canTransition("accepted", "client_accounts_ready", "human").ok).toBe(false);
  });

  it("réserve aux humains acceptation, acompte, solde, recette et livraison", () => {
    for (const s of HUMAN_ONLY) {
      const i = PIPELINE.indexOf(s as (typeof PIPELINE)[number]);
      const from = PIPELINE[i - 1]!;
      expect(canTransition(from, s, "agent").ok, `${from} → ${s} par un agent`).toBe(false);
      expect(canTransition(from, s, "human").ok, `${from} → ${s} par un humain`).toBe(true);
    }
  });

  it("n'autorise jamais un agent à confirmer un acompte", () => {
    const r = canTransition("package_ready", "deposit_confirmed", "agent");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/humain/);
  });

  it("ne permet l'entrée dans l'infrastructure qu'après l'acompte", () => {
    expect(REQUIRES_DEPOSIT.has("client_accounts_ready")).toBe(true);
    expect(REQUIRES_DEPOSIT.has("accepted")).toBe(false);
    expect(REQUIRES_DEPOSIT.has("package_ready")).toBe(false);
    expect(REQUIRES_DEPOSIT.has("deposit_confirmed")).toBe(false);
    // la seule porte d'entrée vers l'infrastructure part de l'acompte confirmé
    expect(canTransition("package_ready", "client_accounts_ready", "human").ok).toBe(false);
    expect(canTransition("deposit_confirmed", "client_accounts_ready", "agent").ok).toBe(true);
  });

  it("autorise le refus depuis n'importe quelle étape de la chaîne, puis plus de retour", () => {
    for (const s of PIPELINE.filter((p) => p !== "delivered")) {
      expect(canTransition(s, "refused", "human").ok, s).toBe(true);
    }
    expect(canTransition("refused", "detected", "human").ok).toBe(false);
    expect(canTransition("excluded", "analyzed", "agent").ok).toBe(false);
  });

  it("n'expire une démonstration qu'avant l'acceptation", () => {
    expect(canTransition("demo_created", "demo_expired", "agent").ok).toBe(true);
    expect(canTransition("accepted", "demo_expired", "agent").ok).toBe(false);
  });

  it("reprend une erreur uniquement au statut précédent", () => {
    expect(canTransition("errored", "analyzed", "agent", { previous: "analyzed" }).ok).toBe(true);
    expect(canTransition("errored", "demo_created", "agent", { previous: "analyzed" }).ok).toBe(false);
    expect(canTransition("errored", "analyzed", "agent").ok).toBe(false);
  });

  it("fait passer un client livré en maintenance, et rien d'autre", () => {
    expect(canTransition("delivered", "maintenance", "agent").ok).toBe(true);
    expect(canTransition("delivered", "refused", "human").ok).toBe(false);
    expect(canTransition("delivered", "live", "human").ok).toBe(false);
    expect(canTransition("detected", "maintenance", "agent").ok).toBe(false);
    expect(canTransition("maintenance", "delivered", "human").ok).toBe(false);
  });

  it("ne permet pas de contourner une barrière en passant par une erreur", () => {
    expect(canTransition("errored", "deposit_confirmed", "human", { previous: "package_ready" }).ok).toBe(false);
  });
});
