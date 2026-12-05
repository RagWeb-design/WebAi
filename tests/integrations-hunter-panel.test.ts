import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HunterPanel } from "../src/app/outreach/[id]/hunter-panel";
import { EventsQuotaLedger } from "@/integrations/quota";
import { prospecting } from "./helpers/builder-db";
import { insertBusiness, newTestDb, type TestDb } from "./helpers/db";

let db: TestDb;
beforeEach(async () => { db = await newTestDb(); });
afterEach(async () => { vi.unstubAllEnvs(); await db.close(); });

const render = async (businessId: string) => renderToStaticMarkup(await HunterPanel({ db: prospecting(db), businessId }));
const mk = () => insertBusiness(db, { name: "Acme", normalized_name: "acme", website_domain: "acme.example.test", source: "manual" });

describe("bloc « Trouver l'e-mail » de la fiche prospect", () => {
  it("désactivé par défaut : explication, bouton inactif, aucune recherche possible", async () => {
    const html = await render(await mk());
    expect(html).toMatch(/Hunter est désactivé/);
    expect(html).toMatch(/Trouver l(&#x27;|')e-mail/);
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toMatch(/Rien n(&#x27;|')est automatique/);
  });

  it("activé : domaine, crédits du mois et coût maximal affichés ; bouton actif, il faut cliquer", async () => {
    vi.stubEnv("HUNTER_ENABLED", "true"); vi.stubEnv("HUNTER_API_KEY", "k".repeat(20));
    const html = await render(await mk());
    expect(html).toContain("acme.example.test");
    expect(html).toMatch(/0 \/ 40/);
    expect(html).toMatch(/jusqu(&#x27;|')à 3 crédits/);
    expect(html).not.toMatch(/<button[^>]*disabled/);
    expect(html).toMatch(/name="businessId"/);
  });

  it("plafond du mois atteint : avertissement et bouton bloqué (rien n'est facturé)", async () => {
    vi.stubEnv("HUNTER_ENABLED", "true"); vi.stubEnv("HUNTER_API_KEY", "k".repeat(20)); vi.stubEnv("HUNTER_MONTHLY_CREDITS_CAP", "5");
    await new EventsQuotaLedger(prospecting(db)).record("hunter.credits", 4);
    const html = await render(await mk());
    expect(html).toMatch(/Plafond de crédits du mois atteint/);
    expect(html).toMatch(/<button[^>]*disabled/);
  });

  it("jamais de clé dans la page", async () => {
    vi.stubEnv("HUNTER_ENABLED", "true"); vi.stubEnv("HUNTER_API_KEY", "SECRETSECRETSECRET123");
    expect(await render(await mk())).not.toContain("SECRETSECRETSECRET123");
  });
});
