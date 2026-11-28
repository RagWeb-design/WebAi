import { startFixtureServer, type FixtureServer } from "@/agents/website-auditor/fixtures/sites";
import { DEFAULT_USER_AGENT, SafeFetcher } from "@/agents/website-auditor/safe-fetch";
import type { ProviderContext, ProviderOutput, ResearchProvider } from "@/agents/business-research/providers/types";
import type { ResearchSubject } from "@/agents/business-research/types";

export const subjectOf = (over: Partial<ResearchSubject> = {}): ResearchSubject => ({
  businessId: "00000000-0000-4000-8000-000000000001", name: "Chez Soleil", city: "Conakry", countryCode: "GN", sector: "restaurant", sectorConfidence: 0.8,
  websiteUrl: null, prospectSource: "fixture", phoneE164: null, address: null, facebookUrl: null, contacts: [], priorFacts: [], audit: null, ...over,
});

export const fetcherFor = (fx: FixtureServer, minDelayMs = 0) =>
  new SafeFetcher({ userAgent: DEFAULT_USER_AGENT, minDelayMs, timeoutMs: 8000, resolver: fx.resolver, policy: fx.policy });

export function ctxFor(fx: FixtureServer, subject: ResearchSubject, over: Partial<ProviderContext> = {}): ProviderContext {
  let n = 0;
  return {
    subject, fetcher: fetcherFor(fx), now: () => new Date("2026-12-01T10:00:00Z"), deadline: Date.now() + 60_000,
    limits: { maxPages: 5, maxStylesheets: 3, maxHtmlBytes: 1_500_000 }, allocRef: () => `s${++n}`, ...over,
  };
}

export async function runProvider(fx: FixtureServer, p: ResearchProvider, subject: ResearchSubject, over: Partial<ProviderContext> = {}): Promise<ProviderOutput> {
  return p.run(ctxFor(fx, subject, over));
}

export { startFixtureServer };
export type { FixtureServer };
