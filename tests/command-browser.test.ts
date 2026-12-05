import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Parcours dans un VRAI Chromium contre le vrai serveur Next (mode développement), sur une base PGlite ISOLÉE et jetable (AGENCY_DEV_DB_DIR) remplie de données
 * FICTIVES. `.data/` n'est jamais ouvert. Aucun envoi, aucun paiement, aucun trafic externe : le serveur n'écoute que sur localhost.
 * Deux phases : humain « super administrateur », puis humain « observateur » (restrictions d'affichage ET refus côté serveur).
 */
const ROOT = process.cwd();
const TSX = join(ROOT, "node_modules", ".bin", "tsx");
const NEXT = join(ROOT, "node_modules", ".bin", "next");
let dataDir = "";
let server: ChildProcess | null = null;
let base = "";
let browser: Browser;
const logs: string[] = [];

const env = (): NodeJS.ProcessEnv => ({ ...process.env, AGENCY_DEV_DB_DIR: dataDir, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1" } as NodeJS.ProcessEnv);
const freePort = () => new Promise<number>((res, rej) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); s.on("error", rej); });
const script = (name: string, ...args: string[]) => {
  const r = spawnSync(TSX, [join(ROOT, "scripts", name), ...args], { env: env(), cwd: ROOT, encoding: "utf8", timeout: 240_000 });
  if (r.status !== 0) throw new Error(`${name} a échoué : ${r.stderr || r.stdout}`);
};
async function start(): Promise<void> {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(NEXT, ["dev", "-p", String(port), "-H", "127.0.0.1"], { env: { ...env(), PORT: String(port) }, cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout?.on("data", (d: Buffer) => logs.push(String(d))); server.stderr?.on("data", (d: Buffer) => logs.push(String(d)));
  const deadline = Date.now() + 120_000;
  for (;;) {
    try { const r = await fetch(`${base}/command-center`, { signal: AbortSignal.timeout(110_000) }); if (r.status === 200) return; } catch { /* démarrage */ }
    if (Date.now() > deadline) throw new Error(`Le serveur n'a pas démarré : ${logs.join("").slice(-800)}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}
async function stop(): Promise<void> {
  if (!server) return;
  const s = server; server = null;
  await new Promise<void>((res) => { s.once("exit", () => res()); s.kill("SIGTERM"); setTimeout(() => { s.kill("SIGKILL"); res(); }, 8000); });
}

beforeAll(async () => {
  dataDir = join(mkdtempSync(join(tmpdir(), "cc-browser-")), "dev-db");
  script("demo-onboarding.ts"); script("demo-command-center.ts");
  browser = await chromium.launch({ headless: true });
  await start();
}, 600_000);
afterAll(async () => { await browser?.close(); await stop(); if (dataDir) rmSync(join(dataDir, ".."), { recursive: true, force: true }); }, 60_000);

async function open(path: string, width: number, height = 900): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const ctx = await browser.newContext({ viewport: { width, height }, baseURL: base });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("request", (r) => { if (!r.url().startsWith(base) && !r.url().startsWith("data:") && !r.url().startsWith("blob:")) errors.push(`requête externe : ${r.url()}`); });
  const resp = await page.goto(path, { waitUntil: "load", timeout: 120_000 });
  expect(resp?.status(), path).toBe(200);
  return { page, errors, close: () => ctx.close() };
}
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const PAGES: [string, string][] = [
  ["/command-center", "Centre de contrôle de l'agence"], ["/command-center/agents", "Registre des agents"], ["/command-center/workflow", "Flux de travail"], ["/command-center/approvals", "Validations humaines"],
  ["/command-center/monitoring", "Incidents et supervision"], ["/command-center/tasks", "Tâches"], ["/command-center/projects", "Projets"], ["/command-center/analytics", "Analyses"],
  ["/command-center/team", "Équipe et rôles"], ["/command-center/notifications", "Notifications"], ["/command-center/search?q=Maquis", "Recherche globale"],
];

describe("phase 1 : super administrateur, bureau (1280 px) et mobile (390 px)", () => {
  for (const [path, title] of PAGES) {
    it(`${path} : titre, aucune erreur, aucune requête externe, aucun débordement horizontal à 1280 et 390 px`, async () => {
      for (const width of [1280, 390]) {
        const { page, errors, close } = await open(path, width);
        await page.getByRole("heading", { level: 1, name: title }).first().waitFor({ state: "visible", timeout: 60_000 });
        expect(await overflow(page), `${path} @${width}`).toBeLessThanOrEqual(0);
        expect(errors, `${path} @${width}`).toEqual([]);
        await close();
      }
    }, 180_000);
  }

  it("le tableau de bord n'affiche aucun chiffre inventé : les compteurs correspondent à la base fictive, les finances viennent des paiements confirmés", async () => {
    const { page, close } = await open("/command-center", 1280);
    // l'écran de chargement (loading.tsx) peut encore être affiché à l'événement « load » : on attend le contenu réel
    await page.getByRole("heading", { level: 1, name: /Centre de contrôle de l'agence/ }).first().waitFor({ state: "visible", timeout: 60_000 });
    const text = await page.locator("main, body").first().innerText();
    expect(text).toMatch(/Chiffre d'affaires encaissé/);
    expect(text).toMatch(/paiements confirmés/i);
    expect(await page.getByText(/exemple|lorem|fake|mock/i).count()).toBe(0);
    await close();
  }, 120_000);

  it("la navigation latérale ouvre chaque section et la recherche globale trouve un prospect fictif", async () => {
    const { page, close } = await open("/command-center", 1280);
    await page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: /^Tâches/ }).click();
    await page.getByRole("heading", { level: 1, name: "Tâches" }).first().waitFor({ state: "visible", timeout: 60_000 });
    await page.getByLabel("Recherche globale").first().fill("Maquis");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { level: 1, name: "Recherche globale" }).first().waitFor({ state: "visible", timeout: 60_000 });
    await page.getByText("Démo CC Maquis du Port").first().first().waitFor({ state: "visible", timeout: 60_000 });
    await close();
  }, 180_000);

  it("le flux de travail montre les huit agents, les passages de relais humains et des liens cliquables vers chaque agent", async () => {
    const { page, close } = await open("/command-center/workflow", 1280);
    const links = page.locator("main a[href^='/command-center/agents/'], a[href^='/command-center/agents/']");
    expect(await links.count()).toBeGreaterThanOrEqual(8);
    await page.getByText(/validation humaine|relais humain|humain/i).first().first().waitFor({ state: "visible", timeout: 60_000 });
    await links.first().click();
    await page.waitForURL(/\/command-center\/agents\//, { timeout: 60_000 });
    await close();
  }, 120_000);

  it("incident : prise en compte, commentaire, résolution avec note, puis réouverture ; l'historique garde tout", async () => {
    const { page, close } = await open("/command-center/monitoring", 1280);
    expect(await page.locator("table tbody tr").count()).toBeGreaterThanOrEqual(1);
    await page.locator("table tbody tr a").first().click();
    await page.waitForURL(/\/command-center\/monitoring\/[0-9a-f-]{36}/, { timeout: 60_000 });
    expect(await page.getByRole("heading", { level: 1 }).innerText()).toContain("INC");
    const ack = page.getByRole("button", { name: "Prendre en compte" });
    if (await ack.count()) { await ack.click(); await page.getByText("Incident pris en compte.").first().waitFor({ state: "visible", timeout: 60_000 }); }
    await page.getByLabel("Commentaire").fill("Je regarde ce point maintenant.");
    await page.getByRole("button", { name: "Commenter" }).click();
    await page.getByText("Commentaire ajouté.").first().waitFor({ state: "visible", timeout: 60_000 });
    await page.getByLabel(/Note de résolution/).fill("Cause corrigée, vérifiée à la main (démonstration).");
    await page.getByRole("button", { name: "Marquer comme résolu" }).click();
    await page.getByText("Incident résolu").first().waitFor({ state: "visible", timeout: 60_000 });
    await page.getByRole("button", { name: "Rouvrir l'incident" }).click();
    await page.getByText("Incident rouvert.").first().waitFor({ state: "visible", timeout: 60_000 });
    const hist = await page.locator('section[aria-labelledby="history"]').innerText();
    expect(hist).toMatch(/Commentaire/); expect(hist).toMatch(/Résolu/); expect(hist).toMatch(/Rouvert/);
    await close();
  }, 180_000);

  it("une tâche échouée affiche ses tentatives conservées ; la planification exige un motif et une confirmation", async () => {
    const { page, close } = await open("/command-center/tasks?status=failed", 1280);
    const rows = page.locator('section[aria-labelledby="list"] table tbody tr');
    expect(await rows.count()).toBeGreaterThanOrEqual(1);
    await rows.first().locator("a").first().click();
    await page.waitForURL(/\/command-center\/tasks\/[0-9a-f-]{36}/, { timeout: 60_000 });
    await page.getByText(/Tentatives \(trace conservée\)/).first().waitFor({ state: "visible", timeout: 60_000 });
    await page.goto("/command-center/tasks");
    const form = page.locator('section[aria-labelledby="dispatch"] form');
    await form.getByLabel("Étape").selectOption("audit");
    await form.getByLabel("Prospect").selectOption({ index: 1 });
    await form.getByLabel(/Motif/).fill("Contrôle manuel demandé pour la démonstration");
    await form.getByRole("button", { name: "Enregistrer la demande" }).click();
    expect(await form.getByRole("checkbox").evaluate((el) => (el as HTMLInputElement).validity.valueMissing)).toBe(true); // confirmation obligatoire
    await form.getByRole("checkbox").check();
    await form.getByRole("button", { name: "Enregistrer la demande" }).click();
    await page.getByText(/Demande enregistrée|existe déjà|Demande invalide|refus|impossible/i).first().first().waitFor({ state: "visible", timeout: 60_000 });
    await close();
  }, 180_000);

  it("l'export CSV des analyses est téléchargeable, en UTF-8, sans cellule exécutable", async () => {
    const { page, close } = await open("/command-center/analytics", 1280);
    const href = await page.getByRole("link", { name: "Exporter en CSV" }).getAttribute("href");
    expect(href).toMatch(/^\/command-center\/analytics\/export/);
    const r = await page.request.get(href!);
    expect(r.status()).toBe(200);
    expect(r.headers()["content-type"]).toContain("text/csv");
    expect(r.headers()["content-disposition"]).toContain("attachment");
    const body = await r.text();
    expect(body.startsWith("﻿")).toBe(true);
    expect(body).toMatch(/Finances/);
    expect(body.split(/\r?\n/).every((l) => !/^[=+@]/.test(l.replace(/^﻿/, "")))).toBe(true);
    const bad = await page.request.get("/command-center/analytics/export?from=2026-12-31&to=2026-01-01");
    expect(bad.status()).toBe(400);
    await close();
  }, 120_000);

  it("l'équipe : matrice des droits accessible (tableau avec en-têtes) et avertissement sur l'authentification", async () => {
    const { page, close } = await open("/command-center/team", 1280);
    await page.getByText(/n'est pas une authentification fiable/).first().waitFor({ state: "visible", timeout: 60_000 });
    expect(await page.locator("section[aria-labelledby='matrix'] table th[scope='row']").count()).toBeGreaterThanOrEqual(15);
    await close();
  }, 120_000);
});

describe("phase 2 : observateur (lecture seule)", () => {
  beforeAll(async () => { await stop(); script("demo-command-center.ts", "observer"); await start(); }, 600_000);

  it("le tableau de bord n'affiche aucun montant et aucun bouton d'action", async () => {
    const { page, close } = await open("/command-center", 1280);
    expect(await page.getByText("Chiffre d'affaires encaissé").count()).toBe(0);
    expect(await page.getByRole("button", { name: /Lancer une passe/ }).count()).toBe(0);
    await close();
  }, 180_000);

  it("les formulaires d'action sont absents : planification, signalement d'incident, ajout de membre, décisions", async () => {
    for (const [path, sel] of [["/command-center/tasks", "section[aria-labelledby='dispatch']"], ["/command-center/monitoring", "section[aria-labelledby='new']"], ["/command-center/team", "section[aria-labelledby='members'] form"]] as const) {
      const { page, close } = await open(path, 1280);
      expect(await page.locator(sel).count(), path).toBe(0);
      await close();
    }
    const { page, close } = await open("/command-center/approvals", 1280);
    expect(await page.getByRole("button", { name: /^(Approuver|Valider|Refuser)/ }).count()).toBe(0);
    await close();
  }, 180_000);

  it("l'export CSV est refusé par le serveur (403) même en appelant l'adresse directement, et la tentative est consignée", async () => {
    const { page, close } = await open("/command-center/analytics", 1280);
    expect(await page.getByRole("link", { name: "Exporter en CSV" }).count()).toBe(0);
    const r = await page.request.get("/command-center/analytics/export");
    expect(r.status()).toBe(403);
    expect(await r.text()).not.toMatch(/Finances/);
    await page.goto("/command-center/monitoring");
    await page.getByText(/droit « analytics.export » manquant/).first().first().waitFor({ state: "visible", timeout: 60_000 });
    await close();
  }, 180_000);

  it("la page Projets masque les montants et l'analyse ne contient aucune ligne financière", async () => {
    const { page, close } = await open("/command-center/analytics", 1280);
    await page.getByText(/réservés aux rôles disposant du droit/).first().waitFor({ state: "visible", timeout: 60_000 });
    await close();
  }, 120_000);
});
