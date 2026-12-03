import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildPackage } from "@/agents/demo-publisher/package";
import { readZip } from "@/agents/demo-publisher/zip";
import type { HostingProvider } from "@/agents/demo-publisher/hosting";
import { LocalDemoStore } from "@/agents/website-builder/store";
import { installNetworkGuard } from "@/core/network-guard";
import { startFixtureServer, type FixtureServer } from "./helpers/builder";
import { enqueueBuild, makeBuilder, drainBuilds, rmDir, tmpDemoDir, prospecting } from "./helpers/builder-db";
import { newTestDb, roleClient, errorOf, type TestDb } from "./helpers/db";
import { adminRepo, backdate, builtDemo, drainPublisher, enqueuePublish, publisherFor, readRepo, reviewRepo, validatedDemo } from "./helpers/publisher";

let fx: FixtureServer;
let db: TestDb;
let dir: string;
beforeAll(async () => { fx = await startFixtureServer(); });
afterAll(async () => fx.close());
beforeEach(async () => { db = await newTestDb(); dir = tmpDemoDir(); });
afterEach(async () => { await db.close(); rmDir(dir); });

const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);
const kinds = async (buildId: string) => (await readRepo(db).events(buildId)).map((e) => e.kind);
const authorize = async (buildId: string, over: Partial<{ scope: "zip_export" | "hosted_preview"; days: number; note: string | null }> = {}) => {
  const r = await adminRepo(db).grantShare(buildId, { scope: "zip_export", days: 7, note: "Accord du dirigeant reçu par e-mail", ...over });
  if (!r.ok) throw new Error(r.reason);
  return r.id!;
};
const sideEffects = () => count("select (select count(*) from agency.deployments) + (select count(*) from agency.messages) + (select count(*) from agency.payments) + (select count(*) from agency.deals) n");

describe("Demo Publisher : parcours complet sur une démonstration fictive", () => {
  it("générée → validée par un humain → partage autorisé (acte distinct) → export préparé, ZIP intègre et relisible, historique complet, aucune suite", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    const shareId = await authorize(buildId);
    await enqueuePublish(db, businessId, buildId);
    const reports = await drainPublisher(db, publisherFor(db, dir));
    expect(reports.map((r) => r.outcome)).toEqual(["done"]);

    const pubs = await readRepo(db).publications(buildId);
    expect(pubs).toHaveLength(1);
    expect(pubs[0]).toMatchObject({ channel: "zip", status: "active", shareId, url: null });
    expect(new Date(pubs[0]!.expiresAt).getTime()).toBeLessThanOrEqual(Date.now() + 7 * 86_400_000 + 5_000); // plafonné par l'autorisation (7 jours)

    // le paquet se reconstruit à l'identique, depuis le stockage, avec l'empreinte enregistrée
    const loaded = (await readRepo(db).loadBuild(buildId))!;
    const pkg = await buildPackage(loaded.build, pubs[0]!.expiresAt, new LocalDemoStore(dir));
    expect(pkg.sha256).toBe(pubs[0]!.packageSha256);
    expect(pkg.zip.length).toBe(pubs[0]!.packageBytes);
    expect(readZip(pkg.zip).length).toBe(pubs[0]!.fileCount);

    // historique : autorisation HUMAINE puis publication par l'AGENT
    const events = await readRepo(db).events(buildId);
    expect(events.map((e) => `${e.kind}:${e.actorKind}`)).toEqual(["share_authorized:human", "publication_created:agent"]);
    expect(events[0]!.actorId).toBe(db.adminId);
    expect(events[0]!.detail).toMatchObject({ scope: "zip_export", days: 7, note: "Accord du dirigeant reçu par e-mail" });

    // aucune suite automatique, aucune infrastructure, aucun paiement, aucun message, aucune URL
    expect(await count("select count(*) n from agency.jobs where step not in ('research', 'build_demo', 'publish_demo')")).toBe(0);
    expect(await count("select count(*) n from agency.jobs where status = 'queued'")).toBe(0);
    expect(await sideEffects()).toBe(0);
    expect(await count("select count(*) n from agency.demo_publications where url is not null")).toBe(0);
  });

  it("validation humaine et autorisation de partage sont DEUX décisions : la validation seule ne suffit pas, le partage seul est impossible", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    await enqueuePublish(db, businessId, buildId); // validée, mais aucune autorisation de partage
    const r1 = await drainPublisher(db, publisherFor(db, dir));
    expect(r1.map((r) => r.outcome)).toEqual(["needs_human"]);
    expect(r1[0]!.jobId).toBeTruthy();
    expect((await db.query<{ last_error: string }>("select last_error from agency.jobs where step = 'publish_demo'")).rows[0]!.last_error).toMatch(/autorisation de partage explicite/);
    expect(await count("select count(*) n from agency.demo_publications")).toBe(0);
    const ev = (await readRepo(db).events(buildId)).find((e) => e.kind === "publication_refused")!;
    expect(ev).toMatchObject({ actorKind: "agent" });
    expect(ev.detail["codes"]).toEqual(["no_share_authorization"]);

    // l'inverse : sans validation humaine, aucune autorisation ne peut même être accordée (refus applicatif ET refus de la base)
    const other = await builtDemo(db, fx, dir, "hotel");
    expect(await adminRepo(db).grantShare(other.buildId, { scope: "zip_export", days: 7, note: null })).toMatchObject({ ok: false, reason: expect.stringMatching(/validation humaine/) });
    expect(await errorOf(() => db.as("app_admin", () => db.query("insert into agency.demo_shares (site_build_id, business_id, granted_by, expires_at) values ($1, $2, $3, now() + interval '1 day')", [other.buildId, other.businessId, db.adminId]), { adminUserId: db.adminId }))).toMatch(/validation humaine/);
    expect(await count("select count(*) n from agency.demo_shares")).toBe(0);
  });

  it("refus sans validation humaine : une publication ne peut pas exister (même si un partage existait pour une autre version)", async () => {
    const { businessId, buildId } = await builtDemo(db, fx, dir); // jamais validée
    await enqueuePublish(db, businessId, buildId);
    const r = await drainPublisher(db, publisherFor(db, dir));
    expect(r[0]!.outcome).toBe("needs_human");
    const refused = (await readRepo(db).events(buildId)).find((e) => e.kind === "publication_refused")!;
    expect(refused.detail["codes"]).toEqual(expect.arrayContaining(["not_validated", "no_share_authorization"]));
    expect(await count("select count(*) n from agency.demo_publications")).toBe(0);
  });

  it("le Website Builder n'a pas terminé : refus tant qu'une génération est en file ou en cours", async () => {
    const { businessId, buildId, dossierId } = await validatedDemo(db, fx, dir);
    await authorize(buildId);
    await enqueueBuild(db, businessId, dossierId, "k-encours", { force: true }); // une nouvelle génération attend dans la file
    await enqueuePublish(db, businessId, buildId);
    const r = await drainPublisher(db, publisherFor(db, dir));
    expect(r[0]!.outcome).toBe("needs_human");
    expect((await readRepo(db).events(buildId)).find((e) => e.kind === "publication_refused")!.detail["codes"]).toContain("builder_running");
    expect(await count("select count(*) n from agency.demo_publications")).toBe(0);
  });

  it("une version plus récente existe : l'ancienne autorisation ne publie plus rien (obsolète) ; la nouvelle version exige sa propre validation et son partage", async () => {
    const { businessId, buildId, dossierId } = await validatedDemo(db, fx, dir);
    await authorize(buildId);
    await enqueueBuild(db, businessId, dossierId, "k-v2", { force: true });
    await drainBuilds(db, makeBuilder(db, dir));
    const v2 = (await db.query<{ id: string; version: number }>("select id, version from agency.site_builds where business_id = $1 order by version desc limit 1", [businessId])).rows[0]!;
    expect(v2.version).toBe(2);
    await enqueuePublish(db, businessId, buildId);
    expect((await drainPublisher(db, publisherFor(db, dir)))[0]!.outcome).toBe("needs_human");
    expect((await readRepo(db).events(buildId)).find((e) => e.kind === "publication_refused")!.detail["codes"]).toContain("superseded");
    await enqueuePublish(db, businessId, v2.id);
    expect((await drainPublisher(db, publisherFor(db, dir)))[0]!.outcome).toBe("needs_human"); // v2 : ni validée ni autorisée
    expect(await adminRepo(db).grantShare(buildId, { scope: "zip_export", days: 1, note: null })).toMatchObject({ ok: false }); // v1 : plus la dernière
  });

  it("prospect arrêté (opposition) : aucune publication", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    await authorize(buildId);
    await db.query("update agency.businesses set status = 'excluded' where id = $1", [businessId]);
    await enqueuePublish(db, businessId, buildId);
    expect((await drainPublisher(db, publisherFor(db, dir)))[0]!.outcome).toBe("needs_human");
    expect((await readRepo(db).events(buildId)).find((e) => e.kind === "publication_refused")!.detail["codes"]).toContain("prospect_stopped");
  });

  it("version partageable indisponible ou altérée : échec définitif consigné, rien n'est publié", async () => {
    const a = await validatedDemo(db, fx, dir);
    await authorize(a.buildId);
    const key = (await db.query<{ preview_key: string }>("select preview_key from agency.site_builds where id = $1", [a.buildId])).rows[0]!.preview_key;
    writeFileSync(join(dir, key, "share", "assets", "site.css"), "body{background:url(https://evil.example/x)}"); // altération après génération
    await enqueuePublish(db, a.businessId, a.buildId);
    const r = await drainPublisher(db, publisherFor(db, dir));
    expect(r[0]!.outcome).toBe("failed");
    expect(r[0]!.error).toMatch(/integrity|altéré/);
    expect(await count("select count(*) n from agency.demo_publications")).toBe(0);
    expect((await readRepo(db).events(a.buildId)).some((e) => e.kind === "publication_refused" && e.detail["code"] === "integrity")).toBe(true);
  });

  it("idempotence : même tâche rejouée, même clé, même contenu : une seule publication ; chaque tentative est tout de même consignée", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    await authorize(buildId);
    await enqueuePublish(db, businessId, buildId, {}, "meme-cle");
    await enqueuePublish(db, businessId, buildId, {}, "meme-cle"); // même clé : une seule tâche
    expect(await count("select count(*) n from agency.jobs where step = 'publish_demo'")).toBe(1);
    await drainPublisher(db, publisherFor(db, dir));
    await enqueuePublish(db, businessId, buildId); // nouvelle demande, même contenu
    expect((await drainPublisher(db, publisherFor(db, dir)))[0]!.outcome).toBe("done");
    expect(await count("select count(*) n from agency.demo_publications")).toBe(1);
    expect((await kinds(buildId)).filter((k) => k === "publication_created")).toHaveLength(1);
    await enqueuePublish(db, businessId, buildId, {}, "meme-cle"); // clé déjà « terminée » : rien de nouveau
    expect(await drainPublisher(db, publisherFor(db, dir))).toEqual([]);
  });

  it("reprise après panne : la publication enregistrée n'est pas dupliquée si la tâche est rejouée", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    await authorize(buildId);
    await enqueuePublish(db, businessId, buildId);
    await drainPublisher(db, publisherFor(db, dir));
    const jobId = (await db.query<{ id: string }>("select id from agency.jobs where step = 'publish_demo'")).rows[0]!.id;
    await db.query("update agency.jobs set status = 'queued', lease_until = null, locked_by = null, attempts = 0 where id = $1", [jobId]); // la panne a eu lieu avant la clôture
    expect((await drainPublisher(db, publisherFor(db, dir)))[0]!.outcome).toBe("done");
    expect(await count("select count(*) n from agency.demo_publications")).toBe(1);
  });
});

describe("Demo Publisher : expiration et désactivation", () => {
  it("expiration : `purge_demo` fait expirer les publications échues ; plus aucun nouvel export ; l'historique le consigne", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    await authorize(buildId, { days: 1 });
    await enqueuePublish(db, businessId, buildId);
    await drainPublisher(db, publisherFor(db, dir));
    // trop tôt : rien n'expire (garde SQL)
    expect(await errorOf(() => db.as("app_prospecting", () => db.query("update agency.demo_publications set status = 'expired'")))).toMatch(/n'expire pas avant/);
    await backdate(db, "update agency.demo_publications set expires_at = now() - interval '1 minute'");
    await backdate(db, "update agency.demo_shares set expires_at = now() - interval '1 minute', granted_at = now() - interval '2 days'");
    await db.query("select agency.enqueue_job('purge_demo', null, null, '{}'::jsonb, 'purge-1', $1)", ["b".repeat(64)]);
    expect((await drainPublisher(db, publisherFor(db, dir))).map((r) => r.outcome)).toEqual(["done"]);
    expect((await readRepo(db).publications(buildId))[0]!.status).toBe("expired");
    expect(await kinds(buildId)).toContain("publication_expired");
    expect((await readRepo(db).events(buildId)).find((e) => e.kind === "publication_expired")!.actorKind).toBe("system");
    // le partage a expiré : une nouvelle publication est refusée
    await enqueuePublish(db, businessId, buildId);
    expect((await drainPublisher(db, publisherFor(db, dir)))[0]!.outcome).toBe("needs_human");
    expect(await count("select count(*) n from agency.demo_publications")).toBe(1);
  });

  it("durée d'un export plafonnée : l'autorisation, la démonstration et la durée maximale d'un export", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    await authorize(buildId, { days: 30 });
    await enqueuePublish(db, businessId, buildId);
    await drainPublisher(db, publisherFor(db, dir, { exportTtlDays: 2 }));
    const p = (await readRepo(db).publications(buildId))[0]!;
    expect(new Date(p.expiresAt).getTime()).toBeLessThanOrEqual(Date.now() + 2 * 86_400_000 + 5_000);
    expect(new Date(p.expiresAt).getTime()).toBeGreaterThan(Date.now() + 86_400_000);
  });

  it("désactivation : publication désactivée, autorisation révoquée, historique ; plus de publication sans nouvelle autorisation", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    await authorize(buildId);
    await enqueuePublish(db, businessId, buildId);
    await drainPublisher(db, publisherFor(db, dir));
    expect(await adminRepo(db).deactivateDemo(buildId, "Le dirigeant a refusé la proposition")).toEqual({ ok: true });
    const p = (await readRepo(db).publications(buildId))[0]!;
    expect(p).toMatchObject({ status: "deactivated", deactivateReason: "Le dirigeant a refusé la proposition" });
    expect((await readRepo(db).shares(buildId))[0]).toMatchObject({ status: "revoked", revokeReason: "Le dirigeant a refusé la proposition", revokedBy: db.adminId });
    expect(await kinds(buildId)).toEqual(expect.arrayContaining(["publication_deactivated", "share_revoked"]));
    expect(await adminRepo(db).deactivateDemo(buildId, null)).toMatchObject({ ok: false }); // déjà désactivée
    await enqueuePublish(db, businessId, buildId);
    expect((await drainPublisher(db, publisherFor(db, dir)))[0]!.outcome).toBe("needs_human");
    // une NOUVELLE autorisation explicite est nécessaire, puis une nouvelle publication distincte
    await authorize(buildId);
    await enqueuePublish(db, businessId, buildId);
    expect((await drainPublisher(db, publisherFor(db, dir)))[0]!.outcome).toBe("done");
    expect(await count("select count(*) n from agency.demo_publications")).toBe(2);
    expect(await count("select count(*) n from agency.demo_publications where status = 'active'")).toBe(1);
  });

  it("désactivation d'une publication seule : l'autorisation reste en vigueur ; une publication désactivée ne se réactive jamais", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    await authorize(buildId);
    await enqueuePublish(db, businessId, buildId);
    await drainPublisher(db, publisherFor(db, dir));
    const pub = (await readRepo(db).publications(buildId))[0]!;
    expect(await adminRepo(db).deactivatePublication(pub.id, "Version retirée")).toEqual({ ok: true });
    expect((await readRepo(db).shares(buildId))[0]!.status).toBe("authorized");
    expect(await errorOf(() => db.query("update agency.demo_publications set status = 'active' where id = $1", [pub.id]))).toMatch(/ne se réactive pas|check/i);
  });

  it("révoquer une autorisation désactive les publications qu'elle couvrait", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    const shareId = await authorize(buildId);
    await enqueuePublish(db, businessId, buildId);
    await drainPublisher(db, publisherFor(db, dir));
    expect(await adminRepo(db).revokeShare(shareId, null)).toEqual({ ok: true });
    expect((await readRepo(db).publications(buildId))[0]!.status).toBe("deactivated");
    expect(await adminRepo(db).revokeShare(shareId, null)).toMatchObject({ ok: false });
  });
});

describe("Demo Publisher : aucun accès réseau ni infrastructure", () => {
  it("autorisation, export, téléchargement, expiration et désactivation s'exécutent sans aucune tentative réseau (garde-fou actif) et sans créer d'infrastructure payante", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    const guard = installNetworkGuard(); // installé APRÈS la génération : seul le Publisher est observé
    try {
      await authorize(buildId);
      await enqueuePublish(db, businessId, buildId);
      expect((await drainPublisher(db, publisherFor(db, dir)))[0]!.outcome).toBe("done");
      const pub = (await readRepo(db).publications(buildId))[0]!;
      const { decideDownload } = await import("@/agents/demo-publisher/download");
      expect((await decideDownload(adminRepo(db), new LocalDemoStore(dir), buildId, pub.id)).ok).toBe(true);
      await db.query("select agency.enqueue_job('purge_demo', null, null, '{}'::jsonb, 'purge-net', $1)", ["c".repeat(64)]);
      await drainPublisher(db, publisherFor(db, dir));
      expect(await adminRepo(db).deactivateDemo(buildId, "test")).toEqual({ ok: true });
    } finally {
      guard.restore();
    }
    expect(guard.blocked).toEqual([]);
    expect(await sideEffects()).toBe(0); // ni déploiement, ni paiement, ni message, ni accord
    expect(await count("select count(*) n from agency.jobs where step not in ('research', 'build_demo', 'publish_demo', 'purge_demo')")).toBe(0);
  });
});

describe("Demo Publisher : hébergement distant désactivé par défaut", () => {
  const fake = (calls: string[], url = "https://demos.exemple.test/abc"): HostingProvider => ({
    id: "fake", async publish() { calls.push("publish"); return { url, ref: "r1" }; }, async unpublish() { calls.push("unpublish"); },
  });

  it("canal hébergé refusé par défaut, même avec une autorisation « hosted_preview » : aucun fournisseur, aucune URL, aucune infrastructure", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    await authorize(buildId, { scope: "hosted_preview" });
    await enqueuePublish(db, businessId, buildId, { channel: "hosted" });
    expect((await drainPublisher(db, publisherFor(db, dir)))[0]!.outcome).toBe("needs_human");
    expect((await readRepo(db).events(buildId)).find((e) => e.kind === "publication_refused")!.detail["codes"]).toEqual(["hosting_disabled"]);
    expect(await count("select count(*) n from agency.demo_publications")).toBe(0);
    expect(await sideEffects()).toBe(0);
  });

  it("interrupteur activé mais aucun fournisseur choisi, ou fournisseur inconnu : toujours refusé", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    await authorize(buildId, { scope: "hosted_preview" });
    for (const hosting of [{ settings: { enabled: true, providerId: null } }, { settings: { enabled: true, providerId: "vercel" } }]) {
      await enqueuePublish(db, businessId, buildId, { channel: "hosted" });
      expect((await drainPublisher(db, publisherFor(db, dir, { hosting })))[0]!.outcome).toBe("needs_human");
    }
    expect(await count("select count(*) n from agency.demo_publications")).toBe(0);
  });

  it("l'architecture est prête : avec un fournisseur AUTORISÉ explicitement (test), une page hébergée est enregistrée ; l'export ZIP exige un périmètre distinct", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    await authorize(buildId, { scope: "hosted_preview" });
    const calls: string[] = [];
    const hosting = { settings: { enabled: true, providerId: "fake" }, registry: { fake: fake(calls) } };
    await enqueuePublish(db, businessId, buildId, { channel: "hosted" });
    expect((await drainPublisher(db, publisherFor(db, dir, { hosting })))[0]!.outcome).toBe("done");
    expect(calls).toEqual(["publish"]);
    expect((await readRepo(db).publications(buildId))[0]).toMatchObject({ channel: "hosted", url: "https://demos.exemple.test/abc" });
    // l'autorisation « hébergée » ne couvre pas l'export ZIP
    await enqueuePublish(db, businessId, buildId, { channel: "zip" });
    expect((await drainPublisher(db, publisherFor(db, dir, { hosting })))[0]!.outcome).toBe("needs_human");
  });

  it("une URL d'hébergement qui n'est pas en HTTPS est refusée", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    await authorize(buildId, { scope: "hosted_preview" });
    const hosting = { settings: { enabled: true, providerId: "fake" }, registry: { fake: fake([], "http://demos.exemple.test/abc") } };
    await enqueuePublish(db, businessId, buildId, { channel: "hosted" });
    expect((await drainPublisher(db, publisherFor(db, dir, { hosting })))[0]!.outcome).not.toBe("done");
    expect(await count("select count(*) n from agency.demo_publications")).toBe(0);
  });
});

describe("Migration 11 : droits et gardes SQL (défense en profondeur)", () => {
  it("l'agent (prospection) ne peut ni accorder, ni révoquer, ni désactiver ; la production n'a aucun accès", async () => {
    const { buildId, businessId } = await validatedDemo(db, fx, dir);
    const shareId = await authorize(buildId);
    const asProspecting = (sql: string, p: unknown[] = []) => errorOf(() => prospecting(db).query(sql, p));
    expect(await asProspecting("insert into agency.demo_shares (site_build_id, business_id, granted_by, expires_at) values ($1, $2, $3, now() + interval '1 day')", [buildId, businessId, db.adminId])).toBeTruthy();
    expect(await asProspecting("update agency.demo_shares set status = 'revoked', revoked_by = $2, revoked_at = now() where id = $1", [shareId, db.adminId])).toBeTruthy();
    for (const t of ["demo_shares", "demo_publications", "demo_publication_events"]) {
      expect(await errorOf(() => roleClient(db, "app_production").query(`select count(*) from agency.${t}`))).toMatch(/permission denied/i);
    }
  });

  it("une publication ne peut pas être créée sans autorisation active, après expiration de celle-ci, hors de son périmètre ou au-delà de son échéance", async () => {
    const { buildId, businessId } = await validatedDemo(db, fx, dir);
    const insert = (shareId: string, expires: string, channel = "zip", url: string | null = null) =>
      errorOf(() => prospecting(db).query(
        "insert into agency.demo_publications (site_build_id, business_id, share_id, channel, package_sha256, package_bytes, file_count, url, expires_at) values ($1, $2, $3, $4, $5, 10, 1, $6, $7)",
        [buildId, businessId, shareId, channel, "a".repeat(64), url, expires]));
    expect(await insert("00000000-0000-4000-8000-000000000000", new Date(Date.now() + 1000).toISOString())).toBeTruthy();
    const shareId = await authorize(buildId, { days: 2 });
    expect(await insert(shareId, new Date(Date.now() + 5 * 86_400_000).toISOString())).toMatch(/hors de l'autorisation/); // au-delà de l'échéance
    expect(await insert(shareId, new Date(Date.now() + 3600_000).toISOString(), "hosted", "https://x.test/")).toMatch(/ne couvre pas ce canal/);
    expect(await insert(shareId, new Date(Date.now() + 3600_000).toISOString(), "zip", "https://x.test/")).toMatch(/check/i); // un ZIP n'a pas d'URL
    await adminRepo(db).revokeShare(shareId, null);
    expect(await insert(shareId, new Date(Date.now() + 3600_000).toISOString())).toMatch(/sans autorisation de partage active/);
  });

  it("autorisation : immuable (seule la révocation), une seule active par version et périmètre, humain déclaré obligatoire", async () => {
    const { buildId, businessId } = await validatedDemo(db, fx, dir);
    const shareId = await authorize(buildId);
    expect(await adminRepo(db).grantShare(buildId, { scope: "zip_export", days: 3, note: null })).toMatchObject({ ok: false, reason: expect.stringMatching(/déjà/) });
    expect(await errorOf(() => db.query("update agency.demo_shares set expires_at = expires_at + interval '10 days' where id = $1", [shareId]))).toMatch(/immuable/);
    expect(await errorOf(() => db.query("update agency.demo_shares set note = 'autre' where id = $1", [shareId]))).toMatch(/immuable/);
    // sans identité d'humain déclarée : refus
    expect(await errorOf(() => roleClient(db, "app_admin").query("insert into agency.demo_shares (site_build_id, business_id, granted_by, expires_at) values ($1, $2, $3, now() + interval '1 day')", [buildId, businessId, db.adminId]))).toBeTruthy();
    // révocation : humain uniquement, définitive
    await adminRepo(db).revokeShare(shareId, "test");
    expect(await errorOf(() => db.query("update agency.demo_shares set status = 'authorized', revoked_at = null, revoked_by = null where id = $1", [shareId]))).toBeTruthy();
  });

  it("autorisation refusée si la version n'est plus validée par un humain au moment de la publication", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir);
    await authorize(buildId);
    expect(await reviewRepo(db).review(buildId, "needs_fix", "Photo à remplacer")).toEqual({ ok: true }); // l'humain revient sur sa validation
    await enqueuePublish(db, businessId, buildId);
    expect((await drainPublisher(db, publisherFor(db, dir)))[0]!.outcome).toBe("needs_human");
    expect((await readRepo(db).events(buildId)).find((e) => e.kind === "publication_refused")!.detail["codes"]).toContain("not_validated");
    expect(await count("select count(*) n from agency.demo_publications")).toBe(0);
  });

  it("historique en ajout seul ; l'agent ne peut pas se faire passer pour un humain ; supprimer le prospect supprime tout (aucune donnée orpheline)", async () => {
    const { buildId, businessId } = await validatedDemo(db, fx, dir);
    await authorize(buildId);
    expect(await errorOf(() => db.query("update agency.demo_publication_events set kind = 'share_revoked'"))).toMatch(/ajout seul/);
    expect(await errorOf(() => prospecting(db).query("delete from agency.demo_publication_events"))).toBeTruthy();
    expect(await errorOf(() => prospecting(db).query("insert into agency.demo_publication_events (business_id, site_build_id, kind, actor_kind, actor_id) values ($1, $2, 'share_authorized', 'human', $3)", [businessId, buildId, db.adminId]))).toBeTruthy();
    await db.query("delete from agency.businesses where id = $1", [businessId]);
    expect(await count("select (select count(*) from agency.demo_shares) + (select count(*) from agency.demo_publications) + (select count(*) from agency.demo_publication_events) n")).toBe(0);
  });
});

describe("Lecture du paquet exporté", () => {
  it("le ZIP d'un export réel se relit (réouverture) et chaque fichier correspond à l'inventaire du Builder", async () => {
    const { businessId, buildId } = await validatedDemo(db, fx, dir, "hotel");
    await authorize(buildId);
    await enqueuePublish(db, businessId, buildId);
    await drainPublisher(db, publisherFor(db, dir));
    const pub = (await readRepo(db).publications(buildId))[0]!;
    const loaded = (await readRepo(db).loadBuild(buildId))!;
    const pkg = await buildPackage(loaded.build, pub.expiresAt, new LocalDemoStore(dir));
    const entries = readZip(pkg.zip);
    const manifest = loaded.build.files.filter((f) => f.mode === "share");
    for (const f of manifest) {
      const e = entries.find((x) => x.path === `${pkg.rootDir}/${f.path}`)!;
      expect(e, f.path).toBeTruthy();
      expect(e.content.length).toBe(f.bytes);
    }
    expect(entries.some((e) => /\.env|\.sqlite|\.db$|review/i.test(e.path))).toBe(false);
    expect(readFileSync(join(dir, loaded.build.previewKey, "share", "index.html")).equals(entries.find((e) => e.path === `${pkg.rootDir}/index.html`)!.content)).toBe(true);
  });
});
