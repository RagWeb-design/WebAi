import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PlaywrightSiteBrowser, VIEWPORTS } from "@/agents/website-builder/browser";
import { finalizeConfig, planSite } from "@/agents/website-builder/planner";
import { renderSite, type SiteFile } from "@/agents/website-builder/render";
import { LocalScreenshotStore } from "@/agents/website-auditor/screenshots";
import { SCENARIOS, realDossier, startFixtureServer, type FixtureServer, type ScenarioName } from "./helpers/builder";

let fx: FixtureServer;
let shotDir = "";
let browser: PlaywrightSiteBrowser;
let store: LocalScreenshotStore;
beforeAll(async () => {
  fx = await startFixtureServer();
  shotDir = mkdtempSync(join(tmpdir(), "builder-shots-"));
  store = new LocalScreenshotStore(shotDir);
  browser = new PlaywrightSiteBrowser(store);
}, 60_000);
afterAll(async () => {
  await browser.close();
  await fx.close();
  rmSync(shotDir, { recursive: true, force: true });
});

const ID = "11111111-1111-4111-8111-111111111111";
async function files(name: ScenarioName | "pauvre", mode: "review" | "share" = "share") {
  const d = await realDossier(fx, name);
  return renderSite(finalizeConfig(planSite({ dossier: d.dossier, businessName: d.businessName }), ID), mode);
}
const run = (f: SiteFile[], mode: "review" | "share" = "share", key = "test-key-0001") => browser.validate({ files: f, mode, screenshotKey: key, timeoutMs: 90_000 });
const fails = (r: Awaited<ReturnType<typeof run>>) => r.checks.filter((c) => c.status === "fail");

describe("Validation dans un vrai Chromium : sites générés (serveur local, aucun accès réseau)", () => {
  for (const name of ["restaurant", "hotel", "cabinet", "boutique", "services", "pauvre"] as const) {
    it(`${name} : aucun échec à 390, 768 et 1280 px (débordement, menu, navigation, liens, images, formulaire, console)`, async () => {
      const r = await run(await files(name), "share", `t-${name}-share`);
      expect(r.reason).toBeNull();
      expect(r.ok).toBe(true);
      expect(fails(r)).toEqual([]);
      const ids = r.checks.map((c) => c.id);
      for (const vp of VIEWPORTS) expect(ids).toContain(`responsive.${vp.label}`);
      expect(ids).toEqual(expect.arrayContaining(["navigation.toggle.mobile", "navigation.open.mobile", "navigation.close.mobile", "navigation.toggle.tablet", "navigation.desktop.desktop", "navigation.links", "accessibility.keyboard", "images.rendered.mobile", "console.errors.desktop"]));
      expect(r.checks.find((c) => c.id === "forms.demo-behaviour" || c.id === "responsive.desktop")?.status).toBe("pass");
      expect(r.checks.filter((c) => c.id.startsWith("security.no-foreign-requests")).every((c) => c.status === "pass")).toBe(true);
      // mesures de performance réelles
      expect(r.metrics.map((m) => m.viewport)).toEqual(["mobile", "tablet", "desktop"]);
      for (const m of r.metrics) { expect(m.cls).toBeLessThan(0.1); expect(m.requests).toBeLessThanOrEqual(8); expect(m.transferredBytes).toBeGreaterThan(1000); }
    }, 120_000);
  }

  it("le formulaire de démonstration est testé (saisie, envoi, message, aucune requête) sur la page contact", async () => {
    const r = await run(await files("restaurant"), "share", "t-form-0001");
    const c = r.checks.find((x) => x.id === "forms.demo-behaviour");
    expect(c).toMatchObject({ status: "pass", page: "contact/index.html" });
  }, 120_000);

  it("produit des captures d'écran des trois formats, relisibles depuis le stockage", async () => {
    const r = await run(await files("hotel"), "share", "t-shots-0001");
    expect(r.screenshots.map((s) => `${s.mode}-${s.viewport}`)).toEqual(["share-mobile", "share-tablet", "share-desktop"]);
    for (const s of r.screenshots) {
      const data = await store.read(s.path);
      expect(data, s.path).not.toBeNull();
      expect(data![0]).toBe(0xff); // JPEG
      expect(data!.length).toBeGreaterThan(5_000);
    }
  }, 120_000);

  it("la version interne montre les emplacements « À confirmer » sans casser la mise en page", async () => {
    const r = await run(await files("pauvre", "review"), "review", "t-review-0001");
    expect(fails(r)).toEqual([]);
    expect(r.screenshots.every((s) => s.mode === "review")).toBe(true);
  }, 120_000);
});

describe("La validation détecte réellement les défauts (sites volontairement défectueux)", () => {
  const patched = async (fn: (f: SiteFile) => SiteFile | null) => (await files("cabinet")).flatMap((f) => { const x = fn(f); return x ? [x] : []; });
  const edit = (path: string, from: string | RegExp, to: string) => (f: SiteFile): SiteFile => (f.path === path ? { ...f, content: Buffer.from(f.content.toString().replace(from, to)) } : f);

  it("débordement horizontal sur mobile", async () => {
    const f = (await patched((x) => x)).map(edit("assets/site.css", "section{", ".wrap{min-width:900px}section{"));
    const r = await run(f, "share", "t-over-00001");
    expect(fails(r).map((c) => c.id)).toContain("responsive.overflow.mobile");
  }, 120_000);

  it("requête vers un serveur tiers (bloquée et signalée)", async () => {
    const f = (await patched((x) => x)).map(edit("index.html", "</main>", '<img src="https://tiers.example/pixel.png" alt="pixel" width="1" height="1"></main>'));
    const r = await run(f, "share", "t-foreign-001");
    // la politique CSP du site (img-src 'self') bloque déjà la requête ; le navigateur de validation refuserait de toute façon
    expect(fails(r).map((c) => c.id)).toEqual(expect.arrayContaining(["images.rendered.mobile", "console.errors.mobile"]));
    expect(fails(r).find((c) => c.id === "console.errors.mobile")!.detail).toMatch(/Content Security Policy|blocked/i);
  }, 120_000);

  it("erreur de script, image introuvable et lien brisé", async () => {
    const f = (await patched((x) => x)).map(edit("assets/site.js", "(function () {", "(function () { null.oups;")).map(edit("index.html", "</main>", '<img src="assets/absente.png" alt="absente" width="10" height="10"></main>'));
    const r = await run(f, "share", "t-script-0001");
    const ids = fails(r).map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["console.errors.desktop"]));
    expect(ids.some((i) => i.startsWith("images.rendered") || i.startsWith("navigation.responses"))).toBe(true);
  }, 120_000);

  it("menu mobile cassé (script retiré) : détecté ; chemin de capture invalide refusé ; navigateur indisponible expliqué", async () => {
    const noJs = (await patched((x) => x)).map(edit("assets/site.js", /[\s\S]*/, "/* vide */"));
    const r = await run(noJs, "share", "t-nojs-00001");
    expect(fails(r).map((c) => c.id)).toEqual(expect.arrayContaining(["console.script-ran"]));
    const bad = await run(await patched((x) => x), "share", "../évasion");
    expect(bad).toMatchObject({ ok: false, reason: expect.stringMatching(/invalide/) });
    const broken = new PlaywrightSiteBrowser({ save: async () => { throw new Error("disque plein"); }, read: async () => null });
    const r2 = await broken.validate({ files: await patched((x) => x), mode: "share", screenshotKey: "t-broken-0001", timeoutMs: 60_000 });
    await broken.close();
    expect(r2.ok).toBe(false);
    expect(r2.reason).toMatch(/indisponible ou en erreur/);
  }, 180_000);
});
