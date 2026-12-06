/**
 * Test de bout en bout LOCAL du bouton « Trouver l'e-mail » dans un vrai navigateur, contre le FAUX Hunter (scripts/fake-hunter-server.ts). Aucun réseau externe.
 * Prérequis : faux Hunter sur 4011 et `next dev -p 3115` avec HUNTER_ENABLED=true, HUNTER_API_KEY=fake_hunter_key_…, HUNTER_API_BASE_URL=http://localhost:4011/v2.
 */
const { chromium } = require("playwright");
const fs = require("node:fs");
const BASE = "http://localhost:3115";
const TMP = process.env.E2E_TMP ?? ".";
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
  const out = {};
  const note = async () => (await p.locator("[role=status].notice, .notice").first().innerText()).replace(/\s+/g, " ").slice(0, 420);
  const post = async (sel) => { await Promise.all([p.waitForResponse((r) => r.request().method() === "POST"), p.click(sel)]); await p.waitForLoadState("networkidle"); await p.waitForTimeout(1500); };
  // 1. deux prospects réels fictifs avec site, importés en CSV
  fs.writeFileSync(`${TMP}/e2e-hunter.csv`, "nom;ville;site\nAcme Menuiserie;Conakry;acme-e2e.example.test\nEntreprise Vide;Conakry;vide.example\n");
  await p.goto(`${BASE}/prospector`, { waitUntil: "networkidle" });
  await p.setInputFiles("input[type=file][name=file]", `${TMP}/e2e-hunter.csv`);
  await post("button[name=mode][value=import]");
  out.import = await note();
  // 2. identifiants des fiches : lien « Fiche contact » de la liste Prospector
  const ids = {};
  for (const [key, q] of [["acme", "Acme Menuiserie"], ["vide", "Entreprise Vide"]]) {
    await p.goto(`${BASE}/prospector?q=${encodeURIComponent(q)}`, { waitUntil: "networkidle" });
    ids[key] = await p.locator(`a[aria-label^="Fiche et coordonnées : ${q}"]`).first().getAttribute("href");
  }
  out.ids = Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, String(v).replace(/[0-9a-f-]{36}/, "<uuid>")]));
  // 3. test de connexion
  await p.goto(`${BASE}/configuration`, { waitUntil: "networkidle" });
  await post("button:has-text('Tester la connexion Hunter')");
  out.connection = await note();
  // 4. bouton sur la fiche Acme
  await p.goto(`${BASE}${ids.acme}`, { waitUntil: "networkidle" });
  out.panelBefore = (await p.locator("#hunter, section:has-text('Trouver l')").first().innerText()).replace(/\s+/g, " ").slice(0, 380);
  await post("button:has-text(\"Trouver l'e-mail\")");
  out.afterClick = await note();
  const page1 = await p.content();
  out.contactsShown = /info@acme-e2e\.example\.test/.test(page1);
  out.personalHidden = !/prenom\.nom@|incertain@/.test(page1);
  out.keyLeaked = /fake_hunter_key/.test(page1);
  out.buttonDisabledAfter = await p.locator("button:has-text(\"Trouver l'e-mail\")").first().isDisabled();
  out.panelAfter = (await p.locator("section:has-text('Trouver l')").first().innerText()).replace(/\s+/g, " ").slice(0, 380);
  // 5. entreprise sans adresse
  await p.goto(`${BASE}${ids.vide}`, { waitUntil: "networkidle" });
  await post("button:has-text(\"Trouver l'e-mail\")");
  out.emptyResult = await note();
  // 6. consommation
  await p.goto(`${BASE}/configuration`, { waitUntil: "networkidle" });
  const conf = await p.content();
  out.usageLine = (await p.locator("li:has-text('crédits Hunter')").first().innerText()).replace(/\s+/g, " ");
  out.configKeyLeaked = /fake_hunter_key/.test(conf);
  console.log(JSON.stringify(out, null, 1));
  await b.close();
})().catch((e) => { console.error("E2E error", e.message.slice(0, 400)); process.exit(1); });
