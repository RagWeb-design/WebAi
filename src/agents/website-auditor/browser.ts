import type { Browser, BrowserContext, Route } from "playwright-core"; // types seulement : le module n'est chargé qu'au lancement (absent des fonctions Vercel)
import { launchChromium, openScopedContext, singleProcessMode } from "@/runners/chromium";
import type { BrowserOutcome, BrowserResult, ResourceEntry, ViewportMetrics } from "./capture";
import type { FetchSuccess, SafeFetcher } from "./safe-fetch";
import type { ScreenshotStore } from "./screenshots";
import type { ScreenshotRef } from "./types";

/**
 * Analyse du rendu avec Chromium (Playwright). Sécurité, par construction :
 *  1. Chromium ne fait AUCUNE connexion réseau : chaque requête est interceptée et servie par notre SafeFetcher
 *     (validation SSRF, adresse épinglée, tailles et délais bornés). Un navigateur compromis ou détourné vers une
 *     adresse interne n'atteint rien.
 *  2. JavaScript est DÉSACTIVÉ : aucun code du site audité n'est exécuté. Les scripts de mesure ci-dessous sont les
 *     nôtres. Conséquence assumée : une application entièrement rendue par JavaScript apparaît vide et est signalée
 *     « non évaluable », jamais notée comme mauvaise.
 *  3. Pas de service worker, pas de téléchargement, pas de cookie persistant, un contexte neuf par viewport.
 */

export interface BrowserInput {
  url: string;
  fetcher: SafeFetcher;
  /** Clé de stockage des captures (identifiant de tâche). */
  screenshotKey: string;
  /** Scripts listés dans le HTML : téléchargés (jamais exécutés) pour mesurer le poids réel de la page. */
  scriptUrls: string[];
  timeoutMs: number;
}

export interface BrowserAnalyzer {
  analyze(input: BrowserInput): Promise<BrowserOutcome>;
  close(): Promise<void>;
}

/** Remplaçable dans les tests : simule absence, erreur ou délai. */
export class DisabledBrowserAnalyzer implements BrowserAnalyzer {
  async analyze(): Promise<BrowserOutcome> {
    return { ok: false, reason: "disabled", message: "Analyse du rendu désactivée." };
  }
  async close(): Promise<void> {}
}

const VIEWPORTS = [
  { label: "mobile" as const, width: 375, height: 812, isMobile: true },
  { label: "tablet" as const, width: 768, height: 1024, isMobile: false },
  { label: "desktop" as const, width: 1366, height: 768, isMobile: false },
];

const MAX_SUBRESOURCES = 120;
const MAX_RESOURCE_BYTES = 6_000_000;
const SCREENSHOT_MAX_HEIGHT = 2400;

/** Script de mesure injecté dans la page. Écrit en JavaScript brut (pas de TypeScript) : il est sérialisé tel quel. */
const MEASURE_SCRIPT = `(() => {
  const vw = window.innerWidth, vh = window.innerHeight;
  const doc = document.documentElement, body = document.body;
  const out = {};
  const visible = (el) => { const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return false; const cs = getComputedStyle(el); return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0'; };
  out.scrollWidth = Math.max(doc.scrollWidth, body ? body.scrollWidth : 0);
  out.clientWidth = doc.clientWidth;
  const all = body ? Array.from(body.querySelectorAll('*')).slice(0, 4000) : [];
  let over = 0;
  for (const el of all) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.right > vw + 2 && getComputedStyle(el).position !== 'fixed') over++; }
  out.overflowingElements = over;

  // texte : taille de police pondérée par le nombre de caractères
  const fonts = []; let chars = 0, small = 0;
  if (body) {
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let n; let seen = 0;
    while ((n = walker.nextNode()) && seen < 3000) {
      seen++;
      const t = (n.nodeValue || '').replace(/\\s+/g, ' ').trim();
      if (t.length < 2) continue;
      const p = n.parentElement; if (!p) continue;
      const tag = p.tagName; if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') continue;
      if (!visible(p)) continue;
      const fs = parseFloat(getComputedStyle(p).fontSize) || 16;
      chars += t.length; if (fs < 14) small += t.length; fonts.push([fs, t.length]);
    }
  }
  fonts.sort((a, b) => a[0] - b[0]);
  let acc = 0, median = 16; for (const [fs, len] of fonts) { acc += len; if (acc >= chars / 2) { median = fs; break; } }
  out.text = { chars, smallChars: small, medianFontPx: median };

  // zones tactiles : boutons et liens qui ne sont pas du texte courant
  let total = 0, smallTargets = 0;
  for (const el of Array.from(document.querySelectorAll('button, input:not([type=hidden]), select, textarea, [role=button], a[href]')).slice(0, 400)) {
    if (!visible(el)) continue;
    if (el.tagName === 'A' && getComputedStyle(el).display === 'inline') continue;
    const r = el.getBoundingClientRect(); total++; if (Math.min(r.width, r.height) < 32) smallTargets++;
  }
  out.interactive = { total, small: smallTargets };

  // images
  const imgs = Array.from(document.images).filter(visible);
  const oversized = [];
  let wider = 0;
  for (const im of imgs) {
    const r = im.getBoundingClientRect();
    if (r.right > vw + 2 || r.width > vw + 2) wider++;
    if (im.naturalWidth > 800 && r.width > 0 && im.naturalWidth > 2.5 * r.width && oversized.length < 20) oversized.push({ src: im.currentSrc || im.src, naturalWidth: im.naturalWidth, renderedWidth: Math.round(r.width) });
  }
  out.images = { total: imgs.length, widerThanViewport: wider, oversized };

  // navigation
  const navLinks = Array.from(document.querySelectorAll('nav a[href], header a[href]')).filter((a) => visible(a) && (a.textContent || '').trim().length > 0);
  const toggle = Array.from(document.querySelectorAll('[aria-label*="menu" i], [aria-controls], .hamburger, .menu-toggle, .navbar-toggler, button[class*="burger" i], [class*="menu-toggle" i], [class*="nav-toggle" i]')).some(visible);
  out.nav = { visibleLinks: navLinks.length, menuToggle: toggle, hasNavElement: !!document.querySelector('nav') };

  // couleurs et contraste
  const parse = (c) => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(',').map((x) => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const blend = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
  const bgOf = (el) => { let node = el; const layers = []; while (node) { const cs = getComputedStyle(node); if (cs.backgroundImage && cs.backgroundImage !== 'none') return null; const c = parse(cs.backgroundColor); if (c && c.a > 0) { layers.push(c); if (c.a >= 0.99) break; } node = node.parentElement; } let base = { r: 255, g: 255, b: 255, a: 1 }; for (let i = layers.length - 1; i >= 0; i--) base = blend(layers[i], base); return base; };
  const colors = new Set(); let sampled = 0, failing = 0;
  const q = (c) => Math.round(c.r / 32) + ',' + Math.round(c.g / 32) + ',' + Math.round(c.b / 32);
  const isGray = (c) => Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) < 24;
  let grayUsed = false;
  for (const el of all.slice(0, 1500)) {
    if (!visible(el)) continue;
    const cs = getComputedStyle(el);
    const fg = parse(cs.color); const bgc = parse(cs.backgroundColor);
    const hasText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.nodeValue || '').trim().length >= 3);
    for (const c of [bgc && bgc.a > 0.5 ? bgc : null, hasText ? fg : null]) { if (!c) continue; if (isGray(c)) grayUsed = true; else colors.add(q(c)); }
    if (hasText && sampled < 80 && fg) {
      const bg = bgOf(el); if (!bg) continue;
      const f = blend(fg, bg); const l1 = lum(f), l2 = lum(bg);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      const size = parseFloat(cs.fontSize) || 16; const bold = parseInt(cs.fontWeight, 10) >= 700;
      const need = (size >= 24 || (size >= 18.66 && bold)) ? 3 : 4.5;
      sampled++; if (ratio < need) failing++;
    }
  }
  out.palette = { distinctColors: colors.size + (grayUsed ? 1 : 0) };
  out.contrast = { sampled, failing };

  // appels à l'action visibles sans défiler
  const cta = /(contact|devis|appel|rappel|r[eé]serv|commander|acheter|whatsapp|rendez-vous|rdv|inscri|essayer|demander|en savoir|d[eé]couvrir|nous [eé]crire|prendre)/i;
  let ctaCount = 0;
  for (const el of Array.from(document.querySelectorAll('a, button')).slice(0, 300)) {
    if (!visible(el)) continue; const r = el.getBoundingClientRect(); if (r.top >= vh) continue;
    if (cta.test((el.textContent || '').trim())) ctaCount++;
  }
  out.ctaAboveFold = ctaCount;
  return out;
})()`;

const typeOf = (resourceType: string): ResourceEntry["type"] =>
  (["document", "stylesheet", "script", "image", "font", "media"] as const).find((t) => t === resourceType) ?? "other";

export interface PlaywrightAnalyzerOptions {
  store: ScreenshotStore;
  /** Délai maximal de chargement d'une page, par viewport. */
  pageTimeoutMs?: number;
}

export class PlaywrightAnalyzer implements BrowserAnalyzer {
  private browser: Browser | null = null;
  private readonly pageTimeoutMs: number;
  constructor(private readonly opts: PlaywrightAnalyzerOptions) {
    this.pageTimeoutMs = opts.pageTimeoutMs ?? 20_000;
  }

  private async getBrowser(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    this.browser = await launchChromium(); // chargement différé : playwright-core n'est importé que quand le navigateur est activé
    return this.browser;
  }

  async close(): Promise<void> {
    const b = this.browser;
    this.browser = null;
    await b?.close().catch(() => undefined);
  }

  async analyze(input: BrowserInput): Promise<BrowserOutcome> {
    let browser: Browser | null;
    try {
      browser = singleProcessMode() ? null : await this.getBrowser(); // mono-processus : un navigateur dédié par format d'écran
    } catch (e) {
      return { ok: false, reason: "unavailable", message: `Chromium indisponible : ${(e as Error).message.split("\n")[0]}` };
    }

    // Réponses partagées entre viewports : chaque ressource n'est téléchargée qu'une fois.
    const cache = new Map<string, Promise<FetchSuccess | null>>();
    const resources = new Map<string, ResourceEntry>();
    let blocked = 0;
    let subrequests = 0;
    const deadline = Date.now() + input.timeoutMs;

    const fetchOnce = (url: string, accept: string): Promise<FetchSuccess | null> => {
      let p = cache.get(url);
      if (!p) {
        subrequests++;
        p = (async () => {
          if (subrequests > MAX_SUBRESOURCES) return null;
          const r = await input.fetcher.fetch(url, { follow: false, maxBytes: MAX_RESOURCE_BYTES, accept, pace: false, timeoutMs: Math.min(15_000, Math.max(1500, deadline - Date.now())) });
          return r.ok ? r : null;
        })();
        cache.set(url, p);
      }
      return p;
    };

    const record = (url: string, type: ResourceEntry["type"], r: FetchSuccess) => {
      if (resources.has(url)) return;
      resources.set(url, {
        url, type, status: r.status, bytes: r.bytes.transferred > 0 ? r.bytes.transferred : r.bytes.decoded, contentType: r.contentType.split(";")[0] ?? "",
        cacheControl: r.headers["cache-control"] ?? null, compressed: /gzip|br|deflate/.test(r.headers["content-encoding"] ?? ""),
      });
    };

    const handle = async (route: Route) => {
      const req = route.request();
      const url = req.url();
      try {
        if (url.startsWith("data:")) return await route.continue();
        if (!/^https?:/i.test(url)) {
          blocked++;
          return await route.abort("blockedbyclient");
        }
        const type = typeOf(req.resourceType());
        const res = await fetchOnce(url, req.headers()["accept"] ?? "*/*");
        if (!res) {
          blocked++;
          return await route.abort("blockedbyclient"); // destination refusée, erreur ou plafond atteint
        }
        record(url, type, res);
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) if (!["content-encoding", "content-length", "transfer-encoding", "connection", "content-security-policy"].includes(k)) headers[k] = v;
        await route.fulfill({ status: res.status, headers, body: res.body });
      } catch {
        await route.abort("failed").catch(() => undefined);
      }
    };

    const viewports: ViewportMetrics[] = [];
    const screenshots: ScreenshotRef[] = [];
    let loadMs = 0;
    try {
      for (const vp of VIEWPORTS) {
        if (Date.now() > deadline) return { ok: false, reason: "timeout", message: "Délai global d'analyse du rendu dépassé." };
        let scoped: Awaited<ReturnType<typeof openScopedContext>> | null = null;
        let context: BrowserContext | null = null;
        try {
          scoped = await openScopedContext(browser, {
            viewport: { width: vp.width, height: vp.height }, isMobile: vp.isMobile, hasTouch: vp.isMobile, javaScriptEnabled: false, serviceWorkers: "block", acceptDownloads: false,
            locale: "fr-FR", deviceScaleFactor: 1, userAgent: input.fetcher.userAgent,
          });
          context = scoped.context;
          await context.route("**/*", handle);
          const page = await context.newPage();
          page.setDefaultTimeout(this.pageTimeoutMs);
          const started = Date.now();
          await page.goto(input.url, { waitUntil: "load", timeout: Math.min(this.pageTimeoutMs, Math.max(2000, deadline - Date.now())) });
          if (vp.label === "desktop") {
            // les scripts ne sont jamais exécutés mais leur poids compte : on les télécharge pour le mesurer
            await Promise.all(input.scriptUrls.slice(0, 10).map(async (u) => { const r = await fetchOnce(u, "*/*"); if (r) record(u, "script", r); }));
            loadMs = Date.now() - started;
          }
          const metrics = (await page.evaluate(MEASURE_SCRIPT)) as Omit<ViewportMetrics, "label" | "width" | "height" | "horizontalOverflow">;
          viewports.push({ ...metrics, label: vp.label, width: vp.width, height: vp.height, horizontalOverflow: metrics.scrollWidth > metrics.clientWidth + 2 });

          if (vp.label !== "tablet") {
            const full = Math.min(SCREENSHOT_MAX_HEIGHT, Math.max(vp.height, metrics.scrollWidth > 0 ? await page.evaluate("document.documentElement.scrollHeight") as number : vp.height));
            const buf = await page.screenshot({ type: "jpeg", quality: 60, fullPage: true, clip: { x: 0, y: 0, width: vp.width, height: full } });
            const path = await this.opts.store.save(input.screenshotKey, vp.label, buf);
            screenshots.push({ viewport: vp.label, path, bytes: buf.length });
          }
        } finally {
          await scoped?.release();
        }
      }
    } catch (e) {
      const msg = (e as Error).message.split("\n")[0] ?? "erreur";
      const timeout = /timeout|Timeout/.test(msg);
      // Un navigateur planté est relancé à l'audit suivant.
      if (browser && !browser.isConnected()) this.browser = null;
      return { ok: false, reason: timeout ? "timeout" : "error", message: timeout ? "Délai de chargement de la page dépassé." : `Erreur du navigateur : ${msg}` };
    }

    const result: BrowserResult = { viewports, resources: [...resources.values()], loadMs, screenshots, blockedRequests: blocked };
    return { ok: true, result };
  }
}
