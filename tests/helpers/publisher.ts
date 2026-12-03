import { join } from "node:path";
import { DemoPublisherAgent, type DemoPublisherDeps } from "@/agents/demo-publisher/agent";
import { PublisherAdminRepository, PublisherRepository } from "@/agents/demo-publisher/repository";
import { BuilderReviewRepository } from "@/agents/website-builder/repository";
import { LocalDemoStore } from "@/agents/website-builder/store";
import { hashInput } from "@/core/jobs";
import { processNextJob, type JobReport } from "@/runners/worker";
import type { FixtureServer } from "./builder";
import { allowedSteps, drainBuilds, enqueueBuild, makeBuilder, prospecting, seedDossier } from "./builder-db";
import { roleClient, type TestDb } from "./db";

export const adminRepo = (db: TestDb) => new PublisherAdminRepository(roleClient(db, "app_admin", { adminUserId: db.adminId }), db.adminId);
export const readRepo = (db: TestDb) => new PublisherRepository(prospecting(db));
export const reviewRepo = (db: TestDb) => new BuilderReviewRepository(roleClient(db, "app_admin", { adminUserId: db.adminId }), db.adminId);

export const publisherFor = (db: TestDb, demoDir: string, over: Partial<DemoPublisherDeps> = {}) =>
  new DemoPublisherAgent({ db: prospecting(db), store: new LocalDemoStore(join(demoDir)), ...over });

/** Génère une démonstration (entreprise fictive) par le vrai Website Builder, sans l'avis humain. */
export async function builtDemo(db: TestDb, fx: FixtureServer, demoDir: string, name: "restaurant" | "hotel" | "cabinet" = "restaurant") {
  const s = await seedDossier(db, fx, name);
  await enqueueBuild(db, s.businessId, s.dossierId, `k-${name}-${Math.random()}`);
  await drainBuilds(db, makeBuilder(db, demoDir));
  const buildId = (await db.query<{ id: string }>("select id from agency.site_builds where business_id = $1 order by version desc limit 1", [s.businessId])).rows[0]!.id;
  return { ...s, buildId };
}

/** Démonstration générée ET validée par un humain (avis distinct du partage). */
export async function validatedDemo(db: TestDb, fx: FixtureServer, demoDir: string, name: "restaurant" | "hotel" | "cabinet" = "restaurant") {
  const d = await builtDemo(db, fx, demoDir, name);
  const r = await reviewRepo(db).review(d.buildId, "validated", "Prête");
  if (!r.ok) throw new Error(`validation impossible : ${r.reason}`);
  return d;
}

let n = 0;
export async function enqueuePublish(db: TestDb, businessId: string, buildId: string, payload: Record<string, unknown> = {}, key?: string): Promise<void> {
  const p = { businessId, buildId, ...payload };
  const k = key ?? `pub-${++n}-${hashInput(p).slice(0, 8)}`;
  await db.query("select agency.enqueue_job('publish_demo', $1, null, $2::jsonb, $3, $4)", [businessId, JSON.stringify(p), k, hashInput({ k })]);
}

export async function drainPublisher(db: TestDb, agent: DemoPublisherAgent, max = 10): Promise<JobReport[]> {
  const out: JobReport[] = [];
  for (let i = 0; i < max; i++) {
    const r = await processNextJob({ db: prospecting(db), handlers: { publish_demo: agent, purge_demo: agent }, allowedSteps, workerId: "publisher-test" });
    if (!r) break;
    out.push(r);
  }
  return out;
}

/** Simule le passage du temps (tests uniquement) : désactive les gardes d'immuabilité le temps d'une mise à jour, en tant que propriétaire. */
export async function backdate(db: TestDb, sql: string, params: unknown[] = []): Promise<void> {
  await db.exec("set session_replication_role = replica");
  try {
    await db.query(sql, params);
  } finally {
    await db.exec("set session_replication_role = origin");
  }
}
