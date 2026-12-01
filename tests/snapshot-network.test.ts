import { readFileSync } from "node:fs";
import net from "node:net";
import dns from "node:dns";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DisabledBrowserAnalyzer } from "@/agents/website-auditor/browser";
import { DEFAULT_USER_AGENT } from "@/agents/website-auditor/safe-fetch";
import { SnapshotFetcher, importBundle, loadManifest } from "@/agents/website-auditor/snapshot";
import { installNetworkGuard, proveNetworkIsolation, type NetworkGuard } from "@/core/network-guard";
import { buildProspectingHandlers } from "@/runners/handlers";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";
import { hashInput } from "@/core/jobs";
import { newTestDb, roleClient } from "./helpers/db";
import { StubBrowser } from "./helpers/builder-db";
import { FAKE_CONTACT, FAKE_HOME, FAKE_MENU, FAKE_ORIGIN, FAKE_ROBOTS, makeBundle } from "./helpers/snapshot";

/**
 * FIL PIÉGÉ : installé AVANT le garde-fou testé, il garantit qu'aucune vraie connexion, résolution DNS, fetch ou datagramme ne part JAMAIS
 * pendant ces tests, même si le garde-fou était défectueux : toute tentative qui lui parvient est consignée dans `escaped` puis refusée.
 * Seules les connexions en boucle locale sont transmises (pour tester le serveur local).
 */
function tripwire() {
  const escaped: string[] = [];
  const undo: (() => void)[] = [];
  const origConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    let a0 = args[0];
    if (Array.isArray(a0)) a0 = a0[0];
    const host = a0 && typeof a0 === "object" ? ((a0 as { host?: string; path?: string }).path ? "unix" : ((a0 as { host?: string }).host ?? "localhost")) : typeof args[1] === "string" ? args[1] : typeof a0 === "string" && !/^\d+$/.test(a0) ? "unix" : "localhost";
    if (host !== "unix" && !/^(localhost|127(\.\d+){3}|::1)$/.test(host)) { escaped.push(`connect ${host}`); throw new Error(`ÉCHAPPÉE (connect ${host})`); }
    return (origConnect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof origConnect;
  undo.push(() => { net.Socket.prototype.connect = origConnect; });
  const d = dns as unknown as Record<string, unknown>, dp = dns.promises as unknown as Record<string, unknown>;
  for (const name of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny", "resolveCname", "resolveMx", "resolveNs", "resolveSrv", "resolveTxt", "reverse"]) {
    for (const host of [d, dp]) {
      const orig = host[name];
      if (typeof orig !== "function") continue;
      host[name] = (h: unknown, ...rest: unknown[]) => {
        if (typeof h === "string" && /^(localhost|127(\.\d+){3}|::1)$/.test(h)) return (orig as (...a: unknown[]) => unknown).call(host, h, ...rest); // boucle locale : transmis
        escaped.push(`dns ${String(h)}`);
        throw new Error(`ÉCHAPPÉE (dns ${String(h)})`);
      };
      undo.push(() => { host[name] = orig; });
    }
  }
  const origFetch = globalThis.fetch;
  globalThis.fetch = ((u: unknown) => { escaped.push(`fetch ${String(u)}`); throw new Error("ÉCHAPPÉE (fetch)"); }) as typeof fetch;
  undo.push(() => { globalThis.fetch = origFetch; });
  return { escaped, restore: () => { for (const u of undo.reverse()) u(); } };
}

let guard: NetworkGuard | null = null;
let wire: ReturnType<typeof tripwire> | null = null;
beforeEach(() => { wire = tripwire(); });
afterEach(() => { guard?.restore(); guard = null; wire?.restore(); wire = null; });

describe("garde-fou réseau", () => {
  it("consigne puis refuse toute connexion, résolution DNS, fetch et datagramme vers l'extérieur", async () => {
    guard = installNetworkGuard();
    expect(() => net.connect({ host: "192.0.2.1", port: 443 })).toThrow(/Accès réseau interdit/);
    expect(() => net.connect(443, "host-externe.example")).toThrow(/Accès réseau interdit/);
    expect(() => dns.lookup("host-externe.example", () => undefined)).toThrow(/Accès réseau interdit/);
    await expect(dns.promises.lookup("example.org")).rejects.toThrow(/Accès réseau interdit/);
    expect(() => dns.resolve4("example.org", () => undefined)).toThrow(/Accès réseau interdit/);
    expect(() => fetch("https://example.org/")).toThrow(/Accès réseau interdit/);
    const dgram = await import("node:dgram");
    const sock = dgram.createSocket("udp4");
    expect(() => sock.send("x", 53, "192.0.2.1")).toThrow(/Accès réseau interdit/);
    sock.close();
    // clients de haut niveau : http, https, tls passent par le même point d'entrée (forme normalisée interne de Node)
    const https = await import("node:https"), http = await import("node:http"), tls = await import("node:tls");
    const attempt = (fn: () => import("node:http").ClientRequest) => new Promise<string>((resolve) => {
      try { const r = fn(); r.on("error", (e) => resolve(e.message)); r.on("response", () => resolve("RÉPONSE")); r.end(); } catch (e) { resolve((e as Error).message); }
    });
    expect(await attempt(() => https.request("https://example.org/"))).toMatch(/Accès réseau interdit/);
    expect(await attempt(() => http.get("http://192.0.2.1/"))).toMatch(/Accès réseau interdit/);
    expect(() => tls.connect({ host: "192.0.2.1", port: 443 })).toThrow(/Accès réseau interdit/);
    expect(guard.blocked.length).toBeGreaterThanOrEqual(10);
    expect(guard.blocked.join(" ")).toMatch(/192\.0\.2\.1/);
    expect(wire!.escaped).toEqual([]); // rien n'a atteint le fil piégé : le garde-fou a tout arrêté en amont
  });

  it("la boucle locale reste utilisable (serveur local de validation du Builder) et le garde-fou se retire proprement", async () => {
    const before = { connect: net.Socket.prototype.connect, lookup: dns.lookup, fetch: globalThis.fetch };
    guard = installNetworkGuard();
    const server = net.createServer((s) => s.end("ok")).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as net.AddressInfo).port;
    const got = await new Promise<string>((resolve, reject) => {
      const c = net.connect(port, "127.0.0.1");
      let data = "";
      c.on("data", (d) => (data += d)).on("end", () => resolve(data)).on("error", reject);
    });
    server.close();
    expect(got).toBe("ok");
    expect(guard.blocked).toEqual([]);
    expect(guard.allowedLocal).toBeGreaterThan(0);
    guard.restore();
    guard = null;
    expect(net.Socket.prototype.connect).toBe(before.connect);
    expect(dns.lookup).toBe(before.lookup);
    expect(globalThis.fetch).toBe(before.fetch);
  });
});

describe("preuve d'absence de réseau", () => {
  it("n'établit l'isolement QUE si seule l'interface « lo » existe sans route ; sinon aucune tentative n'est faite", async () => {
    const dev = readFileSync("/proc/net/dev", "utf8").split("\n").slice(2).map((l) => l.split(":")[0]!.trim()).filter((n) => n !== "");
    const routes = readFileSync("/proc/net/route", "utf8").split("\n").filter((l) => l.trim() !== "").length - 1;
    const proof = await proveNetworkIsolation();
    expect(proof.interfaces).toEqual(dev);
    if (dev.some((n) => n !== "lo") || routes > 0) {
      expect(proof.isolated).toBe(false);
      expect(proof.connectAttempt).toBeNull(); // rien n'est tenté hors d'un espace isolé
      expect(proof.dnsAttempt).toBeNull();
      expect(proof.reasons.length).toBeGreaterThan(0);
    } else {
      expect(proof.isolated).toBe(true);
      expect(proof.connectAttempt!.code).toMatch(/ENETUNREACH|EHOSTUNREACH|EADDRNOTAVAIL/);
      expect(proof.dnsAttempt!.name).toBe("proof.invalid");
    }
  });
});

describe("pipeline complet sur un instantané, sous garde-fou : aucune tentative réseau", () => {
  let dir = "";
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "snapshot-pipe-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("Prospector → Auditor → Research → Builder : tout fonctionne sur le contenu importé, 0 tentative bloquée, provenance vérifiable", async () => {
    importBundle(dir, makeBundle([{ path: "/robots.txt", body: FAKE_ROBOTS }, { path: "/", body: FAKE_HOME }, { path: "/contact", body: FAKE_CONTACT }, { path: "/menu", body: FAKE_MENU }]), { allowedOrigin: FAKE_ORIGIN });
    const db = await newTestDb();
    const prospecting = roleClient(db, "app_prospecting");
    const env = startProspectingRunner({ AUDITOR_PSI_ENABLED: "false", AUDITOR_BROWSER_ENABLED: "false", RESEARCH_PROVIDERS: "internal,website", PROSPECTOR_PROVIDER: "fixture", AUDITOR_FRESHNESS_HOURS: "0", AUDITOR_MAX_PAGES: "8", RESEARCH_MAX_PAGES: "8" }).env;
    const demoDir = mkdtempSync(join(tmpdir(), "snapshot-demo-"));
    const fetchers: SnapshotFetcher[] = [];
    guard = installNetworkGuard();
    const { handlers, close } = buildProspectingHandlers({
      db: prospecting, env, minDelayMs: 0, demoDir, browser: new DisabledBrowserAnalyzer(), siteBrowser: new StubBrowser(),
      fetcherFactory: () => { const f = new SnapshotFetcher(dir, { userAgent: DEFAULT_USER_AGENT }); fetchers.push(f); return f; },
    });
    try {
      const businessId = (await db.query<{ id: string }>(
        "insert into agency.businesses (source, source_id, name, normalized_name, city, country_code, sector, sector_confidence, website_url, website_domain, status) values ('manual', 'manual-x', 'Chez Fictif', 'chez fictif', 'Conakry', 'GN', 'restaurant', 0.9, $1, 'www.chez-fictif.test', 'detected') returning id", [`${FAKE_ORIGIN}/`])).rows[0]!.id;
      const enqueue = (step: string, payload: Record<string, unknown>) =>
        db.query("select agency.enqueue_job($1, $2::uuid, null, $3::jsonb, $4, $5)", [step, businessId, JSON.stringify({ businessId, ...payload }), `k-${step}`, hashInput({ step })]);
      const run = async (step: "audit" | "research" | "build_demo") => (await processNextJob({ db: prospecting, handlers: { [step]: handlers[step]! }, allowedSteps: [step], workerId: "t" }))?.outcome;

      await enqueue("audit", { force: true });
      expect(await run("audit")).toBe("done");
      const a = (await db.query<{ tech: { snapshot: { files: { sha256: string }[] }; limitations: string[] }; https: boolean | null; classification: string }>("select tech, https, classification from agency.audits where business_id = $1", [businessId])).rows[0]!;
      expect(a.https).toBeNull(); // jamais « vrai » sans l'avoir observé
      expect(a.tech.limitations.join(" ")).toMatch(/MODE INSTANTANÉ LOCAL/);
      expect(["EXCELLENT", "GOOD"]).not.toContain(a.classification);

      await db.query("delete from agency.jobs where step = 'research' and status = 'queued'"); // base de test jetable
      await enqueue("research", {});
      expect(await run("research")).toBe("done");
      const d = (await db.query<{ id: string; dossier: { sources: { ref: string; contentSha256: string | null; status: string; note: string | null }[]; research: { limitations: string[] } } }>("select id, dossier from agency.research_dossiers where business_id = $1", [businessId])).rows[0]!;
      const shas = new Set(loadManifest(dir)!.entries.map((e) => e.sha256));
      const web = d.dossier.sources.filter((s) => s.status === "ok" && s.contentSha256);
      expect(web.length).toBe(3); // accueil, contact, menu (la page « à propos » n'est pas importée)
      for (const s of web) { expect(shas.has(s.contentSha256!)).toBe(true); expect(s.note).toMatch(/Instantané local : raw\//); }
      expect(d.dossier.research.limitations.join(" ")).toMatch(/MODE INSTANTANÉ LOCAL/);

      await db.query("delete from agency.jobs where step = 'build_demo' and status = 'queued'");
      await enqueue("build_demo", { dossierId: d.id });
      expect(await run("build_demo")).toBe("done");
      const b = (await db.query<{ verdict: string; config: unknown }>("select verdict, config from agency.site_builds where business_id = $1", [businessId])).rows[0]!;
      expect(["passed", "passed_with_warnings", "partial"]).toContain(b.verdict);
      expect(JSON.stringify(b.config)).toContain("Chez Fictif");

      // preuve finale : aucune tentative réseau, et rien d'autre que l'origine importée n'a été demandé
      expect(guard.blocked).toEqual([]);
      const asked = new Set(fetchers.flatMap((f) => f.requested));
      expect(asked.size).toBeGreaterThan(0);
      expect([...asked].every((u) => u.startsWith(`${FAKE_ORIGIN}/`))).toBe(true);
      const side = (await db.query<{ n: string }>("select (select count(*) from agency.deployments) + (select count(*) from agency.messages) + (select count(*) from agency.payments) + (select count(*) from agency.deals) n")).rows[0]!.n;
      expect(Number(side)).toBe(0); // aucun déploiement, message, paiement ni accord
    } finally {
      await close();
      rmSync(demoDir, { recursive: true, force: true });
      await db.close();
    }
  }, 120_000);
});
