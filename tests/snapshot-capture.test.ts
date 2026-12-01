import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, devices, type Browser, type BrowserContext, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildBookmarklet } from "../scripts/capture/bookmarklet";
import { importBundle, loadManifest, verifySnapshot } from "@/agents/website-auditor/snapshot";
import { makePki, type TestPki } from "./helpers/egress";

/**
 * Le script de capture (bookmarklet Chrome Android) est exécuté ici dans Chromium en émulation Pixel 7, lancé comme le fait la barre d'adresse
 * (navigation du navigateur vers `javascript:…`), sur un faux site HTTPS LOCAL. Aucune requête ne part vers une entreprise réelle.
 */
const SOURCE = readFileSync(join(process.cwd(), "scripts/capture/rfc-capture.js"), "utf8");
const HOME = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Poulet braisé é à ü 🍗</title></head><body>${"<p>ligne accentuée éèà — 🍗</p>".repeat(6000)}</body></html>`;
const ROBOTS = "User-agent: *\nDisallow: /admin\n";

let pki: TestPki;
let server: Server;
let browser: Browser;
let origin = "";
let seen: { url: string; cookie?: string | undefined; ua?: string | undefined }[] = [];
let ctx: BrowserContext;
let page: Page;

beforeAll(async () => {
  pki = makePki();
  server = createServer(pki.good, (q, s) => {
    seen.push({ url: q.url ?? "", cookie: q.headers.cookie, ua: q.headers["user-agent"] });
    const robots = q.url === "/robots.txt";
    s.writeHead(200, { "content-type": robots ? "text/plain; charset=utf-8" : "text/html; charset=utf-8", ...(robots ? {} : { "x-robots-tag": "all" }) });
    s.end(robots ? ROBOTS : HOME);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `https://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch({ args: ["--no-proxy-server"] });
}, 60_000);
afterAll(async () => {
  await browser.close();
  server.close();
  pki.cleanup();
});
beforeEach(async () => {
  seen = [];
  ctx = await browser.newContext({ ...devices["Pixel 7"], ignoreHTTPSErrors: true });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await ctx.addCookies([{ name: "session", value: "secret", url: origin }]);
  page = await ctx.newPage();
  await page.goto(`${origin}/`);
  seen = []; // la navigation initiale (la page que l'utilisateur ouvre) n'est pas une requête du script
});

/** Lance le script comme la barre d'adresse : navigation du NAVIGATEUR vers `javascript:…` (et non un script de la page). */
async function runBookmarklet(o: string = origin): Promise<void> {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Page.navigate", { url: buildBookmarklet(SOURCE, { origin: o }) });
}
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "capture-")); dirs.push(d); return d; };
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("bookmarklet de capture (Chrome Android émulé)", () => {
  it("n'est qu'UNE ligne, sans « % » ni « # », et le format est valide", () => {
    const b = buildBookmarklet(SOURCE);
    expect(b.startsWith("javascript:")).toBe(true);
    expect(b).not.toMatch(/[\n%#]/);
    expect(b.length).toBeLessThan(6000);
    expect(b).toContain("https://www.ratomafriedchicken.com");
    // le fichier prêt à copier (ex. depuis GitHub sur le téléphone) est toujours celui du script : régénérer avec `npx tsx scripts/capture/make-bookmarklet.ts`
    expect(readFileSync(join(process.cwd(), "scripts/capture/rfc-capture.bookmarklet.txt"), "utf8").trim()).toBe(b);
  });

  it("« Copier TOUT » produit un fichier d'import accepté tel quel : octets identiques, SHA-256 corrects, robots.txt AVANT la page, sans cookie", async () => {
    await runBookmarklet();
    await page.getByText("Copier TOUT").click();
    await page.getByText(/Copié ✓ tout/).waitFor({ timeout: 20_000 });
    const text = await page.evaluate(() => navigator.clipboard.readText());
    const dir = tmp();
    const r = importBundle(dir, text, { allowedOrigin: origin });
    expect(r.accepted.map((a) => a.file)).toEqual(["robots.txt", "home.html"]);
    expect(readFileSync(join(dir, "raw/robots.txt"), "utf8")).toBe(ROBOTS);
    expect(readFileSync(join(dir, "raw/home.html"), "utf8")).toBe(HOME); // accents et emoji intacts
    const m = loadManifest(dir)!;
    expect(m.entries.find((e) => e.file === "home.html")).toMatchObject({ status: 200, xRobotsTag: "all", contentType: "text/html; charset=utf-8", capturedBy: "user-browser" });
    expect(m.entries[0]!.userAgent).toMatch(/Android/); // capturé par le navigateur du téléphone
    expect(verifySnapshot(dir).ok).toBe(true);
    // exactement deux requêtes, robots.txt d'abord, sans cookie, rien d'autre
    expect(seen.map((s) => s.url)).toEqual(["/robots.txt", "/"]);
    expect(seen.every((s) => s.cookie === undefined)).toBe(true);
  }, 60_000);

  it("les boutons « seulement » produisent chacun un fichier d'import valide (pour les connexions lentes ou les gros fichiers)", async () => {
    await runBookmarklet();
    await page.getByText("Copier seulement /robots.txt").click();
    await page.getByText(/Copié ✓ \/robots\.txt/).waitFor({ timeout: 20_000 });
    const robotsOnly = await page.evaluate(() => navigator.clipboard.readText());
    await page.getByText("Copier seulement /", { exact: true }).click();
    await page.getByText(/Copié ✓ \/ \(/).waitFor({ timeout: 20_000 });
    const homeOnly = await page.evaluate(() => navigator.clipboard.readText());
    const dir = tmp();
    expect(importBundle(dir, robotsOnly, { allowedOrigin: origin }).accepted).toHaveLength(1);
    expect(importBundle(dir, homeOnly, { allowedOrigin: origin }).accepted).toHaveLength(1);
    expect(verifySnapshot(dir)).toMatchObject({ ok: true });
    expect(loadManifest(dir)!.entries).toHaveLength(2);
  }, 60_000);

  it("« Télécharger » donne le même fichier JSON", async () => {
    await runBookmarklet();
    await page.getByText(/Copier TOUT/).waitFor({ timeout: 20_000 });
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByText("Télécharger un fichier .json").click()]);
    const dir = tmp();
    expect(dl.suggestedFilename()).toMatch(/^rfc-snapshot-\d+\.json$/);
    expect(importBundle(dir, readFileSync((await dl.path())!, "utf8"), { allowedOrigin: origin }).accepted).toHaveLength(2);
  }, 60_000);

  it("si le presse-papiers est refusé : zone de texte à copier à la main (jamais d'échec silencieux)", async () => {
    await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("refusé")) }, configurable: true }); });
    await runBookmarklet();
    await page.getByText("Copier TOUT").click();
    const ta = page.locator("#rfc-capture-overlay textarea");
    await ta.waitFor({ timeout: 20_000 });
    const value = await ta.inputValue();
    expect(JSON.parse(value)).toMatchObject({ format: "rfc-snapshot-bundle/1" });
    expect(await page.locator("#rfc-capture-overlay").innerText()).toMatch(/Copie automatique impossible|Copié ✓/);
  }, 60_000);

  it("sur une autre page que celle de RFC : aucune requête, message clair", async () => {
    await runBookmarklet("https://www.ratomafriedchicken.com");
    await page.getByText(/Mauvaise page/).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(2500); // aucune requête ne doit partir, même après le délai de pause
    expect(seen).toEqual([]);
  }, 30_000);

  it("l'overlay est utilisable sur un écran de téléphone (boutons pleine largeur, pas de défilement horizontal)", async () => {
    await runBookmarklet();
    await page.getByText(/Copier TOUT/).waitFor({ timeout: 20_000 });
    const m = await page.evaluate(() => { const o = document.getElementById("rfc-capture-overlay")!; return { sw: o.scrollWidth, cw: o.clientWidth, h: document.querySelector<HTMLButtonElement>("#rfc-capture-overlay button")!.getBoundingClientRect().height }; });
    expect(m.sw).toBeLessThanOrEqual(m.cw);
    expect(m.h).toBeGreaterThanOrEqual(44);
  }, 60_000);
});
