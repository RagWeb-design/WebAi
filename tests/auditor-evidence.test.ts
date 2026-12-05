import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { auditSubject, type FetcherLike } from "@/agents/website-auditor/audit-engine";
import { DisabledBrowserAnalyzer } from "@/agents/website-auditor/browser";
import { EVIDENCE_LIMITS, buildPageEvidence, normalizeEvidenceText, renderModeOf } from "@/agents/website-auditor/evidence";
import { browserOk, capture, page, subject } from "./helpers/capture";

const HTML = `<!doctype html><html lang="fr"><head><title>  Garage   Exemple \n Conakry </title></head><body>
<h1>Garage Exemple</h1><h2>Nos services</h2><h3>Vidange</h3><h2>Contact</h2><h1>Second titre</h1>
<p>Réparation et entretien de véhicules à Conakry depuis 1998.</p></body></html>`;

describe("normalisation des preuves", () => {
  it("replie les espaces, retire les caractères de contrôle et tronque à la limite demandée", () => {
    expect(normalizeEvidenceText("  Bonjour \n\t  le   monde  ", 100)).toBe("Bonjour le monde");
    expect(normalizeEvidenceText("a\u0000b\u0007c‮d​e", 100)).toBe("a b c d e".replace(/ /g, "").length === 5 ? "abcde" : "abcde");
    expect(normalizeEvidenceText("x".repeat(500), 300)).toHaveLength(300);
    expect(normalizeEvidenceText(null, 10)).toBe("");
  });

  it("ne coupe jamais un caractère composé de deux unités et supprime les moitiés orphelines (rejetées par jsonb)", () => {
    const cut = normalizeEvidenceText("ab😀cd", 3); // 3 caractères : « ab😀 »
    expect(Array.from(cut)).toEqual(["a", "b", "😀"]);
    const orphan = normalizeEvidenceText("a\uD800b\uDC00c", 10);
    expect(orphan).not.toMatch(/[\uD800-\uDFFF]/);
    expect(JSON.stringify(orphan)).not.toMatch(/\\ud[89a-f]/i);
  });

  it("unifie les accents (NFC) pour que deux écritures du même texte donnent la même preuve", () => {
    expect(normalizeEvidenceText("été", 10)).toBe(normalizeEvidenceText("été", 10));
  });
});

describe("preuves d'une page", () => {
  it("conserve le titre, les H1, le plan des titres, un extrait de 300 caractères, l'empreinte et le mode de rendu", () => {
    const p = page(HTML, { htmlSha256: "a".repeat(64) });
    const e = buildPageEvidence(p, "static_html_browser_no_js");
    expect(e.title).toBe("Garage Exemple Conakry");
    expect(e.h1).toEqual(["Garage Exemple", "Second titre"]);
    expect(e.h1Count).toBe(2);
    expect(e.outline).toEqual([
      { level: 1, text: "Garage Exemple" }, { level: 2, text: "Nos services" }, { level: 3, text: "Vidange" }, { level: 2, text: "Contact" }, { level: 1, text: "Second titre" },
    ]);
    expect(e.textExcerpt.startsWith("Garage Exemple Nos services")).toBe(true);
    expect(e.textExcerpt.length).toBeLessThanOrEqual(EVIDENCE_LIMITS.excerpt);
    expect(e.htmlSha256).toBe("a".repeat(64));
    expect(e.renderMode).toBe("static_html_browser_no_js");
    expect(e.javascriptExecuted).toBe(false);
    expect(e.version).toBe(1);
  });

  it("distingue « aucun H1 » d'une page dont les titres ne sont pas lisibles (page rendue par JavaScript)", () => {
    const none = buildPageEvidence(page("<html><body><p>Texte sans titre.</p></body></html>"), "static_html");
    expect(none.h1).toEqual([]);
    expect(none.h1Count).toBe(0);
    expect(none.outline).toEqual([]);
    expect(none.jsAppSuspected).toBe(false);
    const js = buildPageEvidence(page(`<html><body><div id="root"></div><script src="/a.js"></script><script src="/b.js"></script></body></html>`), "static_html");
    expect(js.jsAppSuspected).toBe(true);
  });

  it("borne la taille : titre, liste de H1, plan et extrait sont plafonnés, même sur une page hostile", () => {
    const many = Array.from({ length: 400 }, (_, i) => `<h2>${"Titre très long ".repeat(40)}${i}</h2>`).join("") + "<h1>" + "H".repeat(5000) + "</h1>".repeat(1);
    const hostile = `<html><head><title>${"T".repeat(9000)}</title></head><body>${many}<p>${"mot ".repeat(50_000)}</p></body></html>`;
    const e = buildPageEvidence(page(hostile), "static_html");
    expect(e.title!.length).toBeLessThanOrEqual(EVIDENCE_LIMITS.title);
    expect(e.outline.length).toBeLessThanOrEqual(EVIDENCE_LIMITS.outlineMax);
    expect(e.outlineTotal).toBe(401);
    expect(e.h1.length).toBeLessThanOrEqual(EVIDENCE_LIMITS.h1Max);
    for (const h of e.outline) expect(h.text.length).toBeLessThanOrEqual(EVIDENCE_LIMITS.headingText);
    expect(e.textExcerpt.length).toBeLessThanOrEqual(EVIDENCE_LIMITS.excerpt);
    expect(JSON.stringify(e).length).toBeLessThan(16_000);
  });

  it("est déterministe : même page, mêmes preuves", () => {
    const a = buildPageEvidence(page(HTML, { htmlSha256: "b".repeat(64) }), "static_html");
    const b = buildPageEvidence(page(HTML, { htmlSha256: "b".repeat(64) }), "static_html");
    expect(a).toEqual(b);
  });

  it("n'invente pas d'empreinte quand elle n'est pas connue", () => {
    expect(buildPageEvidence(page(HTML), "static_html").htmlSha256).toBeNull();
  });
});

describe("mode de rendu", () => {
  it("static_html_browser_no_js quand le navigateur a rendu la page, static_html sinon, local_snapshot pour un instantané", () => {
    expect(renderModeOf(capture(page(HTML), { browser: browserOk() }))).toBe("static_html_browser_no_js");
    expect(renderModeOf(capture(page(HTML), { browser: { ok: false, reason: "error", message: "x" } }))).toBe("static_html");
    expect(renderModeOf(capture(page(HTML), { snapshot: { files: [] } }))).toBe("local_snapshot");
  });
});

// ---- intégration : le rapport complet, sans réseau ni Chromium ----

const ok = (url: string, status: number, body: string | Buffer, contentType: string) => ({
  ok: true as const, url, finalUrl: url, status, headers: {}, body: Buffer.isBuffer(body) ? body : Buffer.from(body), truncated: false, contentType, chain: [],
  timings: { ttfbMs: 120, totalMs: 200 }, bytes: { transferred: 0, decoded: Buffer.byteLength(body) },
  tls: { protocol: "TLSv1.3", authorized: true, validTo: null },
});

function stubFetcher(home: Buffer): FetcherLike {
  return {
    userAgent: "TestBot",
    checkDestination: (async () => ({ ok: true })) as unknown as FetcherLike["checkDestination"],
    fetch: (async (url: string) => {
      const path = new URL(url).pathname;
      if (path === "/") return ok(url, 200, home, "text/html; charset=utf-8");
      return ok(url, 404, "", "text/plain");
    }) as unknown as FetcherLike["fetch"],
  };
}

describe("preuves dans le rapport d'audit", () => {
  it("le rapport contient les preuves de la page d'accueil, l'empreinte exacte du HTML reçu, et aucun caractère rejeté par jsonb", async () => {
    const html = Buffer.from(`<!doctype html><html><head><title>Accueil\u0000 piégé</title></head><body><h1>Bienvenue\u0007</h1><p>${"Texte ".repeat(40)}</p></body></html>`, "utf8");
    const report = await auditSubject(subject({ websiteUrl: "https://exemple.fixture.test/" }), {
      fetcher: stubFetcher(html), browser: new DisabledBrowserAnalyzer(), screenshotKey: "t",
    });
    const evidence = report.technical["evidence"] as ReturnType<typeof buildPageEvidence>;
    expect(evidence).toBeDefined();
    expect(evidence.htmlSha256).toBe(createHash("sha256").update(html).digest("hex"));
    expect(evidence.renderMode).toBe("static_html");
    expect(evidence.h1).toEqual(["Bienvenue"]);
    expect(evidence.title).toMatch(/^Accueil.*piégé$/);
    expect(evidence.title).not.toContain("\u0000");
    const json = JSON.stringify(report.technical);
    expect(json).not.toContain("\\u0000");
    expect(json).not.toContain("\\u0007");
  });

  it("pas de page lue : pas de preuves inventées", async () => {
    const report = await auditSubject(subject({ websiteUrl: null }), { fetcher: stubFetcher(Buffer.from("")), browser: new DisabledBrowserAnalyzer(), screenshotKey: "t" });
    expect(report.technical["evidence"]).toBeUndefined();
  });
});
