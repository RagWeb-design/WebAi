import type { BrowserOutcome, CrawledPage, DetectionResult, SiteCapture, ViewportMetrics } from "@/agents/website-auditor/capture";
import { parseHtml } from "@/agents/website-auditor/html";
import { EMPTY_ROBOTS } from "@/agents/website-auditor/robots";
import type { AuditSubject } from "@/agents/website-auditor/types";

export const subject = (over: Partial<AuditSubject> = {}): AuditSubject => ({
  businessId: "00000000-0000-0000-0000-000000000001", name: "Entreprise Exemple", websiteUrl: "https://exemple.fixture.test/", facebookUrl: null,
  phoneE164: "+224600000101", sector: "restaurant", sectorConfidence: 0.95, hasContactChannel: true, ...over,
});

export const detection = (over: Partial<DetectionResult> = {}): DetectionResult => ({
  status: "reachable", url: "https://exemple.fixture.test/", finalUrl: "https://exemple.fixture.test/", httpStatus: 200, redirectChain: [], errorKind: null,
  errorDetail: null, https: true, tls: { protocol: "TLSv1.3", authorized: true, validTo: null }, timings: { ttfbMs: 200, totalMs: 300 }, transient: false, ...over,
});

export function page(html: string, over: Partial<CrawledPage> = {}): CrawledPage {
  return {
    url: "https://exemple.fixture.test/", finalUrl: "https://exemple.fixture.test/", status: 200, facts: parseHtml(html), headers: { "content-encoding": "gzip" },
    truncated: false, htmlBytes: { transferred: 4000, decoded: 12000 }, timings: { ttfbMs: 250, totalMs: 400 }, ...over,
  };
}

export const viewport = (label: ViewportMetrics["label"], over: Partial<ViewportMetrics> = {}): ViewportMetrics => ({
  label, width: label === "mobile" ? 375 : 1366, height: label === "mobile" ? 812 : 768, scrollWidth: label === "mobile" ? 375 : 1366, clientWidth: label === "mobile" ? 375 : 1366,
  horizontalOverflow: false, overflowingElements: 0, text: { chars: 3000, smallChars: 0, medianFontPx: 16 }, interactive: { total: 12, small: 1 },
  images: { total: 4, widerThanViewport: 0, oversized: [] }, nav: { visibleLinks: 0, menuToggle: true, hasNavElement: true }, palette: { distinctColors: 5 },
  contrast: { sampled: 40, failing: 1 }, ctaAboveFold: 2, ...over,
});

export const browserOk = (over: Partial<{ mobile: Partial<ViewportMetrics>; desktop: Partial<ViewportMetrics>; resources: BrowserOutcomeResources; loadMs: number }> = {}): BrowserOutcome => ({
  ok: true,
  result: {
    viewports: [viewport("mobile", over.mobile), viewport("desktop", over.desktop)],
    resources: over.resources ?? [
      { url: "https://exemple.fixture.test/", type: "document", status: 200, bytes: 12000, contentType: "text/html", cacheControl: null, compressed: true },
      { url: "https://exemple.fixture.test/a.css", type: "stylesheet", status: 200, bytes: 8000, contentType: "text/css", cacheControl: "max-age=3600", compressed: true },
      { url: "https://exemple.fixture.test/a.js", type: "script", status: 200, bytes: 20000, contentType: "text/javascript", cacheControl: "max-age=3600", compressed: true },
      { url: "https://exemple.fixture.test/1.webp", type: "image", status: 200, bytes: 60000, contentType: "image/webp", cacheControl: "max-age=3600", compressed: false },
      { url: "https://exemple.fixture.test/2.webp", type: "image", status: 200, bytes: 60000, contentType: "image/webp", cacheControl: "max-age=3600", compressed: false },
      { url: "https://exemple.fixture.test/3.webp", type: "image", status: 200, bytes: 60000, contentType: "image/webp", cacheControl: "max-age=3600", compressed: false },
    ],
    loadMs: over.loadMs ?? 900, screenshots: [], blockedRequests: 0,
  },
});
type BrowserOutcomeResources = Extract<BrowserOutcome, { ok: true }>["result"]["resources"];

export function capture(home: CrawledPage | null, over: Partial<SiteCapture> = {}): SiteCapture {
  return {
    subject: subject(), detection: detection(), home, pages: [], robots: { fetched: true, status: 200, policy: { ...EMPTY_ROBOTS, present: true } },
    sitemap: { checked: true, exists: true }, linkCheck: { checked: 5, broken: [], skippedReason: null }, stylesheets: { checked: 1, mediaQueries: 3 },
    browser: browserOk(), psi: null, limitations: [], unexploredKeyPages: [], ...over,
  };
}

/** Page d'accueil complète et moderne : sert de référence « tout va bien ». */
export const GOOD_HTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Restaurant Exemple Conakry : cuisine guinéenne et grillades</title>
<meta name="description" content="Restaurant Exemple à Conakry : cuisine guinéenne, grillades et jus maison. Réservez par WhatsApp ou par téléphone, ouvert tous les jours."><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="canonical" href="https://exemple.fixture.test/"><link rel="stylesheet" href="/a.css"><script src="/a.js" defer></script></head>
<body><header><nav><a href="/">Accueil</a><a href="/carte">Notre carte</a><a href="/a-propos">À propos</a><a href="/contact">Contact</a></nav></header>
<main><h1>Restaurant Exemple</h1><h2>Notre carte</h2><p>${"Cuisine guinéenne préparée chaque jour avec des produits frais du marché. ".repeat(14)}</p>
<img src="/1.webp" alt="Plat de poulet yassa"><img src="/2.webp" alt="Salle du restaurant"><h2>Témoignages</h2><p>Avis de nos clients : excellent accueil.</p>
<a class="btn" href="https://wa.me/224600000101">Réserver sur WhatsApp</a><address>Rue Exemple 12, Quartier Exemple, Conakry</address>
<p>Téléphone : +224 600 00 01 01 · contact@exemple.test</p>
<form action="/contact"><input type="email" name="e"><textarea name="m"></textarea><button type="submit">Envoyer</button></form></main>
<footer><a href="/mentions-legales">Mentions légales</a><a href="/confidentialite">Politique de confidentialité</a></footer></body></html>`;
