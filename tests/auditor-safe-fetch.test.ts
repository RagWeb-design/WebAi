import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGzip } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_USER_AGENT, SafeFetcher, mapNetworkError } from "@/agents/website-auditor/safe-fetch";
import { DnsError } from "@/agents/website-auditor/ssrf";
import { startLocalServer, type LocalServer } from "./helpers/local-server";

const HOSTS = ["ok.fixture.test", "redir.fixture.test", "evil.fixture.test", "slow.fixture.test", "big.fixture.test", "bomb.fixture.test", "loop.fixture.test", "gz.fixture.test"];

let srv: LocalServer;
let resolverCalls: string[] = [];
const fetcherFor = (port: number, over: Partial<ConstructorParameters<typeof SafeFetcher>[0]> = {}) =>
  new SafeFetcher({
    userAgent: DEFAULT_USER_AGENT,
    minDelayMs: 0,
    timeoutMs: 3000,
    resolver: async (h) => {
      resolverCalls.push(h);
      return srv.resolver(h);
    },
    policy: { allowPrivateHosts: HOSTS, allowedPorts: [port] },
    ...over,
  });

beforeAll(async () => {
  srv = await startLocalServer((req, res) => {
    const host = (req.headers.host ?? "").split(":")[0];
    const path = req.url ?? "/";
    if (host === "ok.fixture.test") {
      if (path === "/robots.txt") { res.writeHead(404); return void res.end("nope"); }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-seen-ua": String(req.headers["user-agent"]) });
      return void res.end(req.method === "HEAD" ? undefined : "<html><title>Bonjour</title></html>");
    }
    if (host === "gz.fixture.test") {
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      const gz = createGzip();
      gz.pipe(res);
      return void gz.end("<html><body>compressé</body></html>");
    }
    if (host === "redir.fixture.test") {
      if (path === "/") { res.writeHead(301, { location: "/etape2" }); return void res.end(); }
      if (path === "/etape2") { res.writeHead(302, { location: "http://redir.fixture.test:" + srv.port + "/final" }); return void res.end(); }
      res.writeHead(200, { "content-type": "text/html" });
      return void res.end("final");
    }
    if (host === "evil.fixture.test") {
      // redirections hostiles vers des cibles internes
      const target =
        path === "/metadata" ? "http://169.254.169.254/latest/meta-data/"
        : path === "/localhost" ? `http://localhost:${srv.port}/admin`
        : path === "/loopback" ? `http://127.0.0.1:${srv.port}/admin`
        : path === "/decimal" ? `http://2130706433:${srv.port}/admin`
        : path === "/file" ? "file:///etc/passwd"
        : "http://10.0.0.1/";
      res.writeHead(302, { location: target });
      return void res.end();
    }
    if (host === "slow.fixture.test") {
      setTimeout(() => { res.writeHead(200, { "content-type": "text/html" }); res.end("tard"); }, 1500);
      return;
    }
    if (host === "big.fixture.test") {
      res.writeHead(200, { "content-type": "text/html" });
      return void res.end(Buffer.alloc(5_000_000, 0x61));
    }
    if (host === "bomb.fixture.test") {
      // 60 Mo de zéros compressés en quelques dizaines de Ko : bombe de décompression
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      const gz = createGzip();
      gz.pipe(res);
      const chunk = Buffer.alloc(1_000_000);
      for (let i = 0; i < 60; i++) gz.write(chunk);
      return void gz.end();
    }
    if (host === "loop.fixture.test") {
      res.writeHead(302, { location: "/" });
      return void res.end();
    }
    res.writeHead(404);
    res.end();
  });
});
afterAll(async () => srv.close());

describe("SafeFetcher : réponses normales", () => {
  it("récupère une page, mesure les délais et s'identifie honnêtement", async () => {
    const r = await fetcherFor(srv.port).fetch(srv.url("ok.fixture.test"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.status).toBe(200);
    expect(r.body.toString()).toContain("Bonjour");
    expect(r.contentType).toContain("text/html");
    expect(r.timings!.totalMs).toBeGreaterThanOrEqual(r.timings!.ttfbMs);
    expect(r.headers["x-seen-ua"]).toBe(DEFAULT_USER_AGENT);
    expect(r.truncated).toBe(false);
  });

  it("décompresse le gzip", async () => {
    const r = await fetcherFor(srv.port).fetch(srv.url("gz.fixture.test"));
    expect(r.ok && r.body.toString()).toContain("compressé");
  });

  it("n'envoie aucun cookie ni en-tête d'authentification", async () => {
    let seen: Record<string, unknown> = {};
    const s = await startLocalServer((req, res) => { seen = req.headers; res.end("ok"); });
    await fetcherFor(s.port, { policy: { allowPrivateHosts: ["ok.fixture.test"], allowedPorts: [s.port] } }).fetch(s.url("ok.fixture.test"));
    await s.close();
    expect(seen["cookie"]).toBeUndefined();
    expect(seen["authorization"]).toBeUndefined();
  });

  it("répond à HEAD sans corps", async () => {
    const r = await fetcherFor(srv.port).fetch(srv.url("ok.fixture.test"), { method: "HEAD" });
    expect(r.ok && r.body.length).toBe(0);
  });
});

describe("SafeFetcher : redirections", () => {
  it("suit les redirections et enregistre la chaîne", async () => {
    const r = await fetcherFor(srv.port).fetch(srv.url("redir.fixture.test"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.chain.map((h) => h.status)).toEqual([301, 302]);
    expect(r.finalUrl).toContain("/final");
    expect(r.body.toString()).toBe("final");
  });

  it("renvoie la redirection telle quelle quand on ne la suit pas (usage navigateur)", async () => {
    const r = await fetcherFor(srv.port).fetch(srv.url("redir.fixture.test"), { follow: false });
    expect(r.ok && r.status).toBe(301);
    expect(r.ok && r.headers["location"]).toBe("/etape2");
  });

  it("revalide chaque redirection : aucune cible interne n'est jamais contactée", async () => {
    for (const path of ["/metadata", "/localhost", "/loopback", "/decimal", "/file", "/privee"]) {
      const r = await fetcherFor(srv.port).fetch(srv.url("evil.fixture.test", path));
      expect(r.ok, path).toBe(false);
      if (r.ok) continue;
      expect(["blocked_destination", "invalid_url"], `${path} → ${r.kind}`).toContain(r.kind);
      expect(r.chain).toHaveLength(1); // la redirection hostile est notée, la cible n'est pas contactée
    }
  });

  it("refuse une boucle de redirections", async () => {
    const r = await fetcherFor(srv.port, { maxRedirects: 3 }).fetch(srv.url("loop.fixture.test"));
    expect(r).toMatchObject({ ok: false, kind: "too_many_redirects" });
  });
});

describe("SafeFetcher : limites", () => {
  it("coupe au délai maximal", async () => {
    const t0 = Date.now();
    const r = await fetcherFor(srv.port, { timeoutMs: 300 }).fetch(srv.url("slow.fixture.test"));
    expect(r).toMatchObject({ ok: false, kind: "timeout" });
    expect(Date.now() - t0).toBeLessThan(1200);
  });

  it("tronque un corps trop volumineux sans le lire en entier", async () => {
    const r = await fetcherFor(srv.port, { maxBytes: 100_000 }).fetch(srv.url("big.fixture.test"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.truncated).toBe(true);
    expect(r.body.length).toBe(100_000);
  });

  it("résiste à une bombe de décompression (60 Mo décodés plafonnés à 1 Mo)", async () => {
    const t0 = Date.now();
    const r = await fetcherFor(srv.port, { maxBytes: 1_000_000 }).fetch(srv.url("bomb.fixture.test"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.truncated).toBe(true);
    expect(r.body.length).toBe(1_000_000);
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it("impose une pause minimale entre deux requêtes", async () => {
    const f = fetcherFor(srv.port, { minDelayMs: 150 });
    const t0 = Date.now();
    await f.fetch(srv.url("ok.fixture.test"));
    await f.fetch(srv.url("ok.fixture.test"));
    await f.fetch(srv.url("ok.fixture.test"));
    expect(Date.now() - t0).toBeGreaterThanOrEqual(290);
    expect(f.requestCount).toBe(3);
  });
});

describe("SafeFetcher : erreurs réseau", () => {
  it("distingue domaine introuvable et DNS temporairement indisponible", async () => {
    const nf = new SafeFetcher({ userAgent: "t", minDelayMs: 0, resolver: async () => { throw new DnsError("not_found", "x"); } });
    expect(await nf.fetch("https://inexistant.test/")).toMatchObject({ ok: false, kind: "dns_not_found" });
    const tmp = new SafeFetcher({ userAgent: "t", minDelayMs: 0, resolver: async () => { throw new DnsError("temporary", "x"); } });
    expect(await tmp.fetch("https://panne.test/")).toMatchObject({ ok: false, kind: "dns_temporary" });
  });

  it("signale une connexion refusée", async () => {
    const s = await startLocalServer(() => undefined);
    const port = s.port;
    await s.close();
    const r = await fetcherFor(port).fetch(`http://ok.fixture.test:${port}/`);
    expect(r).toMatchObject({ ok: false, kind: "connection_refused" });
  });

  it("refuse une destination interne dès le départ, sans résoudre ni se connecter", async () => {
    resolverCalls = [];
    const f = new SafeFetcher({ userAgent: "t", minDelayMs: 0, resolver: async (h) => { resolverCalls.push(h); return ["127.0.0.1"]; } });
    expect(await f.fetch("http://localhost/")).toMatchObject({ ok: false, kind: "blocked_destination" });
    expect(await f.fetch("http://169.254.169.254/")).toMatchObject({ ok: false, kind: "blocked_destination" });
    expect(await f.fetch("http://pirate.test/")).toMatchObject({ ok: false, kind: "blocked_destination", detail: "blocked_address" });
    expect(f.requestCount).toBe(0); // aucune requête réseau émise
  });

  it("ne résout le nom qu'une fois par saut : la connexion utilise l'adresse validée (pas de DNS rebinding)", async () => {
    resolverCalls = [];
    const r = await fetcherFor(srv.port).fetch(srv.url("ok.fixture.test"));
    expect(r.ok).toBe(true);
    expect(resolverCalls.filter((h) => h === "ok.fixture.test")).toHaveLength(1);
  });

  it("classe les codes d'erreur Node", () => {
    const cases: [string, string][] = [
      ["CERT_HAS_EXPIRED", "ssl_error"], ["DEPTH_ZERO_SELF_SIGNED_CERT", "ssl_error"], ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "ssl_error"],
      ["ERR_TLS_CERT_ALTNAME_INVALID", "ssl_error"], ["SELF_SIGNED_CERT_IN_CHAIN", "ssl_error"],
      ["ENOTFOUND", "dns_not_found"], ["EAI_AGAIN", "dns_temporary"], ["ECONNREFUSED", "connection_refused"],
      ["ECONNRESET", "connection_reset"], ["ETIMEDOUT", "timeout"], ["EWHATEVER", "network_error"],
    ];
    for (const [code, kind] of cases) expect(mapNetworkError(Object.assign(new Error("x"), { code })).kind, code).toBe(kind);
  });
});

describe("SafeFetcher : certificat invalide (serveur HTTPS fictif)", () => {
  let dir = "";
  let tlsServer: LocalServer | null = null;
  let opensslOk = true;
  beforeAll(async () => {
    try {
      dir = mkdtempSync(join(tmpdir(), "auditor-tls-"));
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "1", "-subj", "/CN=autre-nom.test"], { stdio: "ignore" });
      tlsServer = await startLocalServer((_req, res) => res.end("ok"), { tls: { key: readFileSync(join(dir, "k.pem"), "utf8"), cert: readFileSync(join(dir, "c.pem"), "utf8") } });
    } catch {
      opensslOk = false; // openssl absent : le classement des codes est déjà couvert ci-dessus
    }
  });
  afterAll(async () => {
    await tlsServer?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("signale une erreur SSL et ne la contourne jamais", async () => {
    if (!opensslOk || !tlsServer) return;
    const r = await new SafeFetcher({
      userAgent: "t", minDelayMs: 0, timeoutMs: 3000, resolver: async () => ["127.0.0.1"],
      policy: { allowPrivateHosts: ["ssl.fixture.test"], allowedPorts: [tlsServer.port] },
    }).fetch(tlsServer.url("ssl.fixture.test"));
    expect(r).toMatchObject({ ok: false, kind: "ssl_error" });
  });
});
