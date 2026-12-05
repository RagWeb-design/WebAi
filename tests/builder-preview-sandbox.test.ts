import { createServer, type Server } from "node:http";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PREVIEW_HEADERS } from "@/agents/website-builder/browser";
import { inlinePreviewAssets, previewCsp } from "@/agents/website-builder/preview-inline";
import { finalizeConfig, planSite } from "@/agents/website-builder/planner";
import { renderSite, type SiteFile } from "@/agents/website-builder/render";
import { realDossier, startFixtureServer, type FixtureServer } from "./helpers/builder";

/**
 * L'aperçu intégré dans un VRAI Chromium, dans une iframe `sandbox="allow-scripts"` (origine opaque, comme dans l'interface), derrière une
 * authentification HTTP Basic, aux trois formats. Le cas « sous-ressources refusées » reproduit la panne constatée sur Vercel (page sans mise en forme).
 */
const AUTH = "Basic " + Buffer.from("admin:secret").toString("base64");
const ID = "11111111-1111-4111-8111-111111111111";
const WIDTHS = { mobile: 390, tablette: 768, ordinateur: 1280 } as const;
const INK = "rgb(32, 26, 24)"; // .demo-bar { background: var(--ink) } du thème de la démonstration

let fx: FixtureServer;
let browser: Browser;
let files: SiteFile[] = [];

interface Harness { origin: string; assetRequests: string[]; close: () => Promise<void> }
async function harness(mode: "inline" | "raw-blocked"): Promise<Harness> {
  const map = new Map(files.map((f) => [f.path, f]));
  const assetRequests: string[] = [];
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (req.headers.authorization !== AUTH) { res.writeHead(401, { "www-authenticate": 'Basic realm="t"' }); return res.end("401"); }
    if (url.pathname === "/h") {
      const w = Number(url.searchParams.get("w"));
      res.writeHead(200, { "content-type": "text/html" });
      return res.end(`<!doctype html><body style="margin:0"><iframe title="a" sandbox="allow-scripts" src="/p/index.html" style="width:${w}px;height:900px;border:0"></iframe></body>`);
    }
    if (!url.pathname.startsWith("/p/")) { res.writeHead(404); return res.end(); }
    const rel = url.pathname.slice(3) === "" ? "index.html" : url.pathname.slice(3);
    const file = map.get(rel);
    if (!file) { res.writeHead(404); return res.end(); }
    if (rel.startsWith("assets/")) {
      assetRequests.push(rel);
      // « raw-blocked » : les sous-ressources de l'iframe cloisonnée n'aboutissent pas (cas constaté derrière la protection d'accès)
      if (mode === "raw-blocked") { res.writeHead(401); return res.end("401"); }
    }
    let body: Buffer = file.content;
    let csp = PREVIEW_HEADERS["content-security-policy"]!;
    if (mode === "inline" && file.contentType.startsWith("text/html")) {
      const r = await inlinePreviewAssets(file.content.toString("utf8"), rel, async (p) => map.get(p)?.content.toString("utf8") ?? null);
      body = Buffer.from(r.html, "utf8");
      csp = previewCsp(csp, r);
    }
    res.writeHead(200, { ...PREVIEW_HEADERS, "content-security-policy": csp, "content-type": file.contentType });
    res.end(body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { origin: `http://127.0.0.1:${port}`, assetRequests, close: () => new Promise<void>((r) => server.close(() => r())) };
}

async function open(h: Harness, width: number): Promise<{ page: Page; frame: ReturnType<Page["frames"]>[number]; errors: string[]; close: () => Promise<void> }> {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, httpCredentials: { username: "admin", password: "secret" } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 160)); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message.slice(0, 120)}`));
  await page.goto(`${h.origin}/h?w=${width}`);
  await page.waitForFunction(() => document.querySelector("iframe") !== null);
  const frame = page.frames().find((f) => f.url().includes("/p/index.html"))!;
  await frame.waitForLoadState("load");
  return { page, frame, errors, close: () => ctx.close() };
}

beforeAll(async () => {
  fx = await startFixtureServer();
  const d = await realDossier(fx, "restaurant");
  files = renderSite(finalizeConfig(planSite({ dossier: d.dossier, businessName: d.businessName }), ID), "review");
  browser = await chromium.launch();
}, 90_000);
afterAll(async () => { await browser?.close(); await fx?.close(); });

describe("aperçu intégré cloisonné (iframe sandbox=allow-scripts, origine opaque)", () => {
  it("TÉMOIN : sans l'intégration, des sous-ressources refusées donnent une page sans mise en forme ni script", async () => {
    const h = await harness("raw-blocked");
    const s = await open(h, WIDTHS.mobile);
    try {
      expect(await s.frame.evaluate(() => getComputedStyle(document.querySelector(".demo-bar")!).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
      expect(await s.frame.evaluate(() => document.documentElement.classList.contains("js"))).toBe(false);
    } finally { await s.close(); await h.close(); }
  });

  for (const [label, width] of Object.entries(WIDTHS)) {
    it(`${label} (${width} px) : mise en forme appliquée, script exécuté, aucune requête de ressource, aucune erreur CSP ni de console`, async () => {
      const h = await harness("inline");
      const s = await open(h, width);
      try {
        expect(await s.frame.evaluate(() => getComputedStyle(document.querySelector(".demo-bar")!).backgroundColor)).toBe(INK); // CSS réellement appliqué
        expect(await s.frame.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/system-ui|Segoe|Roboto|sans-serif/);
        expect(await s.frame.evaluate(() => document.documentElement.classList.contains("js"))).toBe(true); // script exécuté
        expect(await s.frame.evaluate(() => document.styleSheets.length)).toBeGreaterThan(0);
        expect(h.assetRequests).toEqual([]); // plus aucune sous-ressource à demander
        expect(await s.frame.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true); // pas de débordement
        expect(s.errors).toEqual([]); // aucune violation de la politique CSP ni erreur de script
        // le cloisonnement est intact : origine opaque, pas d'accès au parent
        expect(await s.frame.evaluate(() => window.origin)).toBe("null");
        expect(await s.frame.evaluate(() => { try { return typeof window.parent.document; } catch { return "bloqué"; } })).toBe("bloqué");
      } finally { await s.close(); await h.close(); }
    }, 60_000);
  }

  it("interactions : menu replié sur mobile et tablette (ouverture, Échap), menu déployé sur ordinateur, navigation vers une autre page toujours mise en forme", async () => {
    const h = await harness("inline");
    try {
      for (const width of [WIDTHS.mobile, WIDTHS.tablette]) {
        const s = await open(h, width);
        try {
          const toggle = s.frame.locator(".nav-toggle");
          await toggle.click();
          expect(await toggle.getAttribute("aria-expanded")).toBe("true");
          await s.frame.locator("body").press("Escape");
          expect(await toggle.getAttribute("aria-expanded")).toBe("false");
          expect(s.errors).toEqual([]);
        } finally { await s.close(); }
      }
      const d = await open(h, WIDTHS.ordinateur);
      try {
        expect(await d.frame.locator(".nav-toggle").isVisible()).toBe(false);
        expect(await d.frame.locator("#menu a").first().isVisible()).toBe(true);
        await d.frame.locator('#menu a[href="contact/"]').first().click().catch(async () => { await d.frame.locator('#menu a[href*="contact"]').first().click(); });
        await d.frame.waitForURL(/\/p\/contact\//);
        expect(await d.frame.evaluate(() => getComputedStyle(document.querySelector(".demo-bar")!).backgroundColor)).toBe(INK);
        expect(await d.frame.evaluate(() => document.documentElement.classList.contains("js"))).toBe(true);
        expect(h.assetRequests).toEqual([]);
        expect(d.errors).toEqual([]);
      } finally { await d.close(); }
    } finally { await h.close(); }
  }, 90_000);
});
