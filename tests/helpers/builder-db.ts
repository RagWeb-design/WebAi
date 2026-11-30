import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { researchBusiness } from "@/agents/business-research/engine";
import { ResearchRepository } from "@/agents/business-research/repository";
import { WebsiteBuilderAgent } from "@/agents/website-builder/agent";
import type { BrowserReport, SiteBrowser } from "@/agents/website-builder/browser";
import { LocalDemoStore } from "@/agents/website-builder/store";
import { hashInput } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import { processNextJob, type JobReport } from "@/runners/worker";
import { startProspectingRunner } from "@/runners/prospecting";
import { insertBusiness, roleClient, type TestDb } from "./db";
import { SCENARIOS, type FixtureServer, type ScenarioName } from "./builder";
import { fetcherFor, subjectOf } from "./research";

/** Navigateur de validation simulé : rapide, sans Chromium (les tests de navigateur réel sont dans builder-browser.test.ts). */
export class StubBrowser implements SiteBrowser {
  calls = 0;
  constructor(private readonly outcome: Partial<BrowserReport> = {}) {}
  async validate(): Promise<BrowserReport> {
    this.calls++;
    return { ok: true, reason: null, checks: [], screenshots: [], metrics: [], ...this.outcome };
  }
  async close(): Promise<void> {}
}

export const tmpDemoDir = () => mkdtempSync(join(tmpdir(), "builder-demos-"));
export const rmDir = (d: string) => rmSync(d, { recursive: true, force: true });

export const prospecting = (db: TestDb): SqlClient => roleClient(db, "app_prospecting");
export const { allowedSteps } = startProspectingRunner({});

export async function seedDossier(
  db: TestDb, fx: FixtureServer, name: ScenarioName | "pauvre" | "vide", over: Record<string, unknown> = {},
): Promise<{ businessId: string; dossierId: string }> {
  const sc = name === "vide" ? { host: "", name: "Entreprise Vide", sector: "unknown" } : name === "pauvre" ? { host: "pauvre", name: "Atelier Anonyme", sector: "unknown" } : SCENARIOS[name];
  const url = sc.host ? `https://${sc.host}.fixture.test/` : null;
  const businessId = await insertBusiness(db, {
    name: sc.name, normalized_name: sc.name.toLowerCase(), city: "Conakry", sector: sc.sector, sector_confidence: 0.9,
    ...(url ? { website_url: url, website_domain: `${sc.host}.fixture.test` } : {}), ...over,
  });
  await db.query("update agency.businesses set status = 'analyzed' where id = $1", [businessId]); // l'Auditor a déjà analysé ce prospect
  const source = String(over["source"] ?? "fixture");
  const { dossier } = await researchBusiness(
    subjectOf({ businessId, name: sc.name, sector: sc.sector, prospectSource: source, websiteUrl: url }),
    { fetcher: fetcherFor(fx), options: { providers: ["internal", "website"] }, now: () => new Date("2026-12-01T10:00:00Z") },
  );
  const saved = await new ResearchRepository(prospecting(db)).saveDossier(dossier, businessId, null, hashInput({ businessId, name, over }));
  return { businessId, dossierId: saved.id };
}

export async function enqueueBuild(db: TestDb, businessId: string, dossierId: string | null, key: string, payload: Record<string, unknown> = {}): Promise<string> {
  const p = { businessId, ...(dossierId ? { dossierId } : {}), ...payload };
  return (await db.query<{ id: string }>("select agency.enqueue_job('build_demo', $1, null, $2::jsonb, $3, $4) as id", [businessId, JSON.stringify(p), key, hashInput({ key })])).rows[0]!.id;
}

export function makeBuilder(db: TestDb, dir: string, over: Partial<ConstructorParameters<typeof WebsiteBuilderAgent>[0]> = {}): WebsiteBuilderAgent {
  return new WebsiteBuilderAgent({ db: prospecting(db), browser: new StubBrowser(), store: new LocalDemoStore(dir), ttlDays: 30, ...over });
}

export async function drainBuilds(db: TestDb, agent: WebsiteBuilderAgent, max = 20): Promise<JobReport[]> {
  const out: JobReport[] = [];
  for (let i = 0; i < max; i++) {
    const r = await processNextJob({ db: prospecting(db), handlers: { build_demo: agent }, allowedSteps, workerId: "builder-test" });
    if (!r) break;
    out.push(r);
  }
  return out;
}
