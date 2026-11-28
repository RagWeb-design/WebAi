import { describe, expect, it } from "vitest";
import { designChecks } from "@/agents/website-auditor/checks/design";
import { mobileChecks } from "@/agents/website-auditor/checks/mobile";
import { performanceChecks } from "@/agents/website-auditor/checks/performance";
import { seoChecks } from "@/agents/website-auditor/checks/seo";
import { extractPhones, trustChecks } from "@/agents/website-auditor/checks/trust";
import type { CheckOutcome } from "@/agents/website-auditor/types";
import { browserOk, capture, GOOD_HTML, page, subject } from "./helpers/capture";

const status = (outs: CheckOutcome[], id: string) => outs.find((o) => o.id === id)?.status;
const finding = (outs: CheckOutcome[], id: string) => outs.find((o) => o.id === id)?.finding;
const html = (head: string, body = "<main><h1>Bonjour</h1><p>texte</p></main>") =>
  `<!doctype html><html lang="fr"><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;

describe("SEO", () => {
  it("valide une page bien balisée", () => {
    const outs = seoChecks(capture(page(GOOD_HTML)));
    for (const id of ["seo.title", "seo.meta_description", "seo.h1", "seo.image_alt", "seo.canonical", "seo.indexability", "seo.lang"]) expect(status(outs, id), id).toBe("pass");
    expect(outs.reduce((a, o) => a + o.weight, 0)).toBe(100);
  });

  it("détecte l'absence de title, de description, de H1, de canonical et de lang", () => {
    const outs = seoChecks(capture(page("<html><body><p>Un site sans balises</p></body></html>")));
    expect(status(outs, "seo.title")).toBe("fail");
    expect(status(outs, "seo.meta_description")).toBe("fail");
    expect(status(outs, "seo.h1")).toBe("fail");
    expect(status(outs, "seo.canonical")).toBe("fail");
    expect(status(outs, "seo.lang")).toBe("fail");
    expect(finding(outs, "seo.title")?.severity).toBe("major");
    expect(finding(outs, "seo.title")?.evidence).toMatch(/title/);
  });

  it("signale titre trop court ou trop long, plusieurs H1", () => {
    const outs = seoChecks(capture(page(html(`<title>Accueil</title><meta name="description" content="${"d".repeat(300)}">`, "<h1>A</h1><h1>B</h1>"))));
    expect(status(outs, "seo.title")).toBe("partial");
    expect(status(outs, "seo.meta_description")).toBe("partial");
    expect(status(outs, "seo.h1")).toBe("partial");
  });

  it("repère les images sans ALT mais accepte les images décoratives (alt vide)", () => {
    const bad = seoChecks(capture(page(html("<title>Titre correct pour la page</title>", '<h1>x</h1><img src="a.jpg"><img src="b.jpg"><img src="c.jpg" alt="ok">'))));
    expect(status(bad, "seo.image_alt")).toBe("fail");
    expect(finding(bad, "seo.image_alt")?.evidence).toMatch(/2 image\(s\) sur 3/);
    const deco = seoChecks(capture(page(html("<title>Titre correct pour la page</title>", '<h1>x</h1><img src="a.jpg" alt=""><img src="b.jpg" alt="Logo">'))));
    expect(status(deco, "seo.image_alt")).toBe("pass");
  });

  it("signale une page non indexable (noindex ou robots.txt qui interdit tout)", () => {
    const meta = seoChecks(capture(page(html('<meta name="robots" content="noindex, nofollow"><title>Titre assez long ici</title>'))));
    expect(status(meta, "seo.indexability")).toBe("fail");
    expect(finding(meta, "seo.indexability")?.severity).toBe("critical");
    const header = seoChecks(capture(page(GOOD_HTML, { headers: { "x-robots-tag": "noindex" } })));
    expect(status(header, "seo.indexability")).toBe("fail");
  });

  it("signale les liens cassés mais ne conclut pas quand aucun lien n'a été vérifié", () => {
    const some = seoChecks(capture(page(GOOD_HTML), { linkCheck: { checked: 10, broken: [{ url: "https://exemple.fixture.test/x", status: 404, kind: null }], skippedReason: null } }));
    expect(status(some, "seo.broken_links")).toBe("partial");
    const none = seoChecks(capture(page(GOOD_HTML), { linkCheck: { checked: 0, broken: [], skippedReason: "robots" } }));
    expect(status(none, "seo.broken_links")).toBe("unknown");
  });

  it("traite robots.txt et sitemap : absence = conseil, échec de la vérification = inconnu", () => {
    const missing = seoChecks(capture(page(GOOD_HTML), { robots: { fetched: true, status: 404, policy: { present: false, groups: [], sitemaps: [] } }, sitemap: { checked: true, exists: false } }));
    expect(status(missing, "seo.robots_txt")).toBe("partial");
    expect(status(missing, "seo.sitemap")).toBe("partial");
    const unverified = seoChecks(capture(page(GOOD_HTML), { robots: { fetched: false, status: null, policy: { present: false, groups: [], sitemaps: [] } }, sitemap: { checked: false, exists: null } }));
    expect(status(unverified, "seo.robots_txt")).toBe("unknown");
    expect(status(unverified, "seo.sitemap")).toBe("unknown");
  });

  it("n'affirme rien sur les titres d'un site rendu par JavaScript", () => {
    const spa = page('<html><head><title>App</title></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
    expect(status(seoChecks(capture(spa)), "seo.h1")).toBe("unknown");
  });
});

describe("Confiance et informations commerciales", () => {
  it("reconnaît toutes les informations d'une page complète", () => {
    const outs = trustChecks(capture(page(GOOD_HTML)));
    for (const id of ["trust.https", "trust.phone", "trust.address", "trust.contact_method", "trust.whatsapp", "trust.presentation", "trust.services", "trust.legal", "trust.privacy", "trust.testimonials", "trust.consistency"]) {
      expect(status(outs, id), id).toBe("pass");
    }
    expect(outs.reduce((a, o) => a + o.weight, 0)).toBe(100);
  });

  it("signale les informations commerciales manquantes quand elles ont pu être vérifiées", () => {
    const bare = page(html("<title>Titre assez long ici</title>", `<h1>Bienvenue</h1><p>${"Bienvenue sur notre page. ".repeat(10)}</p>`));
    const outs = trustChecks(capture(bare));
    expect(status(outs, "trust.phone")).toBe("fail");
    expect(status(outs, "trust.address")).toBe("fail");
    expect(status(outs, "trust.contact_method")).toBe("fail");
    expect(status(outs, "trust.legal")).toBe("fail");
    expect(finding(outs, "trust.phone")?.severity).toBe("major");
    expect(finding(outs, "trust.phone")?.recommendation).toMatch(/tel:/);
  });

  it("ne transforme PAS une information non vérifiable en mauvaise note", () => {
    const bare = page(html("<title>Titre assez long ici</title>", `<h1>Bienvenue</h1><p>${"Bienvenue sur notre page. ".repeat(10)}</p>`));
    // une page de contact repérée mais non explorée (limite de pages) : l'absence n'est pas une preuve
    const outs = trustChecks(capture(bare, { unexploredKeyPages: ["https://exemple.fixture.test/contact"] }));
    for (const id of ["trust.phone", "trust.address", "trust.contact_method", "trust.presentation", "trust.services"]) expect(status(outs, id), id).toBe("unknown");
    // une page rendue par JavaScript : rien n'est vérifiable
    const spa = page('<html><head><title>App</title></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
    const spaOuts = trustChecks(capture(spa));
    expect(status(spaOuts, "trust.phone")).toBe("unknown");
    expect(status(spaOuts, "trust.legal")).toBe("unknown");
    expect(status(spaOuts, "trust.https")).toBe("pass");
  });

  it("détecte un site en HTTP comme problème critique", () => {
    const outs = trustChecks(capture(page(GOOD_HTML), { detection: { ...capture(null).detection, https: false, finalUrl: "http://exemple.fixture.test/" } }));
    expect(status(outs, "trust.https")).toBe("fail");
    expect(finding(outs, "trust.https")?.severity).toBe("critical");
  });

  it("compare le téléphone du site à celui de la fiche publique", () => {
    const other = trustChecks(capture(page(GOOD_HTML), { subject: subject({ phoneE164: "+224622999999" }) }));
    expect(status(other, "trust.consistency")).toBe("partial");
    const unknown = trustChecks(capture(page(GOOD_HTML), { subject: subject({ phoneE164: null }) }));
    expect(status(unknown, "trust.consistency")).toBe("unknown");
  });

  it("extrait les numéros guinéens sous plusieurs formats", () => {
    expect(extractPhones("Appelez le 622 12 34 56 ou +224 628 00 11 22, ou 00224 666-77-88-99")).toEqual(expect.arrayContaining(["+224622123456", "+224628001122", "+224666778899"]));
    expect(extractPhones("Année 2024, 12 rue des fleurs")).toEqual([]);
  });
});

describe("Design et expérience utilisateur", () => {
  it("valide une page moderne", () => {
    const outs = designChecks(capture(page(GOOD_HTML)));
    for (const id of ["design.modern_markup", "design.structure", "design.navigation", "design.contrast", "design.palette", "design.readability", "design.cta", "design.services"]) expect(status(outs, id), id).toBe("pass");
    expect(outs.reduce((a, o) => a + o.weight, 0)).toBe(100);
  });

  it("repère un site obsolète : balises <font>, <center>, tableaux imbriqués, Flash, pas de doctype", () => {
    const old = page(`<html><head><title>Vieux site</title></head><body bgcolor="#ccc"><center><font color="red">Bienvenue</font></center>
      <table><tr><td><table><tr><td>menu</td></tr></table></td></tr></table><embed src="intro.swf" type="application/x-shockwave-flash"></body></html>`);
    const outs = designChecks(capture(old));
    expect(status(outs, "design.modern_markup")).toBe("fail");
    const f = finding(outs, "design.modern_markup");
    expect(f?.severity).toBe("major");
    expect(f?.evidence).toMatch(/Flash/);
    expect(f?.evidence).toMatch(/<font>/);
    expect(f?.evidence).toMatch(/tableaux/);
  });

  it("ne note pas la lisibilité ni le contraste sans mesure du navigateur", () => {
    const outs = designChecks(capture(page(GOOD_HTML), { browser: { ok: false, reason: "error", message: "x" } }));
    for (const id of ["design.contrast", "design.palette", "design.readability"]) expect(status(outs, id), id).toBe("unknown");
    expect(status(outs, "design.modern_markup")).toBe("pass"); // les contrôles statiques restent valables
  });

  it("signale texte trop petit, contraste insuffisant, palette dispersée", () => {
    const outs = designChecks(capture(page(GOOD_HTML), { browser: browserOk({ desktop: { text: { chars: 3000, smallChars: 0, medianFontPx: 11 }, contrast: { sampled: 40, failing: 20 }, palette: { distinctColors: 20 } } }) }));
    expect(status(outs, "design.readability")).toBe("fail");
    expect(status(outs, "design.contrast")).toBe("fail");
    expect(status(outs, "design.palette")).toBe("fail");
  });

  it("signale l'absence d'appel à l'action et de menu", () => {
    const outs = designChecks(capture(page(html("<title>Titre assez long ici</title>", `<h1>Bonjour</h1><p>${"texte simple. ".repeat(40)}</p>`)), { browser: browserOk({ desktop: { ctaAboveFold: 0 } }) }));
    expect(status(outs, "design.cta")).toBe("fail");
    expect(status(outs, "design.navigation")).toBe("fail");
  });

  it("n'évalue pas le design d'une page rendue par JavaScript, et l'explique", () => {
    const spa = page('<html><head><title>App</title></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
    const outs = designChecks(capture(spa));
    expect(status(outs, "design.modern_markup")).toBe("unknown");
    expect(status(outs, "design.navigation")).toBe("unknown");
    expect(finding(outs, "design.content_depth")?.title).toMatch(/JavaScript/);
  });
});

describe("Adaptation mobile", () => {
  it("valide un site adaptatif", () => {
    const outs = mobileChecks(capture(page(GOOD_HTML)));
    for (const o of outs) expect(o.status, o.id).toBe("pass");
    expect(outs.reduce((a, o) => a + o.weight, 0)).toBe(100);
  });

  it("détecte un site NON responsive : pas de viewport, débordement, texte et boutons trop petits, images trop larges", () => {
    const old = page(html("<title>Titre assez long ici</title>"));
    const outs = mobileChecks(capture(old, {
      stylesheets: { checked: 1, mediaQueries: 0 },
      browser: browserOk({ mobile: { horizontalOverflow: true, scrollWidth: 1100, overflowingElements: 9, text: { chars: 2000, smallChars: 1500, medianFontPx: 11 }, interactive: { total: 10, small: 8 }, images: { total: 3, widerThanViewport: 2, oversized: [] }, nav: { visibleLinks: 9, menuToggle: false, hasNavElement: false } } }),
    }));
    expect(status(outs, "mobile.viewport")).toBe("fail");
    expect(finding(outs, "mobile.viewport")?.severity).toBe("critical");
    expect(status(outs, "mobile.no_overflow")).toBe("fail");
    expect(finding(outs, "mobile.no_overflow")?.evidence).toMatch(/1100 px/);
    expect(status(outs, "mobile.text")).toBe("fail");
    expect(status(outs, "mobile.tap_targets")).toBe("fail");
    expect(status(outs, "mobile.images")).toBe("fail");
    expect(status(outs, "mobile.responsive_css")).toBe("partial");
  });

  it("ne conclut rien sur le rendu quand le navigateur est indisponible (seuls viewport et CSS restent vérifiés)", () => {
    const outs = mobileChecks(capture(page(GOOD_HTML), { browser: { ok: false, reason: "unavailable", message: "x" } }));
    for (const id of ["mobile.no_overflow", "mobile.text", "mobile.tap_targets", "mobile.images", "mobile.navigation"]) expect(status(outs, id), id).toBe("unknown");
    expect(status(outs, "mobile.viewport")).toBe("pass");
  });
});

describe("Performance", () => {
  it("valide un site rapide et léger", () => {
    const outs = performanceChecks(capture(page(GOOD_HTML)));
    for (const o of outs) expect(o.status, o.id).toBe("pass");
    expect(outs.reduce((a, o) => a + o.weight, 0)).toBe(100);
  });

  it("signale un site lent (serveur, chargement)", () => {
    const slow = performanceChecks(capture(page(GOOD_HTML, { timings: { ttfbMs: 3200, totalMs: 4000 } }), { browser: browserOk({ loadMs: 9000 }) }));
    expect(status(slow, "perf.ttfb")).toBe("fail");
    expect(status(slow, "perf.load_time")).toBe("fail");
    expect(finding(slow, "perf.ttfb")?.evidence).toMatch(/3200 ms/);
  });

  it("signale une page lourde, des images trop lourdes et des ressources bloquantes", () => {
    const resources = [
      { url: "https://exemple.fixture.test/", type: "document" as const, status: 200, bytes: 30000, contentType: "text/html", cacheControl: null, compressed: false },
      { url: "https://exemple.fixture.test/hero.jpg", type: "image" as const, status: 200, bytes: 2_400_000, contentType: "image/jpeg", cacheControl: null, compressed: false },
      { url: "https://exemple.fixture.test/g2.png", type: "image" as const, status: 200, bytes: 900_000, contentType: "image/png", cacheControl: null, compressed: false },
      { url: "https://exemple.fixture.test/g3.jpg", type: "image" as const, status: 200, bytes: 700_000, contentType: "image/jpeg", cacheControl: null, compressed: false },
      { url: "https://exemple.fixture.test/a.js", type: "script" as const, status: 200, bytes: 90000, contentType: "text/javascript", cacheControl: null, compressed: false },
    ];
    const blocking = page(html('<title>Titre assez long ici</title><script src="/1.js"></script><script src="/2.js"></script><script src="/3.js"></script><script src="/4.js"></script>'), { headers: {}, htmlBytes: { transferred: 60000, decoded: 60000 } });
    const outs = performanceChecks(capture(blocking, { browser: browserOk({ resources }) }));
    expect(status(outs, "perf.page_weight")).toBe("fail");
    expect(status(outs, "perf.heavy_images")).toBe("fail");
    expect(status(outs, "perf.render_blocking")).toBe("fail");
    expect(status(outs, "perf.compression")).toBe("fail");
    expect(status(outs, "perf.caching")).toBe("fail");
  });

  it("n'invente aucune mesure sans navigateur ; utilise PageSpeed Insights seulement s'il est fourni", () => {
    const noBrowser = performanceChecks(capture(page(GOOD_HTML), { browser: { ok: false, reason: "error", message: "x" } }));
    for (const id of ["perf.page_weight", "perf.requests", "perf.heavy_images", "perf.load_time"]) expect(status(noBrowser, id), id).toBe("unknown");
    expect(status(noBrowser, "perf.ttfb")).toBe("pass");
    const withPsi = performanceChecks(capture(page(GOOD_HTML), { psi: { performanceScore: 35, lcpMs: 6200, cls: 0.31, tbtMs: null, fieldDataAvailable: false } }));
    expect(status(withPsi, "perf.load_time")).toBe("fail");
    expect(finding(withPsi, "perf.load_time")?.evidence).toMatch(/35\/100/);
  });
});
