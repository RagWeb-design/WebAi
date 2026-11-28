import { join } from "node:path";
import { BusinessResearchAgent } from "@/agents/business-research/agent";
import { ProspectorAgent, createProvider } from "@/agents/prospector/prospector";
import { WebsiteAuditorAgent } from "@/agents/website-auditor/auditor";
import { DisabledBrowserAnalyzer, PlaywrightAnalyzer, type BrowserAnalyzer } from "@/agents/website-auditor/browser";
import { createPsiProvider } from "@/agents/website-auditor/psi";
import { DEFAULT_USER_AGENT, SafeFetcher } from "@/agents/website-auditor/safe-fetch";
import { LocalScreenshotStore } from "@/agents/website-auditor/screenshots";
import type { NetworkPolicy, Resolver } from "@/agents/website-auditor/ssrf";
import type { ProspectingEnv } from "@/core/env";
import type { SqlClient } from "@/db/sql";
import type { Handlers } from "./worker";

export interface HandlerOptions {
  db: SqlClient;
  env: ProspectingEnv;
  /** Dossier des captures d'écran (développement local). */
  screenshotDir?: string;
  /** Tests et démonstration hors ligne uniquement : jamais fourni en production. */
  network?: { policy?: NetworkPolicy; resolver?: Resolver };
  browser?: BrowserAnalyzer;
  minDelayMs?: number;
}

export const DEFAULT_SCREENSHOT_DIR = join(process.cwd(), ".data", "screenshots");

/**
 * Assemble les agents du runner de prospection. Chaque agent reçoit le MÊME client de base : celui du rôle
 * `app_prospecting`. Rien ici ne donne accès à une clé d'infrastructure.
 */
export function buildProspectingHandlers(opts: HandlerOptions): { handlers: Handlers; close: () => Promise<void> } {
  const { db, env } = opts;
  const browser: BrowserAnalyzer =
    opts.browser ?? (env.AUDITOR_BROWSER_ENABLED ? new PlaywrightAnalyzer({ store: new LocalScreenshotStore(opts.screenshotDir ?? DEFAULT_SCREENSHOT_DIR) }) : new DisabledBrowserAnalyzer());
  const createFetcher = () =>
    new SafeFetcher({
      userAgent: DEFAULT_USER_AGENT,
      minDelayMs: opts.minDelayMs ?? 300,
      ...(opts.network?.policy ? { policy: opts.network.policy } : {}),
      ...(opts.network?.resolver ? { resolver: opts.network.resolver } : {}),
    });
  const handlers: Handlers = {
    discover: new ProspectorAgent({ db, provider: createProvider(env), maxResultsCap: env.PROSPECTOR_MAX_RESULTS_PER_RUN }),
    audit: new WebsiteAuditorAgent({
      db,
      browser,
      psi: createPsiProvider(env),
      options: { maxPages: env.AUDITOR_MAX_PAGES },
      freshnessHours: env.AUDITOR_FRESHNESS_HOURS,
      createFetcher: () =>
        new SafeFetcher({
          userAgent: DEFAULT_USER_AGENT,
          minDelayMs: opts.minDelayMs ?? 300,
          ...(opts.network?.policy ? { policy: opts.network.policy } : {}),
          ...(opts.network?.resolver ? { resolver: opts.network.resolver } : {}),
        }),
    }),
    research: new BusinessResearchAgent({
      db,
      createFetcher,
      options: {
        providers: env.RESEARCH_PROVIDERS.split(",").map((p) => p.trim()).filter((p) => p !== ""),
        maxPages: env.RESEARCH_MAX_PAGES,
        totalTimeoutMs: env.RESEARCH_TIMEOUT_SECONDS * 1000,
      },
      freshnessHours: env.RESEARCH_FRESHNESS_HOURS,
    }),
  };
  return { handlers, close: () => browser.close() };
}
