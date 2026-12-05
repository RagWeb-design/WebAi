import { describe, expect, it } from "vitest";
import { DEFAULT_DAILY_LIMIT, isValidEmail, planEmailCampaign, type Recipient } from "@/workspace/email-plan";

const r = (i: number, over: Partial<Recipient> = {}): Recipient => ({ businessId: `b${i}`, name: `Entreprise ${i}`, email: `contact${i}@societe${i}.example`, countryCode: "FR", ...over });

describe("format des adresses e-mail", () => {
  it("accepte les adresses courantes", () => {
    for (const e of ["a@b.co", "prenom.nom@exemple.com", "x+tag@sous.domaine.fr", " espace@exemple.fr "]) expect(isValidEmail(e), e).toBe(true);
  });
  it("refuse les formats invalides", () => {
    for (const e of ["", null, undefined, "sans-arobase", "a@", "@b.com", "a@b", "a@b.c", "a..b@c.com", ".a@c.com", "a.@c.com", "a b@c.com", "a@-b.com", `${"x".repeat(65)}@c.com`, "a@b..com"]) expect(isValidEmail(e as string), String(e)).toBe(false);
  });
});

describe("campagne e-mail : qui peut être contacté", () => {
  it("exclut chaque cas avec sa raison, sans rien envoyer", () => {
    const plan = planEmailCampaign([
      r(1),
      r(2, { email: null }),
      r(3, { email: "pas une adresse" }),
      r(4, { email: "CONTACT1@societe1.example" }), // doublon (casse ignorée)
      r(5, { optedOut: true }),
      r(6, { suppressed: true }),
      r(7, { countryCode: "GN" }), // Afrique : WhatsApp manuel, jamais d'e-mail
      r(8, { countryCode: null }),
      r(9, { countryCode: "ZZ" }),
    ]);
    expect(plan.eligible.map((e) => e.businessId)).toEqual(["b1"]);
    const why = Object.fromEntries(plan.excluded.map((x) => [x.businessId, x.reason]));
    expect(why).toEqual({ b2: "no_email", b3: "invalid_format", b4: "duplicate", b5: "opted_out", b6: "opted_out", b7: "whatsapp_zone", b8: "unqualified_zone", b9: "unqualified_zone" });
  });

  it("normalise les adresses (minuscules, espaces)", () => {
    expect(planEmailCampaign([r(1, { email: "  Contact@Exemple.FR " })]).eligible[0]!.email).toBe("contact@exemple.fr");
  });
});

describe("campagne e-mail : protection de la réputation du domaine expéditeur", () => {
  it("plafonne le volume quotidien et répartit sur plusieurs jours", () => {
    const plan = planEmailCampaign(Array.from({ length: 95 }, (_, i) => r(i)), { dailyLimit: 40 });
    expect(plan.days).toBe(3);
    for (const d of [1, 2, 3]) expect(plan.eligible.filter((e) => e.day === d).length).toBeLessThanOrEqual(40);
    expect(plan.eligible).toHaveLength(95);
    expect(DEFAULT_DAILY_LIMIT).toBe(40);
  });

  it("limite les messages par domaine destinataire et par jour", () => {
    const same = Array.from({ length: 5 }, (_, i) => r(i, { email: `p${i}@meme-domaine.example` }));
    const plan = planEmailCampaign(same, { dailyLimit: 100, maxPerDomainPerDay: 2 });
    expect(plan.eligible.map((e) => e.day)).toEqual([1, 1, 2, 2, 3]);
  });

  it("borne le plafond configurable (jamais zéro, jamais énorme)", () => {
    expect(planEmailCampaign([r(1), r(2)], { dailyLimit: 0 }).dailyLimit).toBe(1);
    expect(planEmailCampaign([r(1)], { dailyLimit: 1_000_000 }).dailyLimit).toBe(500);
  });
});
