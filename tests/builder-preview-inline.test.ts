import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { inlinePreviewAssets, previewCsp, resolveAsset } from "@/agents/website-builder/preview-inline";

/** Aperçu intégré : feuille de style et script placés dans la page, autorisés par empreinte ; jamais de permission générale. Données fictives. */
const sha = (t: string) => `'sha256-${createHash("sha256").update(t, "utf8").digest("base64")}'`;
const CSS = ":root{--ink:#201a18}.demo-bar{background:var(--ink)}";
const JS = "(function(){document.documentElement.classList.add('js')})();";
const PAGE = '<!doctype html><html><head><title>T</title><link rel="icon" href="assets/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="assets/site.css"><script src="assets/site.js" defer></script></head><body><h1>Titre</h1></body></html>';
const files: Record<string, string> = { "assets/site.css": CSS, "assets/site.js": JS };
const read = async (p: string) => files[p] ?? null;

describe("resolveAsset", () => {
  it("résout les liens relatifs depuis la page ; refuse tout ce qui sort du site ou n'est pas relatif", () => {
    expect(resolveAsset("index.html", "assets/site.css")).toBe("assets/site.css");
    expect(resolveAsset("contact/index.html", "../assets/site.css")).toBe("assets/site.css");
    expect(resolveAsset("a/b/index.html", "../../assets/site.js")).toBe("assets/site.js");
    for (const bad of ["../../etc/passwd", "/assets/site.css", "//evil.test/x.css", "https://evil.test/x.css", "javascript:alert(1)", "assets\\site.css", "assets/site.css?x=1", "assets/site.css#a", "a b.css"]) {
      expect(resolveAsset("index.html", bad), bad).toBeNull();
    }
    expect(resolveAsset("index.html", "../x.css")).toBeNull();
  });
});

describe("inlinePreviewAssets", () => {
  it("place la feuille de style dans la page et le script en fin de <body> (exécution après l'analyse), avec leurs empreintes exactes", async () => {
    const r = await inlinePreviewAssets(PAGE, "index.html", read);
    expect(r.html).toContain(`<style>${CSS}</style>`);
    expect(r.html).not.toContain('<link rel="stylesheet"');
    expect(r.html).not.toContain("<script src=");
    expect(r.html).toMatch(new RegExp(`<script>${JS.replace(/[()]/g, "\\$&")}</script>\\s*</body>`)); // juste avant </body>
    expect(r.html).toContain('<link rel="icon" href="assets/favicon.svg"'); // autres balises inchangées
    expect(r.styleHashes).toEqual([sha(CSS)]);
    expect(r.scriptHashes).toEqual([sha(JS)]);
  });

  it("la CSP reçoit seulement ces empreintes : aucune permission générale n'est ajoutée", async () => {
    const r = await inlinePreviewAssets(PAGE, "index.html", read);
    const base = "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' data:; font-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
    const csp = previewCsp(base, r);
    expect(csp).toContain(`style-src 'self' ${sha(CSS)};`);
    expect(csp).toContain(`script-src 'self' ${sha(JS)};`);
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(previewCsp(base, { styleHashes: [], scriptHashes: [] })).toBe(base); // rien d'inséré : politique inchangée
  });

  it("page d'un sous-dossier : lien relatif résolu depuis son propre dossier", async () => {
    const page = PAGE.replace('href="assets/site.css"', 'href="../assets/site.css"').replace('src="assets/site.js"', 'src="../assets/site.js"');
    const r = await inlinePreviewAssets(page, "contact/index.html", read);
    expect(r.html).toContain(`<style>${CSS}</style>`);
    expect(r.scriptHashes).toEqual([sha(JS)]);
  });

  it("contenu dangereux, fichier absent, trop gros ou lien externe : la balise d'origine reste, rien n'est autorisé dans la CSP", async () => {
    const hostile: Record<string, string> = { "assets/site.css": "a{}</style><script>alert(1)</script>", "assets/site.js": "x();</script><script>alert(1)</script>" };
    const r1 = await inlinePreviewAssets(PAGE, "index.html", async (p) => hostile[p] ?? null);
    expect(r1.html).toBe(PAGE);
    expect(r1.styleHashes).toEqual([]);
    expect(r1.scriptHashes).toEqual([]);
    const r2 = await inlinePreviewAssets(PAGE, "index.html", async () => null);
    expect(r2.html).toBe(PAGE);
    const big = "a".repeat(300_001);
    expect((await inlinePreviewAssets(PAGE, "index.html", async (p) => (p.endsWith("css") ? big : JS))).styleHashes).toEqual([]);
    const external = '<link rel="stylesheet" href="https://evil.test/x.css"><script src="//evil.test/x.js" defer></script>';
    expect((await inlinePreviewAssets(external, "index.html", read)).html).toBe(external);
    expect((await inlinePreviewAssets('<script src="assets/site.js" defer></script><!-- <!-- -->', "index.html", async () => "<!-- piège")).scriptHashes).toEqual([]);
  });

  it("page sans </body> : le script est ajouté à la fin ; une page sans ressource reste identique", async () => {
    const r = await inlinePreviewAssets('<p>x</p><script src="assets/site.js" defer></script>', "index.html", read);
    expect(r.html).toBe(`<p>x</p>\n<script>${JS}</script>`);
    expect((await inlinePreviewAssets("<p>rien</p>", "index.html", read)).html).toBe("<p>rien</p>");
  });
});
