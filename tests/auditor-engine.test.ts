import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditSubject, type AuditReport, type EngineDeps, type FetcherLike } from "@/agents/website-auditor/audit-engine";
import { DisabledBrowserAnalyzer, PlaywrightAnalyzer, type BrowserAnalyzer } from "@/agents/website-auditor/browser";
import { startFixtureServer, type FixtureServer } from "@/agents/website-auditor/fixtures/sites";
import { SafeFetcher, DEFAULT_USER_AGENT } from "@/agents/website-auditor/safe-fetch";
import { LocalScreenshotStore } from "@/agents/website-auditor/screenshots";
import { subject } from "./helpers/capture";

let fx: FixtureServer;
let canary: Server;
let canaryHits: string[] = [];
let shotDir = "";
let playwright: PlaywrightAnalyzer;

const fetcherFor = () => new SafeFetcher({ userAgent: DEFAULT_USER_AGENT, minDelayMs: 0, timeoutMs: 8000, resolver: fx.resolver, policy: fx.policy });
const deps = (over: Partial<EngineDeps> = {}): EngineDeps => ({ fetcher: fetcherFor(), browser: playwright, screenshotKey: "test-job", ...over });
const audit = (host: string, over: Partial<EngineDeps> = {}, subj = {}): Promise<AuditReport> =>
  auditSubject(subject({ websiteUrl: `https://${host}.fixture.test/`, ...subj }), deps(over));
const ids = (r: AuditReport) => r.findings.map((f) => f.id);
const requestsTo = (host: string) => fx.requests.filter((q) => q.host === `${host}.fixture.test`).map((q) => q.path);

beforeAll(async () => {
  canary = createServer((req, res) => { canaryHits.push(req.url ?? ""); res.end("canari"); });
  await new Promise<void>((r) => canary.listen(0, "127.0.0.1", r));
  process.env.FIXTURE_CANARY_PORT = String((canary.address() as AddressInfo).port);
  fx = await startFixtureServer();
  shotDir = mkdtempSync(join(tmpdir(), "auditor-shots-"));
  playwright = new PlaywrightAnalyzer({ store: new LocalScreenshotStore(shotDir), pageTimeoutMs: 15_000 });
}, 60_000);
afterAll(async () => {
  await playwright.close();
  await fx.close();
  await new Promise<void>((r) => canary.close(() => r()));
  rmSync(shotDir, { recursive: true, force: true });
});

describe("Website Auditor : sites fictifs locaux (vrai Chromium)", () => {
  it("site accessible et moderne : bien noté, captures d'écran enregistrées, rapport complet", async () => {
    const r = await audit("moderne");
    expect(r.detection).toMatchObject({ status: "reachable", httpStatus: 200, https: true, errorKind: null });
    expect(r.classification === "EXCELLENT" || r.classification === "GOOD").toBe(true);
    expect(r.overall.score).toBeGreaterThanOrEqual(80);
    expect(r.findings.filter((f) => f.severity === "critical")).toEqual([]);
    for (const c of ["design", "mobile", "performance", "seo", "trust"] as const) expect(r.categories[c].evaluated, c).toBe(true);
    expect(r.priority.level).toBe("low");
    // captures mobile + bureau réellement écrites sur disque
    expect(r.screenshots.map((s) => s.viewport).sort()).toEqual(["desktop", "mobile"]);
    for (const s of r.screenshots) { expect(existsSync(join(shotDir, s.path))).toBe(true); expect(s.bytes).toBeGreaterThan(500); }
    expect(r.technical["javascriptExecuted"]).toBe(false);
    expect(r.limitations).toEqual([]);
    // le sitemap et le robots.txt déclarés ont été trouvés
    expect(r.categories.seo.checks.find((c) => c.id === "seo.sitemap")?.status).toBe("pass");
  }, 90_000);

  it("site ancien et non responsive : problèmes détectés avec preuves et recommandations", async () => {
    const r = await audit("ancien");
    expect(["POOR", "NEEDS_IMPROVEMENT"]).toContain(r.classification);
    expect(r.overall.score as number).toBeLessThan(55);
    const byId = (id: string) => r.findings.find((f) => f.id === id);
    expect(byId("mobile.viewport")?.severity).toBe("critical");
    expect(byId("mobile.no_overflow")?.evidence).toMatch(/\d+ px/);
    expect(byId("seo.title")).toBeDefined();
    expect(byId("seo.meta_description")).toBeDefined();
    expect(byId("seo.image_alt")).toBeDefined();
    expect(byId("design.modern_markup")?.evidence).toMatch(/<font>|<center>|marquee/);
    expect(byId("perf.heavy_images")).toBeDefined();
    expect(byId("perf.render_blocking")).toBeDefined();
    expect(byId("seo.broken_links")?.evidence).toMatch(/contact\.html|galerie\.html/);
    // la page « Contact » de ce site est un lien mort : l'absence de téléphone n'est donc PAS démontrée, elle n'est pas pénalisée
    expect(byId("trust.phone")).toBeUndefined();
    expect(r.categories.trust.checks.find((c) => c.id === "trust.phone")?.status).toBe("unknown");
    expect(r.categories.trust.evaluated).toBe(false);
    for (const f of r.findings) { expect(f.evidence.length).toBeGreaterThan(5); expect(f.recommendation.length).toBeGreaterThan(5); expect(["high", "medium", "low"]).toContain(f.confidence); }
    expect(["high", "very_high"]).toContain(r.priority.level);
  }, 90_000);

  it("site lent : temps de réponse signalé", async () => {
    const r = await audit("lent", { options: { maxPages: 1, maxLinkChecks: 0 } });
    expect(r.detection.timings!.ttfbMs).toBeGreaterThan(2000);
    expect(r.findings.find((f) => f.id === "perf.ttfb")?.severity).toBe("major");
  }, 90_000);

  it("redirections : chaîne enregistrée, page finale analysée", async () => {
    const r = await audit("redirection", { options: { maxPages: 1 } });
    expect(r.detection.redirectChain.map((h) => h.status)).toEqual([301, 302]);
    expect(r.detection.finalUrl).toContain("moderne.fixture.test");
    expect(r.detection.status).toBe("reachable");
  }, 90_000);

  it("robots.txt qui interdit l'accès : site non analysé et non jugé mauvais", async () => {
    const r = await audit("robots");
    expect(r.classification).toBe("UNREACHABLE");
    expect(r.detection).toMatchObject({ status: "blocked_robots", errorKind: "robots_disallow" });
    expect(r.overall.score).toBeNull();
    expect(r.priority.level).toBe("low");
    expect(r.priority.reasons.join(" ")).toMatch(/n'est PAS jugé mauvais/);
    expect(requestsTo("robots")).toEqual(["/robots.txt"]); // la page elle-même n'a jamais été demandée
  });

  it("noindex : site non indexable signalé comme critique", async () => {
    const r = await audit("noindex", { options: { maxPages: 1 } });
    expect(r.findings.find((f) => f.id === "seo.indexability")?.severity).toBe("critical");
    expect(["NEEDS_IMPROVEMENT", "POOR"]).toContain(r.classification); // jamais « bon » avec un problème critique
  }, 90_000);

  it("erreurs HTTP 404 et 500 : analyse impossible mais priorité distincte", async () => {
    const r404 = await audit("erreur404");
    expect(r404.classification).toBe("UNREACHABLE");
    expect(r404.detection).toMatchObject({ status: "http_error", errorKind: "http_4xx", httpStatus: 404 });
    expect(r404.priority.level).toBe("high"); // page d'accueil cassée : opportunité constatée
    const r500 = await audit("erreur500");
    expect(r500.detection).toMatchObject({ errorKind: "http_5xx", transient: false });
  });

  it("page rendue par JavaScript : critères non évaluables, jamais notés comme mauvais", async () => {
    const r = await audit("spa");
    expect(r.categories.design.checks.find((c) => c.id === "design.navigation")?.status).toBe("unknown");
    expect(r.findings.find((f) => f.id === "design.content_depth")?.title).toMatch(/JavaScript/);
    expect(r.categories.trust.checks.find((c) => c.id === "trust.phone")?.status).toBe("unknown");
    expect(r.technical["javascriptExecuted"]).toBe(false);
    // on ne peut pas affirmer qu'un site presque entièrement invisible sans JavaScript est « excellent »
    expect(["EXCELLENT", "GOOD"]).not.toContain(r.classification);
    expect(r.limitations.join(" ")).toMatch(/verdict positif non attribué|insuffisants/);
    // cohérence imposée aussi par la base : « analyse impossible » ne porte jamais de note
    expect(r.classification).toBe("UNREACHABLE");
    expect(r.overall.score).toBeNull();
    expect(r.technical["withheldScore"]).toBeGreaterThan(0);
  }, 90_000);

  it("contenu qui n'est pas une page web", async () => {
    const r = await audit("pdf");
    expect(r.detection.status).toBe("not_html");
    expect(r.classification).toBe("UNREACHABLE");
  });

  it("réponse volumineuse : analyse partielle signalée", async () => {
    const r = await audit("gros", { options: { maxHtmlBytes: 200_000, maxPages: 1, maxLinkChecks: 0 }, browser: new DisabledBrowserAnalyzer() });
    expect(r.limitations.join(" ")).toMatch(/tronquée/);
  });

  it("aucune requête réseau pour un prospect sans site ou avec une page Facebook seulement", async () => {
    const before = fx.requests.length;
    const none = await auditSubject(subject({ websiteUrl: null, facebookUrl: null }), deps());
    const fb = await auditSubject(subject({ websiteUrl: null, facebookUrl: "https://www.facebook.com/pharmacie.exemple" }), deps());
    expect(fx.requests.length).toBe(before);
    expect(none.classification).toBe("NO_WEBSITE");
    expect(none.detection.status).toBe("no_website");
    expect(none.overall.score).toBeNull();
    expect(none.priority).toMatchObject({ level: "very_high", score: 95 });
    expect(none.findings[0]!.evidence).toMatch(/ne prouve pas/); // on n'affirme pas l'inexistence
    expect(fb.detection.status).toBe("social_only");
    expect(fb.findings[0]!.title).toMatch(/réseau social/);
  });

  it("limite le nombre de pages explorées et le signale", async () => {
    const r = await audit("moderne", { options: { maxPages: 2 } });
    const explored = (r.technical["pagesExplored"] as string[]).length;
    expect(explored).toBe(2);
    expect(r.limitations.join(" ")).toMatch(/non explorée/);
    // l'absence d'information sur une page non explorée n'est pas une preuve : critères en « unknown », pas en échec
    expect(r.categories.trust.checks.filter((c) => c.status === "fail").length).toBe(0);
  }, 90_000);
});

describe("Website Auditor : sécurité (SSRF, JavaScript, navigateur)", () => {
  it("une redirection vers une adresse interne est refusée sans jamais contacter la cible", async () => {
    canaryHits = [];
    for (const path of ["/localhost", "/loopback", "/metadata"]) {
      const r = await auditSubject(subject({ websiteUrl: `https://evil.fixture.test${path}` }), deps({ browser: new DisabledBrowserAnalyzer() }));
      expect(r.detection.status, path).toBe("blocked_destination");
      expect(r.classification).toBe("UNREACHABLE");
      expect(r.priority.level).toBe("low");
      expect(r.findings[0]!.id).toBe("detection.blocked_destination");
    }
    expect(canaryHits).toEqual([]);
  });

  it("refuse une adresse de prospect qui désigne une ressource interne, sans aucune connexion", async () => {
    const before = fx.requests.length;
    for (const websiteUrl of ["http://localhost/", "http://169.254.169.254/", "http://127.0.0.1/", "http://10.0.0.5/", "file:///etc/passwd", "http://[::1]/"]) {
      const r = await auditSubject(subject({ websiteUrl }), deps({ browser: new DisabledBrowserAnalyzer() }));
      expect(["blocked_destination", "unreachable"], websiteUrl).toContain(r.detection.status);
      expect(r.classification).toBe("UNREACHABLE");
    }
    expect(fx.requests.length).toBe(before);
  });

  it("Chromium n'atteint aucune ressource interne et n'exécute aucun script du site audité", async () => {
    canaryHits = [];
    const before = fx.requests.length;
    const r = await audit("pirate", { options: { maxPages: 1, maxLinkChecks: 0 } });
    expect(r.technical["browser"]).toMatchObject({ ok: true });
    const browser = r.technical["browser"] as { blockedRequests: number };
    expect(browser.blockedRequests).toBeGreaterThanOrEqual(3); // feuille de style + images internes refusées
    // aucune connexion vers le « canari » local, ni vers les adresses internes : Chromium n'a rien pu atteindre
    expect(canaryHits).toEqual([]);
    // le script du site (qui appellerait /js-ran) n'a pas été exécuté
    expect(fx.requests.slice(before).some((q) => q.path === "/js-ran")).toBe(false);
    expect(r.technical["javascriptExecuted"]).toBe(false);
  }, 90_000);
});

describe("Website Auditor : erreurs réseau et du navigateur", () => {
  /** Faux client réseau qui simule une erreur sur la page d'accueil. */
  const failing = (kind: string, detail = "X"): FetcherLike => ({
    userAgent: DEFAULT_USER_AGENT,
    checkDestination: async () => ({ ok: true }),
    fetch: async (url: string) => (url.endsWith("/robots.txt")
      ? { ok: false as const, kind: "timeout" as const, message: "robots", url, chain: [] }
      : { ok: false as const, kind: kind as "timeout", message: "erreur simulée", url, chain: [], detail }),
  });
  const run = (kind: string, detail?: string) =>
    auditSubject(subject({ websiteUrl: "https://exemple-injoignable.test/" }), { fetcher: failing(kind, detail), browser: new DisabledBrowserAnalyzer(), screenshotKey: "k" });

  it("erreur DNS : site inexistant, opportunité constatée", async () => {
    const r = await run("dns_not_found", "ENOTFOUND");
    expect(r.detection).toMatchObject({ status: "unreachable", errorKind: "dns_not_found", transient: false });
    expect(r.classification).toBe("UNREACHABLE");
    expect(r.findings[0]!.id).toBe("detection.dns_not_found");
    expect(r.priority).toMatchObject({ level: "high", score: 75 });
  });

  it("erreur SSL : problème critique constaté", async () => {
    const r = await run("ssl_error", "CERT_HAS_EXPIRED");
    expect(r.detection).toMatchObject({ errorKind: "ssl_error", transient: false });
    expect(r.findings[0]).toMatchObject({ id: "detection.ssl_error", severity: "critical" });
    expect(r.findings[0]!.evidence).toMatch(/CERT_HAS_EXPIRED/);
    expect(r.priority.level).toBe("high");
  });

  it("délai dépassé et DNS temporaire : erreurs transitoires, site non jugé mauvais", async () => {
    const t = await run("timeout", "ABORT_TIMEOUT");
    expect(t.detection).toMatchObject({ errorKind: "timeout", transient: true });
    expect(t.priority).toMatchObject({ level: "low", score: 20 });
    expect(t.findings[0]!.severity).toBe("info");
    const d = await run("dns_temporary", "EAI_AGAIN");
    expect(d.detection.transient).toBe(true);
    expect(d.priority.level).toBe("low");
  });

  it("erreur Playwright : l'audit continue, le rendu est déclaré non évalué (pas de mauvaise note)", async () => {
    const crashing: BrowserAnalyzer = { analyze: async () => { throw new Error("Target crashed\nstack…"); }, close: async () => undefined };
    const r = await audit("moderne", { browser: crashing, options: { maxPages: 1 } });
    expect(r.technical["browser"]).toMatchObject({ ok: false, reason: "error" });
    expect(r.categories.mobile.evaluated).toBe(false);
    expect(r.categories.performance.evaluated).toBe(false);
    expect(r.categories.seo.evaluated).toBe(true);
    expect(r.overall.score).not.toBeNull();
    expect(r.overall.score as number).toBeGreaterThanOrEqual(80); // un bon site reste bien noté sans navigateur
    expect(r.limitations.join(" ")).toMatch(/Rendu navigateur indisponible/);
    expect(r.confidence).not.toBe("high");
  }, 90_000);

  it("navigateur indisponible (Chromium absent)", async () => {
    const missing: BrowserAnalyzer = { analyze: async () => ({ ok: false, reason: "unavailable", message: "Chromium indisponible : executable doesn't exist" }), close: async () => undefined };
    const r = await audit("moderne", { browser: missing, options: { maxPages: 1 } });
    expect(r.limitations.join(" ")).toMatch(/Chromium indisponible/);
  }, 60_000);

  it("timeout du navigateur : l'audit n'est pas bloqué", async () => {
    const hanging: BrowserAnalyzer = { analyze: () => new Promise(() => undefined), close: async () => undefined };
    const t0 = Date.now();
    const r = await audit("moderne", { browser: hanging, options: { maxPages: 1, browserTimeoutMs: 500 } });
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(r.technical["browser"]).toMatchObject({ ok: false, reason: "timeout" });
    expect(r.categories.seo.evaluated).toBe(true);
  }, 60_000);

  it("PageSpeed Insights : utilisé seulement s'il est fourni, et une panne ne bloque pas l'audit", async () => {
    const ok = await audit("moderne", { browser: new DisabledBrowserAnalyzer(), options: { maxPages: 1 }, psi: { run: async () => ({ performanceScore: 42, lcpMs: 5200, cls: 0.2, tbtMs: 300, fieldDataAvailable: false }) } });
    expect(ok.technical["psi"]).toMatchObject({ performanceScore: 42 });
    const down = await audit("moderne", { browser: new DisabledBrowserAnalyzer(), options: { maxPages: 1 }, psi: { run: async () => { throw new Error("quota"); } } });
    expect(down.technical["psi"]).toBeNull();
    expect(down.limitations.join(" ")).toMatch(/PageSpeed Insights indisponible/);
    const none = await audit("moderne", { browser: new DisabledBrowserAnalyzer(), options: { maxPages: 1 } });
    expect(none.technical["psi"]).toBeNull();
  }, 60_000);

  it("est déterministe : deux analyses du même site donnent les mêmes notes", async () => {
    const a = await audit("moderne", { browser: new DisabledBrowserAnalyzer(), options: { maxPages: 2 } });
    const b = await audit("moderne", { browser: new DisabledBrowserAnalyzer(), options: { maxPages: 2 } });
    expect(a.overall).toEqual(b.overall);
    expect(a.classification).toBe(b.classification);
    expect(a.findings.map((f) => f.id)).toEqual(b.findings.map((f) => f.id));
  }, 60_000);
});
