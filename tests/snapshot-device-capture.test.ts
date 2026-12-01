import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpsServer, type Server } from "node:https";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, devices, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { importBundle, loadManifest, verifySnapshot } from "@/agents/website-auditor/snapshot";

/**
 * Script de capture pour téléphone (Termux, Python standard) exécuté ICI contre un faux site HTTPS LOCAL : aucune requête vers une entreprise réelle.
 * La page locale qu'il sert est ensuite ouverte dans Chromium en émulation Pixel 7 (téléchargement et copie).
 */
const SCRIPT = readFileSync(join(process.cwd(), "scripts/capture/rfc-capture.py"), "utf8");
const HOME = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Poulet braisé é à ü 🍗</title></head><body>${"<p>ligne accentuée éèà — 🍗</p>".repeat(8000)}</body></html>\r\n`;
const ROBOTS = "User-agent: *\r\nDisallow: /admin\r\n"; // CRLF volontaire : les octets bruts doivent rester intacts

let work = "";
let cert = "";
let site: Server;
let other: Server;
let origin = "";
let otherHits = 0;
let mode: "normal" | "home404" | "redirect-other" | "gzip" = "normal";
let seen: { url: string; cookie?: string | undefined; ua?: string | undefined; accept?: string | undefined }[] = [];
let browser: Browser;
const children: ChildProcess[] = [];

const freePort = () => new Promise<number>((resolve) => { const s = createNetServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "device-capture-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(work, "k.pem"), "-out", join(work, "c.pem"), "-subj", "/CN=localhost", "-days", "2", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"], { stdio: "pipe" });
  cert = join(work, "c.pem");
  const tls = { key: readFileSync(join(work, "k.pem")), cert: readFileSync(cert) };
  other = createHttpsServer(tls, (_q, s) => { otherHits++; s.end("autre"); });
  const otherPort = await listen(other);
  site = createHttpsServer(tls, (q, s) => {
    seen.push({ url: q.url ?? "", cookie: q.headers.cookie, ua: q.headers["user-agent"], accept: q.headers["accept-encoding"] as string | undefined });
    if (q.url === "/robots.txt") { s.writeHead(200, { "content-type": "text/plain" }); return void s.end(ROBOTS); }
    if (mode === "redirect-other") { s.writeHead(302, { location: `https://127.0.0.1:${otherPort}/` }); return void s.end(); }
    if (mode === "home404") { s.writeHead(404, { "content-type": "text/html" }); return void s.end("<h1>Introuvable</h1>"); }
    if (mode === "gzip") { s.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }); return void s.end(Buffer.from([0x1f, 0x8b])); }
    s.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-robots-tag": "all", "set-cookie": "a=b" });
    s.end(HOME);
  });
  origin = `https://127.0.0.1:${await listen(site)}`;
  writeFileSync(join(work, "capture.py"), SCRIPT.replace('ORIGIN = "https://www.ratomafriedchicken.com"', `ORIGIN = "${origin}"`));
  browser = await chromium.launch({ args: ["--no-proxy-server"] });
}, 60_000);
afterAll(async () => {
  children.forEach((c) => c.kill());
  await browser.close();
  site.close();
  other.close();
  rmSync(work, { recursive: true, force: true });
});

const env = () => ({ ...process.env, SSL_CERT_FILE: cert, HTTPS_PROXY: "http://127.0.0.1:9", https_proxy: "http://127.0.0.1:9" }); // un proxy hostile éventuel doit être ignoré
/** Asynchrone : le faux site tourne dans CE processus, qui ne doit pas être bloqué pendant l'exécution du script. */
const runPy = (file: string, args: string[]) => new Promise<{ status: number | null; stdout: string }>((resolve) => {
  const c = spawn("python3", [file, ...args], { env: env() });
  let stdout = "";
  c.stdout.on("data", (d) => { stdout += d; });
  const t = setTimeout(() => c.kill(), 60_000);
  c.on("close", (status) => { clearTimeout(t); resolve({ status, stdout }); });
});
const runOnce = (dir: string) => { seen = []; return runPy(join(work, "capture.py"), ["--no-serve", "--out", dir]); };
const jsonIn = (dir: string) => readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith(".json"))!), "utf8");
const tmp = () => mkdtempSync(join(work, "out-"));

describe("script de capture pour téléphone (Python)", () => {
  it("le fichier est un « rfc-snapshot-bundle/1 » accepté tel quel : octets bruts (CRLF, accents, emoji), SHA-256, statut, en-têtes, auteur", async () => {
    mode = "normal";
    const dir = tmp();
    const r = await runOnce(dir);
    expect(r.status).toBe(0);
    const text = jsonIn(dir);
    const raw = JSON.parse(text);
    expect(raw.format).toBe("rfc-snapshot-bundle/1");
    expect(Object.keys(raw.items[0]).sort()).toEqual(["bytes", "capturedAt", "capturedBy", "contentType", "data", "encoding", "finalUrl", "redirected", "requestedUrl", "sha256", "status", "userAgent", "xRobotsTag"]);
    const snap = tmp();
    const res = importBundle(snap, text, { allowedOrigin: origin });
    expect(res.accepted.map((a) => a.file)).toEqual(["robots.txt", "home.html"]);
    expect(readFileSync(join(snap, "raw/robots.txt"), "utf8")).toBe(ROBOTS);
    expect(readFileSync(join(snap, "raw/home.html"), "utf8")).toBe(HOME);
    const m = loadManifest(snap)!;
    expect(m.entries.find((e) => e.file === "home.html")).toMatchObject({ status: 200, xRobotsTag: "all", contentType: "text/html; charset=utf-8", capturedBy: "user-device-script", redirected: false });
    expect(m.entries[0]!.userAgent).toMatch(/^RFCSnapshotCapture\/1/);
    expect(verifySnapshot(snap).ok).toBe(true);
  }, 90_000);

  it("deux requêtes seulement, robots.txt d'abord, sans cookie, Accept-Encoding: identity (octets non compressés), avec un agent explicite ; le proxy de l'environnement est ignoré", async () => {
    mode = "normal";
    await runOnce(tmp());
    expect(seen.map((s) => s.url)).toEqual(["/robots.txt", "/"]);
    expect(seen.every((s) => s.cookie === undefined && s.accept === "identity" && /^RFCSnapshotCapture\/1/.test(s.ua ?? ""))).toBe(true);
  }, 90_000);

  it("une redirection vers un autre domaine est REFUSÉE : l'autre domaine n'est jamais contacté, la page est signalée en échec, robots.txt reste capturé", async () => {
    mode = "redirect-other";
    otherHits = 0;
    const dir = tmp();
    const r = await runOnce(dir);
    expect(r.stdout).toMatch(/ECHEC \/ : .*REFUSEE/);
    expect(otherHits).toBe(0);
    expect(JSON.parse(jsonIn(dir)).items.map((i: { requestedUrl: string }) => i.requestedUrl)).toEqual([`${origin}/robots.txt`]);
  }, 90_000);

  it("un 404 réel est conservé tel quel (statut 404) ; un contenu encodé non pris en charge est refusé, jamais enregistré à tort", async () => {
    mode = "home404";
    const dir = tmp();
    await runOnce(dir);
    const items = JSON.parse(jsonIn(dir)).items;
    expect(items.map((i: { status: number }) => i.status)).toEqual([200, 404]);
    mode = "gzip";
    const r = await runOnce(tmp());
    expect(r.stdout).toMatch(/ECHEC \/ : contenu encode/);
  }, 90_000);

  it("rien n'est écrit si rien n'a pu être capturé (site injoignable) : code de sortie non nul", async () => {
    const dead = SCRIPT.replace('ORIGIN = "https://www.ratomafriedchicken.com"', 'ORIGIN = "https://127.0.0.1:1"');
    writeFileSync(join(work, "dead.py"), dead);
    const dir = tmp();
    const r = await runPy(join(work, "dead.py"), ["--no-serve", "--out", dir]);
    expect(r.status).toBe(1);
    expect(readdirSync(dir)).toEqual([]);
  }, 90_000);

  it("page locale sur téléphone (Pixel 7 émulé) : téléchargement direct du JSON et copie, fichier identique à celui écrit", async () => {
    mode = "normal";
    seen = [];
    const port = await freePort();
    const dir = tmp();
    const child = spawn("python3", [join(work, "capture.py"), "--port", String(port), "--out", dir], { env: env() });
    children.push(child);
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    for (let i = 0; i < 100 && !out.includes(`http://127.0.0.1:${port}/`); i++) await new Promise((r) => setTimeout(r, 200));
    expect(out).toContain(`http://127.0.0.1:${port}/`);
    const ctx = await browser.newContext({ ...devices["Pixel 7"], acceptDownloads: true });
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: `http://127.0.0.1:${port}` });
    const page = await ctx.newPage();
    try {
      await page.goto(`http://127.0.0.1:${port}/`);
      const body = await page.locator("body").innerText();
      expect(body).toMatch(/2 fichier\(s\)/);
      expect(body).toMatch(/HTTP 200/);
      const written = jsonIn(dir);
      const sha = JSON.parse(written).items[1].sha256 as string;
      expect(body).toContain(sha); // les SHA-256 sont affichés à l'écran
      const [dl] = await Promise.all([page.waitForEvent("download"), page.getByText("Télécharger le fichier JSON").click()]);
      expect(dl.suggestedFilename()).toMatch(/^rfc-snapshot-\d+\.json$/);
      expect(readFileSync((await dl.path())!, "utf8")).toBe(written);
      await page.getByText("Copier le fichier JSON").click();
      await page.getByText(/Copié \(/).waitFor({ timeout: 10_000 });
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(written);
      // aucun défilement horizontal sur écran de téléphone ; boutons larges
      const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, h: document.querySelector("a.b")!.getBoundingClientRect().height }));
      expect(m.sw).toBeLessThanOrEqual(m.cw);
      expect(m.h).toBeGreaterThanOrEqual(44);
      expect((await page.request.get(`http://127.0.0.1:${port}/inconnu`)).status()).toBe(404);
    } finally {
      await ctx.close();
      child.kill();
    }
  }, 120_000);

  it("le serveur local n'écoute que la boucle locale (jamais le réseau)", () => {
    expect(SCRIPT).toMatch(/ThreadingHTTPServer\(\("127\.0\.0\.1", port\)/);
    expect(SCRIPT).not.toMatch(/0\.0\.0\.0|ThreadingHTTPServer\(\(""/);
    expect(SCRIPT).toMatch(/ProxyHandler\(\{\}\)/);
    expect(SCRIPT).not.toMatch(/verify\s*=\s*False|CERT_NONE|_create_unverified_context/);
  });
});
