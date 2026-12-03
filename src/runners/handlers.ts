import { join } from "node:path";
import { BusinessResearchAgent } from "@/agents/business-research/agent";
import { ProspectorAgent, createProvider } from "@/agents/prospector/prospector";
import { DemoPublisherAgent } from "@/agents/demo-publisher/agent";
import { ClientOnboardingAgent } from "@/agents/client-onboarding/agent";
import { OutreachAgent } from "@/agents/outreach/agent";
import { SalesManagerAgent } from "@/agents/sales-manager/agent";
import { WebsiteBuilderAgent } from "@/agents/website-builder/agent";
import { DisabledSiteBrowser, PlaywrightSiteBrowser, type SiteBrowser } from "@/agents/website-builder/browser";
import { LocalDemoStore } from "@/agents/website-builder/store";
import { WebsiteAuditorAgent } from "@/agents/website-auditor/auditor";
import type { FetcherLike } from "@/agents/website-auditor/audit-engine";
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
  /**
   * Remplace le client réseau de l'Auditor ET de Business Research (ex. client « instantané local » qui ne lit que des fichiers importés).
   * Jamais fourni en production. N'affaiblit aucune protection : le client sécurisé n'est simplement pas utilisé.
   */
  fetcherFactory?: () => FetcherLike;
  browser?: BrowserAnalyzer;
  minDelayMs?: number;
  /** Dossier des démonstrations générées (développement local). */
  demoDir?: string;
  /** Navigateur de validation du Website Builder (tests : remplaçable). */
  siteBrowser?: SiteBrowser;
}

export const DEFAULT_SCREENSHOT_DIR = join(process.cwd(), ".data", "screenshots");
export const DEFAULT_DEMO_DIR = join(process.cwd(), ".data", "demos");
export const DEFAULT_BUILDER_SHOT_DIR = join(process.cwd(), ".data", "builder-shots");

/**
 * Assemble les agents du runner de prospection. Chaque agent reçoit le MÊME client de base : celui du rôle
 * `app_prospecting`. Rien ici ne donne accès à une clé d'infrastructure.
 */
export function buildProspectingHandlers(opts: HandlerOptions): { handlers: Handlers; close: () => Promise<void> } {
  const { db, env } = opts;
  const browser: BrowserAnalyzer =
    opts.browser ?? (env.AUDITOR_BROWSER_ENABLED ? new PlaywrightAnalyzer({ store: new LocalScreenshotStore(opts.screenshotDir ?? DEFAULT_SCREENSHOT_DIR) }) : new DisabledBrowserAnalyzer());
  const siteBrowser: SiteBrowser =
    opts.siteBrowser ?? (env.BUILDER_BROWSER_ENABLED ? new PlaywrightSiteBrowser(new LocalScreenshotStore(DEFAULT_BUILDER_SHOT_DIR)) : new DisabledSiteBrowser());
  const createFetcher = (): FetcherLike =>
    opts.fetcherFactory?.() ?? new SafeFetcher({
      userAgent: DEFAULT_USER_AGENT,
      minDelayMs: opts.minDelayMs ?? 300,
      ...(opts.network?.policy ? { policy: opts.network.policy } : {}),
      ...(opts.network?.resolver ? { resolver: opts.network.resolver } : {}),
    });
  const publisher = new DemoPublisherAgent({
    db,
    store: new LocalDemoStore(opts.demoDir ?? DEFAULT_DEMO_DIR),
    exportTtlDays: env.PUBLISHER_EXPORT_TTL_DAYS,
    hosting: { settings: { enabled: env.PUBLISHER_HOSTING_ENABLED, providerId: env.PUBLISHER_HOSTING_PROVIDER ?? null } }, // aucun fournisseur n'existe : refusé
  });
  const handlers: Handlers = {
    discover: new ProspectorAgent({ db, provider: createProvider(env), maxResultsCap: env.PROSPECTOR_MAX_RESULTS_PER_RUN }),
    audit: new WebsiteAuditorAgent({
      db,
      browser,
      psi: createPsiProvider(env),
      options: { maxPages: env.AUDITOR_MAX_PAGES },
      freshnessHours: env.AUDITOR_FRESHNESS_HOURS,
      createFetcher,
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
    draft_outreach: new OutreachAgent({ db, sender: { agencyName: env.OUTREACH_AGENCY_NAME ?? null, senderName: env.OUTREACH_SENDER_NAME ?? null } }),
    follow_up: new SalesManagerAgent({ db }),
    prepare_package: new ClientOnboardingAgent({ db }), // zone préparation : aucun identifiant d'infrastructure ; `provision` reste hors de ce runner
    publish_demo: publisher,
    purge_demo: publisher,
    build_demo: new WebsiteBuilderAgent({
      db,
      browser: siteBrowser,
      store: new LocalDemoStore(opts.demoDir ?? DEFAULT_DEMO_DIR),
      ttlDays: env.BUILDER_DEMO_TTL_DAYS,
      browserTimeoutMs: env.BUILDER_BROWSER_TIMEOUT_SECONDS * 1000,
    }),
  };
  return { handlers, close: async () => { await browser.close(); await siteBrowser.close(); } };
}
