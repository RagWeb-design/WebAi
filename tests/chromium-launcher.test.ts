import { describe, expect, it } from "vitest";
import { launchChromium, type ChromiumLoaders } from "@/runners/chromium";

/** Choix du Chromium : celui de Playwright par défaut, celui de @sparticuz/chromium en serverless. Aucun navigateur n'est lancé. */
function loaders() {
  const launches: unknown[] = [];
  const l: ChromiumLoaders = {
    playwright: async () => ({ chromium: { launch: async (o) => { launches.push(o); return { fake: true } as never; } } }),
    sparticuz: async () => ({ args: ["--single-process", "--disable-web-security", "--allow-running-insecure-content", "--disable-site-isolation-trials", "--no-sandbox"], executablePath: async () => "/tmp/chromium" }),
  };
  return { l, launches };
}

describe("launchChromium", () => {
  it("par défaut : Chromium de Playwright, sans chemin imposé", async () => {
    const { l, launches } = loaders();
    await launchChromium({}, l);
    expect(launches).toEqual([{ headless: true }]);
  });
  it("CHROMIUM_PROVIDER=sparticuz : exécutable du paquet serverless, sans les arguments qui désactivent les protections du navigateur", async () => {
    const { l, launches } = loaders();
    await launchChromium({ CHROMIUM_PROVIDER: "sparticuz" }, l);
    expect(launches).toEqual([{ headless: true, args: ["--single-process", "--no-sandbox", "--disable-dev-shm-usage"], executablePath: "/tmp/chromium" }]);
  });
  it("CHROMIUM_DEBUG=1 : les messages du navigateur sont activés dans les journaux ; sinon l'environnement n'est pas modifié", async () => {
    const before = process.env["DEBUG"];
    try {
      delete process.env["DEBUG"];
      await launchChromium({}, loaders().l);
      expect(process.env["DEBUG"]).toBeUndefined();
      await launchChromium({ CHROMIUM_DEBUG: "1" }, loaders().l);
      expect(process.env["DEBUG"]).toBe("pw:browser");
    } finally { if (before === undefined) delete process.env["DEBUG"]; else process.env["DEBUG"] = before; }
  });
  it("le paquet serverless n'est pas chargé quand il n'est pas demandé", async () => {
    let loaded = false;
    const { l } = loaders();
    await launchChromium({}, { ...l, sparticuz: async () => { loaded = true; return l.sparticuz(); } });
    expect(loaded).toBe(false);
  });
});
