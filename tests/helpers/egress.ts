import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, connect as netConnect, type AddressInfo, type Server as NetServer, type Socket } from "node:net";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

/** Certificats JETABLES de test (openssl) : une autorité de confiance, une feuille valide, une feuille d'une autre autorité. */
export interface TestPki {
  dir: string;
  caPem: string;
  good: { key: string; cert: string };
  untrusted: { key: string; cert: string };
  cleanup(): void;
}

export function makePki(): TestPki {
  const dir = mkdtempSync(join(tmpdir(), "egress-pki-"));
  const sh = (args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  const ca = (name: string) => {
    sh(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", `${name}.key`, "-out", `${name}.pem`, "-subj", `/CN=Test ${name}`, "-days", "2", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign"]);
  };
  const leaf = (name: string, issuer: string, sans: string) => {
    writeFileSync(join(dir, `${name}.ext`), `subjectAltName=${sans}\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n`);
    sh(["req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${name}.key`, "-out", `${name}.csr`, "-subj", "/CN=leaf"]);
    sh(["x509", "-req", "-in", `${name}.csr`, "-CA", `${issuer}.pem`, "-CAkey", `${issuer}.key`, "-CAcreateserial", "-out", `${name}.pem`, "-days", "2", "-extfile", `${name}.ext`]);
  };
  ca("goodca");
  ca("badca");
  leaf("good", "goodca", "DNS:allowed.test,DNS:www.allowed.test,DNS:untrusted-name.test");
  leaf("untrusted", "badca", "DNS:untrusted.test");
  const read = (f: string) => readFileSync(join(dir, f), "utf8");
  return {
    dir, caPem: read("goodca.pem"), good: { key: read("good.key"), cert: read("good.pem") }, untrusted: { key: read("untrusted.key"), cert: read("untrusted.pem") },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export interface Origin {
  server: HttpsServer;
  port: number;
  requests: { host: string; url: string; headers: Record<string, string | string[] | undefined> }[];
  /** Plus grand nombre de requêtes traitées en même temps. */
  stats: { inFlight: number; maxInFlight: number };
  close(): Promise<void>;
}

const HOME = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Site autorisé de test</title><meta name="description" content="Site de démonstration servi derrière un proxy de test."><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><header><nav><a href="/">Accueil</a> <a href="/contact">Contact</a></nav></header><main><h1>Site autorisé</h1><p>Texte de présentation du site de test pour le mode proxy.</p><img src="https://cdn.evil.test/x.png" alt="x"><link rel="stylesheet" href="https://cdn.evil.test/a.css"></main></body></html>`;

export function startOrigin(tls: { key: string; cert: string }): Promise<Origin> {
  const requests: Origin["requests"] = [];
  const stats = { inFlight: 0, maxInFlight: 0 };
  const server = createHttpsServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    stats.inFlight++;
    stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
    res.on("close", () => { stats.inFlight--; });
    requests.push({ host: String(req.headers.host), url: req.url ?? "", headers: req.headers });
    const path = (req.url ?? "/").split("?")[0]!;
    const html = (b: string, status = 200) => { res.writeHead(status, { "content-type": "text/html; charset=utf-8" }); res.end(b); };
    switch (path) {
      case "/": return html(HOME);
      case "/contact": return html(HOME.replace("Site autorisé</h1>", "Contact</h1>"));
      case "/robots.txt": res.writeHead(200, { "content-type": "text/plain" }); return void res.end("User-agent: *\nAllow: /\n");
      case "/redirect-other": res.writeHead(302, { location: "https://evil.test/" }); return void res.end();
      case "/redirect-private": res.writeHead(302, { location: "https://10.0.0.1/admin" }); return void res.end();
      case "/redirect-metadata": res.writeHead(302, { location: "https://169.254.169.254/latest/meta-data/" }); return void res.end();
      case "/redirect-http": res.writeHead(302, { location: "http://allowed.test/" }); return void res.end();
      case "/redirect-www": res.writeHead(302, { location: "https://www.allowed.test/" }); return void res.end();
      case "/redirect-loop": res.writeHead(302, { location: "/redirect-loop" }); return void res.end();
      case "/headers": res.writeHead(200, { "content-type": "application/json" }); return void res.end(JSON.stringify(req.headers));
      case "/big": res.writeHead(200, { "content-type": "text/html" }); return void res.end(Buffer.alloc(8_000_000, 97));
      case "/bomb": res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }); return void res.end(gzipSync(Buffer.alloc(60_000_000, 97)));
      case "/wait": return void setTimeout(() => html("ok"), 250);
      case "/slow": return void setTimeout(() => html("lent"), 3000);
      default: return html("introuvable", 404);
    }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as AddressInfo).port, requests, stats, close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }) })));
}

export type Behavior =
  | { type: "tunnel"; port: number; delayMs?: number }
  | { type: "status"; code: number; text?: string }
  | { type: "hang" }
  | { type: "garbage" }
  | { type: "close" }
  | { type: "leak"; port: number }
  | { type: "bigheaders" };

export interface FakeProxy {
  port: number;
  url: string;
  /** Autorités reçues dans les demandes CONNECT. */
  connects: string[];
  /** Nombre de connexions TCP reçues (zéro = le client n'a même pas contacté le proxy). */
  connections: number;
  maxOpen: number;
  open: number;
  /** Données reçues par le proxy après la demande CONNECT, dans un tunnel refusé (doit rester vide). */
  rule: (host: string) => Behavior;
  /** Remet à zéro les compteurs (pas les connexions ouvertes). */
  reset(): void;
  close(): Promise<void>;
}

export function startFakeProxy(rule: (host: string) => Behavior): Promise<FakeProxy> {
  const state = { connects: [] as string[], connections: 0, open: 0, maxOpen: 0 };
  const sockets = new Set<Socket>();
  const server: NetServer = createNetServer((client) => {
    state.connections++;
    state.open++;
    state.maxOpen = Math.max(state.maxOpen, state.open);
    sockets.add(client);
    client.on("close", () => { state.open--; sockets.delete(client); });
    client.on("error", () => undefined);
    let buf = "";
    const onData = (d: Buffer) => {
      buf += d.toString("latin1");
      const end = buf.indexOf("\r\n\r\n");
      if (end === -1) return;
      client.removeListener("data", onData);
      const m = /^CONNECT ([^ ]+) HTTP\/1\.1/.exec(buf);
      if (!m) { client.end("HTTP/1.1 400 Bad Request\r\n\r\n"); return; }
      const authority = m[1]!;
      state.connects.push(authority);
      const host = authority.replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
      const b = (proxy.rule)(host);
      switch (b.type) {
        case "status": client.end(`HTTP/1.1 ${b.code} ${b.text ?? "x"}\r\nContent-Length: 0\r\n\r\n`); return;
        case "hang": return;
        case "garbage": client.end("\u0000\u0001garbage\r\n\r\n"); return;
        case "close": client.destroy(); return;
        case "bigheaders": client.write(`HTTP/1.1 200 OK\r\n${"X-Pad: " + "a".repeat(9000)}\r\n\r\n`); return;
        case "leak": case "tunnel": {
          const upstream = netConnect({ host: "127.0.0.1", port: b.port });
          sockets.add(upstream);
          upstream.on("error", () => client.destroy());
          upstream.on("close", () => { sockets.delete(upstream); client.destroy(); }); // un vrai proxy ferme les deux côtés
          const go = () => {
            client.write(`HTTP/1.1 200 Connection Established\r\n\r\n${b.type === "leak" ? "SURPRISE" : ""}`);
            client.pipe(upstream);
            upstream.pipe(client);
          };
          if (b.type === "tunnel" && b.delayMs) setTimeout(go, b.delayMs); else go();
          client.on("close", () => upstream.destroy());
          return;
        }
      }
    };
    client.on("data", onData);
  });
  const proxy: FakeProxy = {
    port: 0, url: "", connects: state.connects, get connections() { return state.connections; }, get maxOpen() { return state.maxOpen; }, get open() { return state.open; },
    rule, reset: () => { state.connections = 0; state.maxOpen = state.open; state.connects.length = 0; },
    close: () => new Promise<void>((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
  } as FakeProxy;
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    proxy.port = (server.address() as AddressInfo).port;
    proxy.url = `http://127.0.0.1:${proxy.port}`;
    resolve(proxy);
  }));
}
