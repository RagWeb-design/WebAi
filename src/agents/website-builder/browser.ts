import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Browser, BrowserContext, Page } from "playwright-core"; // types seulement : le module n'est chargé qu'au lancement (absent des fonctions Vercel)
import { launchChromium, openScopedContext, releaseTarget, singleProcessMode } from "@/runners/chromium";
import type { ScreenshotStore } from "../website-auditor/screenshots";
import type { Check } from "./validate";
import type { RenderMode, SiteFile } from "./render";

/**
 * Validation dans un VRAI navigateur (Chromium), sur le site généré servi par un serveur local éphémère (127.0.0.1).
 * Sécurité par construction :
 *  - le serveur local ne sert QUE les fichiers générés (liste fermée), en GET, avec une politique CSP stricte ;
 *  - le navigateur n'a aucun accès réseau : toute requête hors du serveur local est interceptée et refusée (et comptée comme erreur) ;
 *  - seul NOTRE script fixe est exécuté (JavaScript activé pour tester le menu et le formulaire) ; aucun code d'un prospect n'existe dans le site.
 * Vérifie : trois tailles d'écran (mobile, tablette, ordinateur), débordement horizontal, menu, navigation, liens, images, formulaire,
 * erreurs de console, performance mesurée, et produit des captures d'écran.
 */

export const VIEWPORTS = [
  { label: "mobile" as const, width: 390, height: 844, mobile: true },
  { label: "tablet" as const, width: 768, height: 1024, mobile: false },
  { label: "desktop" as const, width: 1280, height: 800, mobile: false },
];
export type ViewportLabel = (typeof VIEWPORTS)[number]["label"];

export interface BrowserShot { viewport: ViewportLabel; mode: RenderMode; path: string }
export interface BrowserMetrics {
  viewport: ViewportLabel;
  page: string;
  domContentLoadedMs: number;
  loadMs: number;
  fcpMs: number | null;
  cls: number;
  requests: number;
  transferredBytes: number;
}
export interface BrowserReport {
  ok: boolean;
  reason: string | null;
  checks: Check[];
  screenshots: BrowserShot[];
  metrics: BrowserMetrics[];
}

export interface SiteBrowser {
  validate(input: { files: SiteFile[]; mode: RenderMode; screenshotKey: string; timeoutMs: number }): Promise<BrowserReport>;
  close(): Promise<void>;
}

/** Remplaçable dans les tests : navigateur absent ou en panne. */
export class DisabledSiteBrowser implements SiteBrowser {
  constructor(private readonly reason = "Validation dans le navigateur désactivée.") {}
  async validate(): Promise<BrowserReport> {
    return { ok: false, reason: this.reason, checks: [], screenshots: [], metrics: [] };
  }
  async close(): Promise<void> {}
}

const CSP = "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' data:; font-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
export const PREVIEW_HEADERS: Record<string, string> = {
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow, noarchive",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "cross-origin",
};

function serve(files: SiteFile[]): Promise<{ server: Server; origin: string; served: Map<string, number>; close: () => Promise<void> }> {
  const map = new Map(files.map((f) => [`/${f.path}`, f]));
  const served = new Map<string, number>();
  const server = createServer((req, res) => {
    const raw = (req.url ?? "/").split("?")[0]!.split("#")[0]!;
    const path = raw.endsWith("/") ? `${raw}index.html` : raw;
    const f = req.method === "GET" || req.method === "HEAD" ? map.get(path) : undefined;
    if (!f) { res.writeHead(404, { "content-type": "text/plain" }); res.end("introuvable"); return; }
    served.set(path, (served.get(path) ?? 0) + 1);
    res.writeHead(200, { "content-type": f.contentType, "content-length": f.content.length, "cache-control": "no-store", ...PREVIEW_HEADERS });
    res.end(req.method === "HEAD" ? undefined : f.content);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({
      server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, served,
      close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
    }));
  });
}

/** Mesures dans la page : script fixe, écrit en JavaScript brut (sérialisé tel quel). */
const MEASURE = `(() => {
  const vw = window.innerWidth, doc = document.documentElement;
  const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  let over = 0; const overList = [];
  for (const el of Array.from(document.body.querySelectorAll('*')).slice(0, 3000)) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.right > vw + 1 && getComputedStyle(el).position !== 'fixed') { over++; if (overList.length < 3) overList.push(el.tagName.toLowerCase() + '.' + (el.className || '')); } }
  const tiny = []; let targets = 0, small = 0;
  for (const el of Array.from(document.querySelectorAll('a[href], button, input, textarea, summary')).slice(0, 300)) {
    if (!visible(el)) continue;
    if (el.tagName === 'A' && getComputedStyle(el).display === 'inline') continue;
    const r = el.getBoundingClientRect(); targets++; if (Math.min(r.width, r.height) < 40) { small++; if (tiny.length < 3) tiny.push((el.textContent || el.tagName).trim().slice(0, 24)); }
  }
  let chars = 0, smallChars = 0; const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n, seen = 0;
  while ((n = walker.nextNode()) && seen < 2000) { seen++; const t = (n.nodeValue || '').trim(); if (t.length < 2) continue; const p = n.parentElement; if (!p || ['SCRIPT','STYLE','NOSCRIPT'].includes(p.tagName) || !visible(p)) continue; chars += t.length; if ((parseFloat(getComputedStyle(p).fontSize) || 16) < 14) smallChars += t.length; }
  const imgs = Array.from(document.images);
  const toggle = document.querySelector('.nav-toggle'); const nav = document.getElementById('menu');
  return {
    scrollWidth: Math.max(doc.scrollWidth, document.body.scrollWidth), clientWidth: doc.clientWidth, overflowing: over, overflowList: overList,
    targets, smallTargets: small, tinyTargets: tiny, chars, smallChars,
    images: imgs.length, brokenImages: imgs.filter((i) => !i.complete || i.naturalWidth === 0).length,
    toggleVisible: toggle ? visible(toggle) : false, navVisible: nav ? visible(nav) : false,
    lang: doc.lang, title: document.title, h1: document.querySelectorAll('h1').length, jsClass: doc.classList.contains('js'),
  };
})()`;

const PERF = `(() => new Promise((resolve) => {
  let cls = 0;
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch (e) {}
  setTimeout(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const fcp = performance.getEntriesByName('first-contentful-paint')[0];
    resolve({ dcl: nav ? nav.domContentLoadedEventEnd : 0, load: nav ? nav.loadEventEnd : 0, fcp: fcp ? fcp.startTime : null, cls });
  }, 250);
}))()`;

interface Measured {
  scrollWidth: number; clientWidth: number; overflowing: number; overflowList: string[]; targets: number; smallTargets: number; tinyTargets: string[]; chars: number; smallChars: number;
  images: number; brokenImages: number; toggleVisible: boolean; navVisible: boolean; lang: string; title: string; h1: number; jsClass: boolean;
}

const SAFE = /^[A-Za-z0-9_-]{1,80}$/;

export class PlaywrightSiteBrowser implements SiteBrowser {
  private browser: Browser | null = null;
  constructor(private readonly store: ScreenshotStore) {}

  private async launch(): Promise<Browser> {
    this.browser ??= await launchChromium(); // chargement différé : playwright-core n'est importé que quand le navigateur est activé
    return this.browser;
  }

  async close(): Promise<void> {
    const b = this.browser;
    this.browser = null;
    if (b) await b.close().catch(() => undefined);
  }

  async validate(input: { files: SiteFile[]; mode: RenderMode; screenshotKey: string; timeoutMs: number }): Promise<BrowserReport> {
    const checks: Check[] = [];
    const add = (id: string, category: Check["category"], status: Check["status"], detail: string, page?: string) => void checks.push({ id, category, status, detail, ...(page ? { page } : {}) });
    const shots: BrowserShot[] = [];
    const metrics: BrowserMetrics[] = [];
    if (!SAFE.test(input.screenshotKey)) return { ok: false, reason: "Clé de capture invalide.", checks, screenshots: shots, metrics };
    let site: Awaited<ReturnType<typeof serve>> | null = null;
    const deadline = Date.now() + input.timeoutMs;
    try {
      const browser = singleProcessMode() ? null : await this.launch(); // mono-processus : un navigateur dédié par format d'écran
      site = await serve(input.files);
      const pagesList = input.files.filter((f) => f.path.endsWith(".html")).map((f) => f.path).sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b)));

      for (const vp of VIEWPORTS) {
        if (Date.now() > deadline) { add(`responsive.${vp.label}`, "responsive", "skipped", "Budget de temps épuisé : vérification non faite."); continue; }
        const scoped = await openScopedContext(browser, {
          viewport: { width: vp.width, height: vp.height }, isMobile: vp.mobile, hasTouch: vp.mobile, deviceScaleFactor: 1, serviceWorkers: "block", acceptDownloads: false, locale: "fr-FR",
        });
        const ctx: BrowserContext = scoped.context;
        const foreign: string[] = [];
        await ctx.route("**/*", (route) => {
          if (route.request().url().startsWith(site!.origin)) return route.continue();
          foreign.push(route.request().url().slice(0, 80));
          return route.abort("blockedbyclient");
        });
        try {
          let overflowPages = 0, brokenImgs = 0, smallTargetPages = 0, smallText = 0, consoleErrors: string[] = [], badStatus: string[] = [];
          for (const path of pagesList) {
            const page: Page = await ctx.newPage();
            page.setDefaultTimeout(5_000); // une interaction impossible est un échec constaté, pas une attente de 30 secondes
            page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(`${path}: ${m.text().slice(0, 100)}`); });
            page.on("pageerror", (e) => consoleErrors.push(`${path}: ${String(e).slice(0, 100)}`));
            page.on("response", (r) => { if (r.url().startsWith(site!.origin) && r.status() >= 400) badStatus.push(`${r.status()} ${new URL(r.url()).pathname}`); });
            let bytes = 0, reqs = 0;
            page.on("requestfinished", async (r) => { reqs++; const s = await r.sizes().catch(() => null); bytes += s ? s.responseBodySize + s.responseHeadersSize : 0; });
            const res = await page.goto(`${site.origin}/${path}`, { waitUntil: "load", timeout: 15_000 });
            if (!res || res.status() !== 200) badStatus.push(`${res?.status() ?? "?"} ${path}`);
            const perf = (await page.evaluate(PERF)) as { dcl: number; load: number; fcp: number | null; cls: number };
            const m = (await page.evaluate(MEASURE)) as Measured;
            if (m.scrollWidth > m.clientWidth + 1 || m.overflowing > 0) { overflowPages++; add(`responsive.overflow.${vp.label}`, "responsive", "fail", `Débordement horizontal (${m.scrollWidth}px pour ${m.clientWidth}px) : ${m.overflowList.join(", ")}.`, path); }
            brokenImgs += m.brokenImages;
            if (vp.mobile && m.smallTargets > 0) { smallTargetPages++; add("responsive.tap-targets", "responsive", "warn", `${m.smallTargets} zone(s) tactile(s) sous 40 px : ${m.tinyTargets.join(", ")}.`, path); }
            if (m.chars > 0 && m.smallChars / m.chars > 0.1) smallText++;
            if (!m.jsClass) add("console.script-ran", "console", "fail", "Le script du site ne s'est pas exécuté.", path);
            if (path === "index.html") metrics.push({ viewport: vp.label, page: path, domContentLoadedMs: Math.round(perf.dcl), loadMs: Math.round(perf.load), fcpMs: perf.fcp === null ? null : Math.round(perf.fcp), cls: Math.round(perf.cls * 1000) / 1000, requests: reqs, transferredBytes: bytes });
            if (perf.cls > 0.1) add("performance.cls", "performance", "warn", `Décalage de mise en page ${perf.cls.toFixed(3)} (> 0,1).`, path);

            try {
            if (path === "index.html") {
              // menu : bouton visible sur mobile, absent sur grand écran ; ouverture et fermeture fonctionnelles
              if (vp.width < 820) {
                add(`navigation.toggle.${vp.label}`, "navigation", m.toggleVisible && !m.navVisible ? "pass" : "fail", m.toggleVisible && !m.navVisible ? "Menu replié avec bouton visible." : "Le menu mobile n'est pas replié ou son bouton est absent.", path);
                if (!m.toggleVisible) throw new Error("bouton de menu invisible");
                await page.click(".nav-toggle");
                const open = await page.evaluate("document.getElementById('menu').classList.contains('open') && document.querySelector('.nav-toggle').getAttribute('aria-expanded') === 'true'");
                add(`navigation.open.${vp.label}`, "navigation", open ? "pass" : "fail", open ? "Le menu s'ouvre (aria-expanded mis à jour)." : "Le menu ne s'ouvre pas.", path);
                await page.keyboard.press("Escape");
                const closed = await page.evaluate("!document.getElementById('menu').classList.contains('open')");
                add(`navigation.close.${vp.label}`, "navigation", closed ? "pass" : "fail", closed ? "Échap referme le menu." : "Échap ne referme pas le menu.", path);
              } else add(`navigation.desktop.${vp.label}`, "navigation", !m.toggleVisible && m.navVisible ? "pass" : "fail", !m.toggleVisible && m.navVisible ? "Menu déployé, sans bouton." : "Le menu n'est pas déployé sur grand écran.", path);
              // navigation réelle : chaque entrée du menu mène à une page qui répond
              if (vp.label === "desktop") {
                const hrefs = (await page.evaluate("Array.from(document.querySelectorAll('#menu a')).map((a) => a.getAttribute('href'))")) as string[];
                let navOk = true;
                for (const h of hrefs) {
                  const p2 = await ctx.newPage();
                  const r2 = await p2.goto(new URL(h, `${site.origin}/index.html`).toString(), { waitUntil: "domcontentloaded", timeout: 10_000 });
                  if (!r2 || r2.status() !== 200 || !(await p2.title())) navOk = false;
                  await releaseTarget(p2);
                }
                add("navigation.links", "navigation", navOk ? "pass" : "fail", navOk ? `${hrefs.length} entrée(s) de menu mènent à une page valide.` : "Une entrée de menu mène à une page absente.", path);
                // navigation au clavier : le premier élément atteint est le lien d'évitement
                await page.keyboard.press("Tab");
                const first = (await page.evaluate("document.activeElement && document.activeElement.className")) as string;
                add("accessibility.keyboard", "accessibility", /skip/.test(first ?? "") ? "pass" : "fail", /skip/.test(first ?? "") ? "Premier arrêt au clavier : lien d'évitement." : "Le lien d'évitement n'est pas le premier élément focalisable.", path);
              }
              // captures d'écran (blocs révélés : script de test, pas de contenu du site)
              await page.evaluate("document.querySelectorAll('.reveal').forEach((e) => e.classList.add('in')); if (document.activeElement) document.activeElement.blur(); window.scrollTo(0, 0)");
              await page.waitForTimeout(650);
              const png = await page.screenshot({ type: "jpeg", quality: 72, fullPage: true });
              const rel = await this.store.save(input.screenshotKey, `${input.mode}-${vp.label}`, png).catch((err) => { throw Object.assign(new Error(`Stockage des captures : ${(err as Error).message}`), { name: "ScreenshotStoreError" }); });
              shots.push({ viewport: vp.label, mode: input.mode, path: rel });
            }
            if (path.endsWith("contact/index.html") && vp.label === "desktop") {
              const before = site.served.size;
              const reqBefore = reqs;
              await page.fill("#f-name", "Visiteur de test");
              await page.fill("#f-contact", "test@example.invalid");
              await page.fill("#f-msg", "Message de démonstration");
              const url = page.url();
              await page.click("form[data-demo] button[type=submit]");
              await page.waitForTimeout(200);
              const text = ((await page.textContent("#form-status")) ?? "").trim();
              const ok = /aucun message n'a été envoyé/.test(text) && page.url() === url && reqs === reqBefore && site.served.size === before;
              add("forms.demo-behaviour", "forms", ok ? "pass" : "fail", ok ? "Le formulaire affiche qu'il est démonstratif et n'émet aucune requête." : "Comportement inattendu du formulaire de démonstration.", path);
            }
            } catch (e) {
              if ((e as Error).name === "ScreenshotStoreError") throw e; // panne d'infrastructure : remontée, pas un défaut du site
              add("navigation.interaction", "navigation", "fail", `Interaction impossible (${vp.label}) : ${(e as Error).message.split("\n")[0]!.slice(0, 120)}`, path);
            }
            await releaseTarget(page);
          }
          if (overflowPages === 0) add(`responsive.${vp.label}`, "responsive", "pass", `Aucun débordement horizontal à ${vp.width} px sur ${pagesList.length} page(s).`);
          if (brokenImgs > 0) add(`images.rendered.${vp.label}`, "images", "fail", `${brokenImgs} image(s) non affichée(s).`);
          else add(`images.rendered.${vp.label}`, "images", "pass", "Toutes les images s'affichent (ou aucune image).");
          if (smallText > 0) add(`responsive.text-size.${vp.label}`, "responsive", "warn", `${smallText} page(s) avec plus de 10 % de texte sous 14 px.`);
          if (smallTargetPages === 0 && vp.mobile) add("responsive.tap-targets", "responsive", "pass", "Zones tactiles d'au moins 40 px.");
          add(`console.errors.${vp.label}`, "console", consoleErrors.length === 0 ? "pass" : "fail", consoleErrors.length === 0 ? "Aucune erreur de console ni de script." : `${consoleErrors.length} erreur(s) : ${consoleErrors.slice(0, 2).join(" ; ")}`);
          add(`navigation.responses.${vp.label}`, "navigation", badStatus.length === 0 ? "pass" : "fail", badStatus.length === 0 ? "Toutes les ressources répondent." : `Réponses en erreur : ${[...new Set(badStatus)].slice(0, 3).join(", ")}.`);
          add(`security.no-foreign-requests.${vp.label}`, "security", foreign.length === 0 ? "pass" : "fail", foreign.length === 0 ? "Aucune requête vers un serveur tiers." : `Requêtes tierces bloquées : ${foreign.slice(0, 2).join(", ")}.`);
        } finally {
          await scoped.release();
        }
      }
      const home = metrics.filter((m) => m.viewport === "desktop")[0];
      if (home) {
        add("performance.load", "performance", home.loadMs <= 2500 ? "pass" : "warn", `Chargement de l'accueil : ${home.loadMs} ms (serveur local).`, "index.html");
        add("performance.weight", "performance", home.transferredBytes <= 150_000 ? "pass" : "warn", `Poids de l'accueil : ${home.transferredBytes} octets pour ${home.requests} requête(s).`, "index.html");
      }
      return { ok: true, reason: null, checks, screenshots: shots, metrics };
    } catch (e) {
      return { ok: false, reason: `Navigateur indisponible ou en erreur : ${(e as Error).message.slice(0, 800)}`, checks, screenshots: shots, metrics };
    } finally {
      await site?.close().catch(() => undefined);
    }
  }
}
