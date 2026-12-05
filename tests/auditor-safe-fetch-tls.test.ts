import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SafeFetcher, snapshotTls } from "@/agents/website-auditor/safe-fetch";
import { startLocalServer, type LocalServer } from "./helpers/local-server";

/**
 * Régression (constatée sur Vercel) : `getPeerCertificate()` renvoie null quand le serveur ferme la connexion juste après sa réponse (notre requête
 * envoie `connection: close`) ; la lecture de `valid_to` levait alors une exception non rattrapée et l'audit expirait. Données fictives, serveur local.
 */
const HOST = "tls.fixture.test";
const HTML = "<!doctype html><html lang=\"fr\"><head><title>Test</title></head><body><h1>Bonjour</h1></body></html>";

describe("SafeFetcher : réponse HTTPS compressée, connexion fermée par le serveur", () => {
  let dir = "";
  let server: LocalServer | null = null;
  let ready = false;
  let originalCas: string[] | null = null;
  const supported = typeof (tls as unknown as { setDefaultCACertificates?: unknown }).setDefaultCACertificates === "function";

  beforeAll(async () => {
    if (!supported) return;
    try {
      dir = mkdtempSync(join(tmpdir(), "auditor-tls-ok-"));
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "1", "-subj", `/CN=${HOST}`, "-addext", `subjectAltName=DNS:${HOST}`], { stdio: "ignore" });
      const cert = readFileSync(join(dir, "c.pem"), "utf8");
      const api = tls as unknown as { getCACertificates: (t: string) => string[]; setDefaultCACertificates: (c: string[]) => void };
      originalCas = api.getCACertificates("default");
      api.setDefaultCACertificates([...originalCas, cert]); // le certificat de test est reconnu : la vérification TLS reste active
      server = await startLocalServer((req, res) => {
        const gz = req.url === "/gzip";
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": gz ? "gzip" : "br", connection: "close" });
        res.end(gz ? gzipSync(Buffer.from(HTML)) : brotliCompressSync(Buffer.from(HTML)));
      }, { tls: { key: readFileSync(join(dir, "k.pem"), "utf8"), cert } });
      ready = true;
    } catch {
      ready = false; // openssl absent : le cas est couvert par les tests unitaires de snapshotTls ci-dessous
    }
  });
  afterAll(async () => {
    if (originalCas) (tls as unknown as { setDefaultCACertificates: (c: string[]) => void }).setDefaultCACertificates(originalCas);
    await server?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const fetcher = () => new SafeFetcher({
    userAgent: "t", minDelayMs: 0, timeoutMs: 4000, resolver: async () => ["127.0.0.1"],
    policy: { allowPrivateHosts: [HOST], allowedPorts: [server!.port] },
  });

  it("brotli + connection: close : la réponse est lue, le certificat est signalé, aucune exception non rattrapée", async () => {
    if (!ready || !server) return;
    const uncaught: unknown[] = [];
    const on = (e: unknown) => uncaught.push(e);
    process.on("uncaughtException", on);
    try {
      const r = await fetcher().fetch(server.url(HOST));
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.status).toBe(200);
        expect(r.body.toString("utf8")).toContain("<h1>Bonjour</h1>");
        expect(r.tls?.authorized).toBe(true);
        expect(r.tls?.protocol).toMatch(/^TLSv1\.[23]$/);
        expect(typeof r.tls?.validTo).toBe("string"); // lu quand la connexion était encore vivante
      }
      await new Promise((res) => setTimeout(res, 100));
      expect(uncaught).toEqual([]);
    } finally { process.off("uncaughtException", on); }
  });

  it("gzip + connection: close : même résultat", async () => {
    if (!ready || !server) return;
    const r = await fetcher().fetch(`${server.url(HOST)}gzip`);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.tls?.validTo).toEqual(expect.any(String));
  });
});

describe("snapshotTls", () => {
  it("socket absent, certificat nul (socket détruit), lecture en erreur : jamais d'exception", () => {
    const empty = { protocol: null, authorized: false, validTo: null };
    expect(snapshotTls(null, { tunnel: false })).toEqual(empty);
    expect(snapshotTls(undefined, { tunnel: false })).toEqual(empty);
    expect(snapshotTls({ getProtocol: () => "TLSv1.3", authorized: true, getPeerCertificate: () => null }, { tunnel: false })).toEqual({ protocol: "TLSv1.3", authorized: true, validTo: null });
    expect(snapshotTls({ getPeerCertificate: () => { throw new Error("socket fermé"); } }, { tunnel: false })).toEqual(empty);
  });
  it("certificat présent : date de validité reprise ; en mode proxy, jamais (c'est le certificat du proxy)", () => {
    const sock = { getProtocol: () => "TLSv1.3", authorized: true, getPeerCertificate: () => ({ valid_to: "Dec  1 00:00:00 2027 GMT" }) };
    expect(snapshotTls(sock, { tunnel: false })).toEqual({ protocol: "TLSv1.3", authorized: true, validTo: "Dec  1 00:00:00 2027 GMT" });
    expect(snapshotTls(sock, { tunnel: true }).validTo).toBeNull();
  });
});
