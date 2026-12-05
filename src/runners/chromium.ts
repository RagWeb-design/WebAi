import type { Browser } from "playwright-core";

/**
 * Lancement unique de Chromium pour les deux agents (Auditor, Builder).
 *  - par défaut : le Chromium installé avec Playwright (poste de développement, conteneur) ;
 *  - `CHROMIUM_PROVIDER=sparticuz` : le Chromium compressé de `@sparticuz/chromium`, conçu pour les fonctions serverless (Vercel, gratuit).
 * Les deux modules sont chargés à la demande : jamais quand un navigateur n'est pas activé.
 */
export interface ChromiumLoaders {
  playwright: () => Promise<{ chromium: { launch: (o: { headless: boolean; args?: string[]; executablePath?: string }) => Promise<Browser> } }>;
  sparticuz: () => Promise<{ args: string[]; executablePath: () => Promise<string> }>;
}

const defaults: ChromiumLoaders = {
  playwright: () => import("playwright-core"),
  sparticuz: async () => (await import("@sparticuz/chromium")).default,
};

export async function launchChromium(env: Record<string, string | undefined> = process.env, loaders: ChromiumLoaders = defaults): Promise<Browser> {
  const { chromium } = await loaders.playwright();
  if (env["CHROMIUM_PROVIDER"] === "sparticuz") {
    const sp = await loaders.sparticuz();
    return chromium.launch({ headless: true, args: sp.args, executablePath: await sp.executablePath() });
  }
  return chromium.launch({ headless: true });
}
