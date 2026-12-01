import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { websiteProvider } from "@/agents/business-research/providers/website";
import { auditSubject } from "@/agents/website-auditor/audit-engine";
import type { BrowserAnalyzer } from "@/agents/website-auditor/browser";
import type { PsiProvider } from "@/agents/website-auditor/psi";
import { importBundle, loadManifest, SnapshotFetcher } from "@/agents/website-auditor/snapshot";
import { ctxFor, subjectOf } from "./helpers/research";
import { subject } from "./helpers/capture";
import { FAKE_CONTACT, FAKE_HOME, FAKE_ORIGIN, FAKE_ROBOTS, makeBundle, type FakeResource } from "./helpers/snapshot";

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "snapshot-agents-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const load = (rs: FakeResource[]) => importBundle(dir, makeBundle(rs), { allowedOrigin: FAKE_ORIGIN });
const fetcher = () => new SnapshotFetcher(dir, { userAgent: "AIWebAgencyAuditBot/test" });
const audit = (f: SnapshotFetcher, over: Partial<Parameters<typeof auditSubject>[1]> = {}) =>
  auditSubject(subject({ websiteUrl: `${FAKE_ORIGIN}/` }), { fetcher: f, browser: spyBrowser(), screenshotKey: "snap", ...over });
const spyBrowser = (): BrowserAnalyzer & { calls: number } => ({ calls: 0, async analyze() { this.calls++; return { ok: false, reason: "error", message: "ne devrait jamais être appelé" }; }, async close() {} });
const statusOf = (r: Awaited<ReturnType<typeof audit>>, id: string) => Object.values(r.categories).flatMap((c) => c.checks).find((c) => c.id === id)?.status;

describe("Website Auditor sur un instantané", () => {
  it("analyse le HTML importé ; transport, performance, liens et rendu restent INCONNUS ; aucun faux résultat", async () => {
    load([{ path: "/robots.txt", body: FAKE_ROBOTS }, { path: "/", body: FAKE_HOME }, { path: "/contact", body: FAKE_CONTACT }]);
    const browser = spyBrowser();
    const psi: PsiProvider = { async run() { throw new Error("PageSpeed ne doit jamais être appelé"); } } as unknown as PsiProvider;
    const r = await audit(fetcher(), { browser, psi });
    // contenu réellement analysé
    expect(statusOf(r, "seo.title")).toBe("pass");
    expect(statusOf(r, "seo.robots_txt")).toBe("pass");
    expect(statusOf(r, "trust.phone")).toBe("pass");
    expect(statusOf(r, "seo.canonical")).toBe("fail"); // défaut réel du HTML importé
    // aucun résultat réseau fabriqué
    expect(r.detection).toMatchObject({ status: "reachable", https: null, tls: null, timings: null, redirectChain: [], transient: false });
    for (const id of ["trust.https", "perf.ttfb", "perf.compression", "perf.page_weight", "perf.load_time", "seo.broken_links", "seo.sitemap", "mobile.no_overflow"]) expect(statusOf(r, id)).toBe("unknown");
    // aucun constat de transport, de performance ou de disponibilité (les constats « mentions légales absentes » etc. portent sur le HTML importé : réels)
    expect(r.findings.filter((f) => /^(detection\.|perf\.|seo\.broken_links|trust\.https)/.test(f.id) || /ssl|certificat|https|lent|compress|cass[ée]s?\b|injoignable|hors service/i.test(f.title))).toEqual([]);
    expect(r.technical["javascriptExecuted"]).toBe(false);
    expect(browser.calls).toBe(0); // Playwright n'est jamais appelé
    expect(r.limitations.join(" ")).toMatch(/MODE INSTANTANÉ LOCAL/);
    expect(r.limitations.join(" ")).toMatch(/certificat et HTTPS/);
    expect(r.confidence).not.toBe("high");
    expect(r.screenshots).toEqual([]);
  });

  it("provenance vérifiable : chaque page lue cite son fichier brut et son SHA-256", async () => {
    load([{ path: "/robots.txt", body: FAKE_ROBOTS }, { path: "/", body: FAKE_HOME }, { path: "/contact", body: FAKE_CONTACT }]);
    const r = await audit(fetcher());
    const files = (r.technical["snapshot"] as { files: { url: string; file: string; sha256: string }[] }).files;
    const m = loadManifest(dir)!;
    expect(files.map((f) => f.file).sort()).toEqual(["raw/contact.html", "raw/home.html", "raw/robots.txt"]);
    for (const f of files) expect(m.entries.find((e) => `raw/${e.file}` === f.file)!.sha256).toBe(f.sha256);
  });

  it("une page importante non importée est INCONNUE : signalée comme telle, jamais « cassée » ni « introuvable »", async () => {
    load([{ path: "/robots.txt", body: FAKE_ROBOTS }, { path: "/", body: FAKE_HOME }]); // /contact, /menu, /a-propos absents
    const r = await audit(fetcher());
    expect(r.limitations.join(" ")).toMatch(/NON importée\(s\)/);
    expect(r.findings.some((f) => /^detection\.|^seo\.broken_links/.test(f.id) || /cass[ée]s?\b|404|injoignable/i.test(f.title))).toBe(false);
    expect(statusOf(r, "seo.broken_links")).toBe("unknown");
  });

  it("sitemap : vérifié seulement s'il est importé ; sinon inconnu (jamais « absent »)", async () => {
    load([{ path: "/robots.txt", body: FAKE_ROBOTS }, { path: "/", body: FAKE_HOME }]);
    expect(statusOf(await audit(fetcher()), "seo.sitemap")).toBe("unknown");
    load([{ path: "/sitemap.xml", body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${FAKE_ORIGIN}/</loc></url></urlset>` }]);
    expect(statusOf(await audit(fetcher()), "seo.sitemap")).toBe("pass");
  });

  it("robots.txt non importé : règles inconnues (contrôle inconnu) ; robots.txt qui interdit l'accueil : respecté", async () => {
    load([{ path: "/", body: FAKE_HOME }]);
    const r = await audit(fetcher());
    expect(statusOf(r, "seo.robots_txt")).toBe("unknown");
    load([{ path: "/robots.txt", body: "User-agent: *\nDisallow: /\n" }]);
    const b = await audit(fetcher());
    expect(b.detection.status).toBe("blocked_robots");
  });

  it("page d'accueil non importée : « non importée » (info), jamais site injoignable ni mauvais ; priorité basse", async () => {
    load([{ path: "/robots.txt", body: FAKE_ROBOTS }]);
    const r = await audit(fetcher());
    expect(r.classification).toBe("UNREACHABLE");
    expect(r.priority.level).toBe("low");
    const f = r.findings.find((x) => x.id === "detection.snapshot_not_imported")!;
    expect(f).toMatchObject({ severity: "info" });
    expect(f.evidence).toMatch(/INCONNU/);
    expect(r.findings.some((x) => /injoignable|hors service|introuvable|dns/i.test(x.title))).toBe(false);
  });

  it("verdict positif non attribué : sans HTTPS, performance ni mobile vérifiables, un site ne peut pas être déclaré bon", async () => {
    load([{ path: "/robots.txt", body: FAKE_ROBOTS }, { path: "/", body: FAKE_HOME }, { path: "/contact", body: FAKE_CONTACT }]);
    const r = await audit(fetcher());
    expect(["EXCELLENT", "GOOD"]).not.toContain(r.classification);
    if (r.classification === "UNREACHABLE") expect(r.limitations.join(" ")).toMatch(/verdict positif non attribué/);
  });

  it("n'a demandé au client que des URL de l'origine importée (jamais un tiers)", async () => {
    load([{ path: "/robots.txt", body: FAKE_ROBOTS }, { path: "/", body: FAKE_HOME }]);
    const f = fetcher();
    await audit(f);
    expect(f.requested.length).toBeGreaterThan(0);
    expect(f.requested.every((u) => u.startsWith(`${FAKE_ORIGIN}/`))).toBe(true);
    expect(f.requested.some((u) => /\.css$/.test(u))).toBe(false); // aucune feuille de style réclamée
  });
});

describe("Business Research sur un instantané", () => {
  const run = (f: SnapshotFetcher) => websiteProvider.run(ctxFor({ policy: {}, resolver: async () => [] } as never, subjectOf({ websiteUrl: `${FAKE_ORIGIN}/`, name: "Chez Fictif", prospectSource: "manual" }), { fetcher: f }));

  it("extrait des faits du HTML importé ; chaque source cite le fichier brut, son SHA-256 et la date de capture", async () => {
    load([{ path: "/robots.txt", body: FAKE_ROBOTS }, { path: "/", body: FAKE_HOME }, { path: "/contact", body: FAKE_CONTACT, capturedAt: "2026-12-01T10:05:00.000Z" }]);
    const out = await run(fetcher());
    const m = loadManifest(dir)!;
    const ok = out.sources.filter((s) => s.status === "ok");
    expect(ok.length).toBe(2);
    for (const s of ok) {
      const e = m.entries.find((x) => x.sha256 === s.contentSha256)!;
      expect(e).toBeTruthy();
      expect(s.note).toContain(`raw/${e.file}`);
      expect(s.note).toContain(e.sha256);
      expect(s.fetchedAt).toBe(e.capturedAt); // date de capture du navigateur, pas l'heure de l'analyse
    }
    expect(out.observations.some((o) => o.key === "contact.phone")).toBe(true);
    expect(out.limitations.join(" ")).toMatch(/MODE INSTANTANÉ LOCAL/);
    expect(out.limitations.join(" ")).toMatch(/INCONNU/);
    expect(out.transient).toBeFalsy();
  });

  it("page non importée : inconnue ; feuilles de style jamais demandées ; aucune source en erreur", async () => {
    load([{ path: "/robots.txt", body: FAKE_ROBOTS }, { path: "/", body: FAKE_HOME }]);
    const f = fetcher();
    const out = await run(f);
    expect(out.unexplored.length).toBeGreaterThan(0);
    expect(out.limitations.join(" ")).toMatch(/NON importée/);
    expect(out.limitations.join(" ")).toMatch(/Feuilles de style externes non importées/);
    expect(f.requested.some((u) => /\.css$/.test(u))).toBe(false);
    expect(out.sources.every((s) => s.status === "ok")).toBe(true);
  });

  it("robots.txt non importé : limite explicite ; accueil non importé : source « skipped », aucune donnée, pas de nouvelle tentative", async () => {
    load([{ path: "/", body: FAKE_HOME }]);
    expect((await run(fetcher())).limitations.join(" ")).toMatch(/robots\.txt non importé/);
    const dir2 = mkdtempSync(join(tmpdir(), "snapshot-agents2-"));
    try {
      importBundle(dir2, makeBundle([{ path: "/robots.txt", body: FAKE_ROBOTS }]), { allowedOrigin: FAKE_ORIGIN });
      const out = await run(new SnapshotFetcher(dir2, { userAgent: "t" }));
      expect(out.observations).toEqual([]);
      expect(out.transient).toBeFalsy();
      expect(out.sources[0]).toMatchObject({ status: "skipped" });
      expect(out.limitations.join(" ")).toMatch(/non importée/);
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  });
});
