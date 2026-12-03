import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { chromium, devices, type Browser } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { decideDownload } from "@/agents/demo-publisher/download";
import { LocalDemoStore } from "@/agents/website-builder/store";
import { startFixtureServer, type FixtureServer } from "./helpers/builder";
import { rmDir, tmpDemoDir } from "./helpers/builder-db";
import { newTestDb, type TestDb } from "./helpers/db";
import { adminRepo, drainPublisher, enqueuePublish, publisherFor, validatedDemo } from "./helpers/publisher";

/**
 * « Le site fonctionne après extraction » : l'export ZIP d'une démonstration RÉELLE (générée par le Builder, entreprise fictive) est extrait comme le ferait
 * un utilisateur (Python `zipfile`, puis `unzip` s'il existe), puis ouvert dans Chromium SANS serveur (file://) et AVEC un serveur statique local.
 */
let fx: FixtureServer;
let db: TestDb;
let dir: string;
let browser: Browser;
let work: string;
beforeAll(async () => { fx = await startFixtureServer(); browser = await chromium.launch({ args: ["--no-proxy-server"] }); work = mkdtempSync(join(tmpdir(), "publisher-extract-")); }, 60_000);
afterAll(async () => { await fx.close(); await browser.close(); rmSync(work, { recursive: true, force: true }); });
beforeEach(async () => { db = await newTestDb(); dir = tmpDemoDir(); });
afterEach(async () => { await db.close(); rmDir(dir); });

async function exportedZip(name: "restaurant" | "hotel") {
  const d = await validatedDemo(db, fx, dir, name);
  const g = await adminRepo(db).grantShare(d.buildId, { scope: "zip_export", days: 7, note: null });
  if (!g.ok) throw new Error(g.reason);
  await enqueuePublish(db, d.businessId, d.buildId);
  await drainPublisher(db, publisherFor(db, dir));
  const pub = (await adminRepo(db).publications(d.buildId))[0]!;
  const dl = await decideDownload(adminRepo(db), new LocalDemoStore(dir), d.buildId, pub.id);
  if (!dl.ok) throw new Error(dl.reason);
  const file = join(work, `${name}-${Date.now()}.zip`);
  writeFileSync(file, dl.zip);
  return { file, root: dl.filename.replace(/\.zip$/, "") };
}

const walk = (d: string, base = d, out: string[] = []): string[] => {
  for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p, base, out) : out.push(p.slice(base.length + 1)); }
  return out;
};

function staticServer(root: string): Promise<{ server: Server; url: string; hits: string[] }> {
  const hits: string[] = [];
  const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".txt": "text/plain" };
  const server = createServer((q, s) => {
    const rel = decodeURIComponent((q.url ?? "/").split("?")[0]!).replace(/\/$/, "/index.html");
    hits.push(rel);
    const f = join(root, rel);
    if (!f.startsWith(root) || !existsSync(f) || statSync(f).isDirectory()) { s.writeHead(404); return void s.end(); }
    s.writeHead(200, { "content-type": TYPES[extname(f)] ?? "application/octet-stream" });
    s.end(readFileSync(f));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, hits })));
}

/** Parcourt tout le site : chaque lien interne du menu est suivi, la page est stylée, aucune erreur, aucune requête hors du site. */
async function crawl(start: string, allowed: (u: string) => boolean, viewport?: { width: number; height: number }) {
  const ctx = await browser.newContext({ ...(viewport ? { viewport } : devices["Pixel 7"]), javaScriptEnabled: true });
  const page = await ctx.newPage();
  const errors: string[] = [], requests: string[] = [], failed: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => requests.push(r.url()));
  page.on("requestfailed", (r) => failed.push(`${r.url()} ${r.failure()?.errorText}`));
  const visited: { url: string; title: string; styled: boolean; h1: string }[] = [];
  try {
    await page.goto(start);
    const links = await page.$$eval("footer nav a, nav[aria-label] a", (as) => [...new Set((as as HTMLAnchorElement[]).map((a) => a.href))]);
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const href of [start, ...links]) {
      await page.goto(href);
      const info = await page.evaluate(() => ({
        title: document.title,
        // la feuille de style est appliquée (en file:// ses règles sont illisibles par script : on mesure l'effet, la marge par défaut du navigateur est 8 px)
        styled: document.styleSheets.length > 0 && getComputedStyle(document.body).margin === "0px",
        h1: document.querySelector("h1")?.textContent?.trim() ?? "",
      }));
      visited.push({ url: href, ...info });
    }
    // navigation réelle par clic : accueil → première autre page → retour par le logo
    await page.goto(start);
    const nav = page.locator("header nav a").nth(1);
    if (await nav.isVisible()) {
      await nav.click();
      await page.waitForLoadState("load");
      expect(page.url()).not.toBe(start);
      await page.locator("a.brand").first().click();
      await page.waitForLoadState("load");
    }
  } finally {
    await ctx.close();
  }
  expect(requests.every(allowed), requests.filter((u) => !allowed(u)).join(", ")).toBe(true);
  return { visited, errors, failed, requests };
}

describe.each(["restaurant", "hotel"] as const)("site %s : fonctionne après extraction", (name) => {
  it("extraction « comme un utilisateur » : fichiers identiques, sommes de contrôle valides, contenu attendu, rien d'interdit", async () => {
    const { file, root } = await exportedZip(name);
    const out = join(work, `py-${name}`);
    const py = spawnSync("python3", ["-I", "-c", "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;z.extractall(sys.argv[2])", file, out], { encoding: "utf8" });
    expect(py.status, py.stderr).toBe(0);
    const files = walk(join(out, root));
    expect(files).toEqual(expect.arrayContaining(["README.md", "SHA256SUMS.txt", "site-metadata.json", "index.html", "assets/site.css", "assets/site.js", "robots.txt"]));
    expect(files.filter((f) => f.endsWith("/index.html")).length).toBeGreaterThanOrEqual(1); // plusieurs pages
    expect(files.some((f) => /(^|\/)\.env|\.sqlite|\.db$|\.pem$|\.key$|node_modules|\.git/i.test(f))).toBe(false);
    // sommes de contrôle : équivalent de `sha256sum -c SHA256SUMS.txt`
    const sums = readFileSync(join(out, root, "SHA256SUMS.txt"), "utf8").trim().split("\n");
    expect(sums.length).toBe(files.length - 3); // tous les fichiers du site (hors README, sommes, métadonnées)
    for (const line of sums) {
      const [h, p] = line.split("  ") as [string, string];
      expect(createHash("sha256").update(readFileSync(join(out, root, p))).digest("hex"), p).toBe(h);
    }
    if (spawnSync("sha256sum", ["--version"]).status === 0) expect(spawnSync("sha256sum", ["-c", "SHA256SUMS.txt"], { cwd: join(out, root), encoding: "utf8" }).status).toBe(0);
    if (spawnSync("unzip", ["-v"]).status === 0) { const o2 = join(work, `unzip-${name}`); execFileSync("unzip", ["-q", file, "-d", o2]); expect(walk(o2).sort()).toEqual(walk(out).sort()); }
    // version partageable : aucune mention interne
    const all = files.filter((f) => /\.(html|css|js|json|md)$/.test(f)).map((f) => readFileSync(join(out, root, f), "utf8")).join("\n");
    expect(all).not.toMatch(/À confirmer|data-mode="review"|déclaré par l'entreprise/);
    expect(all).toMatch(/data-mode="share"/);
    expect(all).toMatch(/noindex/);
    const meta = JSON.parse(readFileSync(join(out, root, "site-metadata.json"), "utf8"));
    expect(meta.notice).toMatch(/NON OFFICIELLE/);
  }, 120_000);

  it("sans serveur (file://) : toutes les pages s'ouvrent, stylées, sans erreur, sans aucune requête réseau", async () => {
    const { file, root } = await exportedZip(name);
    const out = join(work, `file-${name}`);
    expect(spawnSync("python3", ["-I", "-c", "import sys,zipfile;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", file, out]).status).toBe(0);
    const base = `file://${join(out, root)}`;
    const r = await crawl(`${base}/index.html`, (u) => u.startsWith("file://") || u.startsWith("data:"));
    expect(r.errors).toEqual([]);
    expect(r.failed).toEqual([]);
    expect(r.visited.length).toBeGreaterThanOrEqual(3);
    for (const v of r.visited) { expect(v.title, v.url).not.toBe(""); expect(v.h1, v.url).not.toBe(""); expect(v.styled, `${v.url} non stylée`).toBe(true); }
  }, 120_000);

  it("avec un serveur statique local (python -m http.server) : même résultat, sur mobile et sur ordinateur, aucune requête hors du serveur", async () => {
    const { file, root } = await exportedZip(name);
    const out = join(work, `srv-${name}`);
    expect(spawnSync("python3", ["-I", "-c", "import sys,zipfile;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", file, out]).status).toBe(0);
    const s = await staticServer(join(out, root));
    try {
      for (const vp of [undefined, { width: 1280, height: 800 }]) {
        const r = await crawl(`${s.url}/`, (u) => u.startsWith(s.url), vp);
        expect(r.errors).toEqual([]);
        expect(r.failed).toEqual([]);
        for (const v of r.visited) expect(v.styled, v.url).toBe(true);
      }
      expect(s.hits.some((h) => h.endsWith("/index.html"))).toBe(true);
    } finally {
      s.server.close();
    }
  }, 180_000);
});

describe("formulaire de la démonstration après extraction", () => {
  it("la page contact s'utilise sans connexion : aucune requête n'est émise à l'envoi", async () => {
    const { file, root } = await exportedZip("restaurant");
    const out = join(work, "form");
    expect(spawnSync("python3", ["-I", "-c", "import sys,zipfile;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", file, out]).status).toBe(0);
    const contact = walk(join(out, root)).find((f) => /contact\/index\.html$/.test(f));
    expect(contact, "page contact attendue pour cette entreprise fictive").toBeTruthy();
    const ctx = await browser.newContext(devices["Pixel 7"]);
    const page = await ctx.newPage();
    const reqs: string[] = [];
    page.on("request", (r) => reqs.push(r.url()));
    try {
      await page.goto(`file://${join(out, root, contact!)}`);
      const form = page.locator("form").first();
      expect(await form.count()).toBeGreaterThan(0);
      for (const el of await form.locator("input[required], textarea[required]").all()) {
        const type = (await el.getAttribute("type")) ?? "text";
        await el.fill(type === "email" ? "test@exemple.test" : type === "tel" ? "+224600000000" : "Message de démonstration");
      }
      const before = reqs.length;
      await form.locator("button[type=submit], button:not([type])").first().click();
      await page.waitForTimeout(400);
      expect(reqs.length).toBe(before);
      expect(await page.locator("form [role=status], [role=status]").first().innerText()).toMatch(/démonstration|n'a été envoyé|exemple/i);
    } finally {
      await ctx.close();
    }
  }, 120_000);
});
