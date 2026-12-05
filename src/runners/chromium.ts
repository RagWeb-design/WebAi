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

/**
 * Arguments du paquet serverless retirés : ils désactivent des protections du navigateur (même origine, isolation des sites, contenu mixte).
 * L'Auditor charge des sites tiers : ces protections restent actives. `--disable-dev-shm-usage` évite de dépendre de /dev/shm, absent ou minuscule en serverless.
 */
export const SERVERLESS_ARGS_REMOVED = ["--disable-web-security", "--allow-running-insecure-content", "--disable-site-isolation-trials"] as const;
export const SERVERLESS_ARGS_ADDED = ["--disable-dev-shm-usage"] as const;

export async function launchChromium(env: Record<string, string | undefined> = process.env, loaders: ChromiumLoaders = defaults): Promise<Browser> {
  // Diagnostic (CHROMIUM_DEBUG=1) : les messages du navigateur arrivent dans les journaux d'exécution. À activer seulement pour comprendre une panne.
  if (env["CHROMIUM_DEBUG"] === "1" && !process.env["DEBUG"]?.includes("pw:browser")) process.env["DEBUG"] = [process.env["DEBUG"], "pw:browser"].filter(Boolean).join(",");
  const { chromium } = await loaders.playwright();
  if (env["CHROMIUM_PROVIDER"] === "sparticuz") {
    const sp = await loaders.sparticuz();
    const args = [...sp.args.filter((a) => !(SERVERLESS_ARGS_REMOVED as readonly string[]).includes(a)), ...SERVERLESS_ARGS_ADDED];
    return chromium.launch({ headless: true, args, executablePath: await sp.executablePath() });
  }
  return chromium.launch({ headless: true });
}
