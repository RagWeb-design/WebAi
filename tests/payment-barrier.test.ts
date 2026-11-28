import { describe, expect, it } from "vitest";
import { PaymentBarrierError, assertMayProvision, depositRequiredGnf, isDepositConfirmed } from "@/runners/production";

describe("barrières de paiement (acompte 50 %, solde avant livraison)", () => {
  it("exige 50 % du prix, arrondi à l'unité supérieure", () => {
    expect(depositRequiredGnf(1_000_000)).toBe(500_000);
    expect(depositRequiredGnf(1_000_001)).toBe(500_001);
  });

  it("refuse tout provisionnement sous l'acompte", () => {
    expect(() => assertMayProvision("client_accounts_ready", { priceGnf: 1_000_000, confirmedGnf: 499_999 })).toThrow(
      PaymentBarrierError,
    );
    expect(() => assertMayProvision("vercel_ready", { priceGnf: 1_000_000, confirmedGnf: 0 })).toThrow(PaymentBarrierError);
  });

  it("autorise le provisionnement dès l'acompte atteint", () => {
    expect(() => assertMayProvision("client_accounts_ready", { priceGnf: 1_000_000, confirmedGnf: 500_000 })).not.toThrow();
    expect(isDepositConfirmed({ priceGnf: 1_000_000, confirmedGnf: 500_000 })).toBe(true);
  });

  it("refuse la mise en ligne tant que le solde n'est pas confirmé", () => {
    expect(() => assertMayProvision("balance_confirmed", { priceGnf: 1_000_000, confirmedGnf: 500_000 })).toThrow(/Solde/);
    expect(() => assertMayProvision("live", { priceGnf: 1_000_000, confirmedGnf: 999_999 })).toThrow(PaymentBarrierError);
    expect(() => assertMayProvision("live", { priceGnf: 1_000_000, confirmedGnf: 1_000_000 })).not.toThrow();
  });

  it("n'impose rien avant l'infrastructure (préparation locale)", () => {
    expect(() => assertMayProvision("package_ready", { priceGnf: 1_000_000, confirmedGnf: 0 })).not.toThrow();
  });

  it("refuse un prix invalide", () => {
    expect(() => depositRequiredGnf(0)).toThrow(PaymentBarrierError);
    expect(() => depositRequiredGnf(Number.NaN)).toThrow(PaymentBarrierError);
  });
});
