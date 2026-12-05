import { describe, expect, it } from "vitest";
import { launchChromium, type ChromiumLoaders } from "@/runners/chromium";

/** Choix du Chromium : celui de Playwright par défaut, celui de @sparticuz/chromium en serverless. Aucun navigateur n'est lancé. */
function loaders() {
  const launches: unknown[] = [];
  const l: ChromiumLoaders = {
    playwright: async () => ({ chromium: { launch: async (o) => { launches.push(o); return { fake: true } as never; } } }),
    sparticuz: async () => ({ args: ["--single-process"], executablePath: async () => "/tmp/chromium" }),
  };
  return { l, launches };
}

describe("launchChromium", () => {
  it("par défaut : Chromium de Playwright, sans chemin imposé", async () => {
    const { l, launches } = loaders();
    await launchChromium({}, l);
    expect(launches).toEqual([{ headless: true }]);
  });
  it("CHROMIUM_PROVIDER=sparticuz : arguments et exécutable du paquet serverless", async () => {
    const { l, launches } = loaders();
    await launchChromium({ CHROMIUM_PROVIDER: "sparticuz" }, l);
    expect(launches).toEqual([{ headless: true, args: ["--single-process"], executablePath: "/tmp/chromium" }]);
  });
  it("le paquet serverless n'est pas chargé quand il n'est pas demandé", async () => {
    let loaded = false;
    const { l } = loaders();
    await launchChromium({}, { ...l, sparticuz: async () => { loaded = true; return l.sparticuz(); } });
    expect(loaded).toBe(false);
  });
});
