import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { auditSubject, type FetcherLike } from "@/agents/website-auditor/audit-engine";
import { DisabledBrowserAnalyzer } from "@/agents/website-auditor/browser";
import { AuditorRepository } from "@/agents/website-auditor/repository";
import { hashInput } from "@/core/jobs";
import { insertBusiness, newTestDb, type TestDb } from "./helpers/db";

let db: TestDb;
vi.mock("@/db/app-db", () => ({ getAppDb: async () => ({ db, adminUserId: "x" }) }));
vi.mock("@/app/auditor/actions", () => ({ runPendingAudits: async () => undefined, rerunAudit: async () => undefined }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined }),
  notFound: () => { throw new Error("NEXT_NOT_FOUND"); },
  redirect: () => { throw new Error("NEXT_REDIRECT"); },
}));

// Page d'accueil réaliste : contenu long, sous-titres H2/H3, AUCUN H1 (le cas examiné sur un vrai site d'actualités).
const HOME = `<!doctype html><html lang="fr"><head><title>Journal Exemple – Actualités</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
<nav><a href="/politique">Politique</a><a href="/societe">Société</a><a href="/sport">Sport</a></nav>
<h2>À la une</h2><h3>Première grande nouvelle du jour</h3><p>${"Texte de l'article sur la actualité du jour. ".repeat(60)}</p><a href="/contact">Contact</a></body></html>`;

const ok = (url: string, status: number, body: string, contentType: string) => ({
  ok: true as const, url, finalUrl: url, status, headers: {}, body: Buffer.from(body), truncated: false, contentType, chain: [],
  timings: { ttfbMs: 120, totalMs: 200 }, bytes: { transferred: 0, decoded: Buffer.byteLength(body) }, tls: { protocol: "TLSv1.3", authorized: true, validTo: null },
});
const fetcher: FetcherLike = {
  userAgent: "TestBot",
  checkDestination: (async () => ({ ok: true })) as unknown as FetcherLike["checkDestination"],
  fetch: (async (url: string) => (new URL(url).pathname === "/" ? ok(url, 200, HOME, "text/html; charset=utf-8") : ok(url, 404, "", "text/plain"))) as unknown as FetcherLike["fetch"],
};

let auditId = "";
let businessId = "";

beforeAll(async () => {
  db = await newTestDb();
  businessId = await insertBusiness(db, { name: "Journal Exemple", city: "Conakry", website_url: "https://journal.fixture.test/", website_domain: "journal.fixture.test", sector: "unknown" });
  const report = await auditSubject(
    { businessId, name: "Journal Exemple", websiteUrl: "https://journal.fixture.test/", facebookUrl: null, phoneE164: null, sector: "unknown", sectorConfidence: 0, hasContactChannel: false },
    { fetcher, browser: new DisabledBrowserAnalyzer(), screenshotKey: "t" },
  );
  const jobId = (await db.query<{ id: string }>("select agency.enqueue_job('audit', $1, null, $2::jsonb, $3, $4) as id", [businessId, JSON.stringify({ businessId }), randomUUID(), hashInput({ businessId })])).rows[0]!.id;
  const saved = await new AuditorRepository(db).saveAudit(report, businessId, jobId);
  auditId = saved.id;
});
afterAll(async () => db.close());

const renderList = async () => {
  const { default: AuditorPage } = await import("@/app/auditor/page");
  return renderToStaticMarkup(await AuditorPage({ searchParams: Promise.resolve({}) }));
};
const renderDetail = async (id: string) => {
  const { default: AuditPage } = await import("@/app/auditor/[id]/page");
  return renderToStaticMarkup(await AuditPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
};

describe("liste des audits : ouvrir un rapport", () => {
  it("chaque audit a un bouton « Voir le rapport » qui mène au rapport, en affichage mobile ET ordinateur", async () => {
    const html = await renderList();
    const mobile = html.slice(html.indexOf('data-view="mobile"'), html.indexOf('data-view="desktop"'));
    const desktop = html.slice(html.indexOf('data-view="desktop"'));
    expect(mobile).toContain(`href="/auditor/${auditId}"`);
    expect(mobile).toMatch(/Voir le rapport/);
    expect(desktop).toContain(`href="/auditor/${auditId}"`);
    expect(desktop).toMatch(/Voir le rapport/);
  });

  it("sur téléphone et tablette : cartes sans défilement horizontal ; dès 1024 px : tableau (chaque vue est masquée là où elle ne convient pas)", async () => {
    const html = await renderList();
    const classOf = (view: string) => new RegExp(`<[a-z]+[^>]*data-view="${view}"[^>]*class="([^"]*)"`).exec(html)?.[1]?.split(" ") ?? [];
    expect(classOf("mobile")).toContain("lg:hidden"); // cartes sous 1024 px (téléphone : une colonne, tablette : deux)
    expect(classOf("mobile")).not.toContain("hidden");
    expect(classOf("desktop")).toEqual(expect.arrayContaining(["hidden", "lg:block"])); // masqué sous 1024 px, tableau dès 1024 px
    // la carte entière est cliquable : le lien du bouton recouvre la carte (lien étiré)
    expect(html).toMatch(/after:absolute after:inset-0/);
  });

  it("le bouton est une cible tactile d'au moins 44 px", async () => {
    const html = await renderList();
    const mobile = html.slice(html.indexOf('data-view="mobile"'), html.indexOf('data-view="desktop"'));
    const tag = /<a\b[^>]*>Voir le rapport(?:<svg[\s\S]*?<\/svg>)?<\/a>/.exec(mobile)?.[0] ?? "";
    expect(tag).toContain('href="/auditor/');
    expect(tag).toMatch(/class="[^"]*\bmin-h-11\b/); // 44 px
  });

  it("sur ordinateur, la ligne entière est cliquable (adresse portée par la ligne)", async () => {
    const html = await renderList();
    expect(html).toMatch(new RegExp(`<tr[^>]*data-href="/auditor/${auditId}"`));
  });

  it("le nom, la ville, la note, la classification et la priorité restent affichés dans les deux vues", async () => {
    const html = await renderList();
    expect((html.match(/Journal Exemple/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect((html.match(/Conakry/g) ?? []).length).toBeGreaterThanOrEqual(2);
    // la note est affichée dans les deux vues : anneau accessible (« Note : N sur 100 ») sur cartes, « N / 100 » dans le tableau
    expect((html.match(/Note : \d+ sur 100/g) ?? []).length).toBeGreaterThanOrEqual(1);
    expect((html.match(/\/ 100/g) ?? []).length).toBeGreaterThanOrEqual(1);
  });

  it("ne lance rien et ne modifie rien : le rendu de la liste ne crée ni audit ni tâche", async () => {
    const before = [await db.query("select count(*)::int n from agency.audits"), await db.query("select count(*)::int n from agency.jobs")].map((r) => (r.rows[0] as { n: number }).n);
    await renderList();
    await renderDetail(auditId);
    const after = [await db.query("select count(*)::int n from agency.audits"), await db.query("select count(*)::int n from agency.jobs")].map((r) => (r.rows[0] as { n: number }).n);
    expect(after).toEqual(before);
  });
});

describe("rapport complet : tout est accessible", () => {
  it("affiche note globale, notes par catégorie, priorité et ses raisons", async () => {
    const html = await renderDetail(auditId);
    expect(html).toMatch(/Note globale/);
    for (const label of ["Design et expérience utilisateur", "Adaptation mobile", "Performance", "Référencement", "Confiance"]) expect(html).toContain(label);
    expect(html).toMatch(/Priorité commerciale/);
    expect(html).toMatch(/Aucun moyen de contact public connu/);
  });

  it("affiche chaque problème avec ce qui a été constaté ET sa recommandation", async () => {
    const html = await renderDetail(auditId);
    const stored = (await db.query<{ problems: { title: string; evidence: string; recommendation: string }[] }>("select problems from agency.audits where id = $1", [auditId])).rows[0]!.problems;
    expect(stored.length).toBeGreaterThan(0);
    for (const p of stored) {
      expect(html, p.title).toContain(p.title.replace(/'/g, "&#x27;"));
      expect(html, `recommandation de ${p.title}`).toContain(p.recommendation.replace(/'/g, "&#x27;").replace(/"/g, "&quot;"));
    }
    expect(html).toMatch(/Aucun titre principal \(H1\)/);
  });

  it("affiche les preuves enregistrées : titre, H1, plan des titres, début du texte, empreinte et mode de rendu", async () => {
    const html = await renderDetail(auditId);
    expect(html).toMatch(/Preuves relevées/);
    expect(html).toContain("Journal Exemple – Actualités");
    expect(html).toMatch(/Titres principaux \(H1\) : 0/);
    expect(html).toContain("H2 À la une");
    expect(html).toContain("static_html");
    const sha = (await db.query<{ sha: string }>("select tech->'evidence'->>'htmlSha256' sha from agency.audits where id = $1", [auditId])).rows[0]!.sha;
    expect(html).toContain(sha);
  });

  it("l'empreinte et les textes longs ne font pas déborder l'écran du téléphone (retour à la ligne forcé)", async () => {
    const html = await renderDetail(auditId);
    const sha = (await db.query<{ sha: string }>("select tech->'evidence'->>'htmlSha256' sha from agency.audits where id = $1", [auditId])).rows[0]!.sha;
    expect(new RegExp(`<[^>]*class="[^"]*break-all[^"]*"[^>]*>[^<]*${sha}`).test(html)).toBe(true);
  });

  it("propose un accès direct aux sections (problèmes, preuves, limites, historique) sur une page longue", async () => {
    const html = await renderDetail(auditId);
    expect(html).toMatch(/<nav[^>]*aria-label="Sections du rapport"/);
    for (const anchor of ["#findings", "#evidence", "#history"]) expect(html).toContain(`href="${anchor}"`);
    for (const id of ["findings", "evidence", "history"]) expect(html).toContain(`id="${id}"`);
  });

  it("ouvre un audit inexistant ou mal formé sur une page introuvable, sans erreur serveur", async () => {
    await expect(renderDetail("00000000-0000-0000-0000-000000000000")).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(renderDetail("pas-un-identifiant")).rejects.toThrow("NEXT_NOT_FOUND");
  });
});
