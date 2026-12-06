import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CSV_MAX_ROWS, importCsv, mapHeaders, parseCsv, rowToCandidate } from "@/agents/prospector/csv-import";
import { prospecting } from "./helpers/builder-db";
import { newTestDb, type TestDb } from "./helpers/db";

const CSV = [
  "Nom;Ville;Pays;Téléphone;Site web;Adresse;Secteur;E-mail",
  'Maquis du Port;Conakry;Guinée;+224 622 11 22 33;maquis-du-port.example.test;"12, rue du Port";Restaurant;contact@maquis-du-port.example.test',
  "Garage Soleil;Conakry;GN;622445566;;;Garage;",
  "Hôtel des Palmes;Dakar;Sénégal;+221 77 123 45 67;www.hotel-palmes.example.test;;Hôtel;info@hotel-palmes.example.test",
].join("\r\n");

describe("lecture CSV", () => {
  it("séparateurs ; , tabulation, BOM, guillemets doublés, champs multilignes", () => {
    expect(parseCsv("﻿a;b\r\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv('nom,note\n"Chez ""Awa""","ligne 1\nligne 2, suite"')).toEqual([["nom", "note"], ['Chez "Awa"', "ligne 1\nligne 2, suite"]]);
    expect(parseCsv("a;b\n\n;\n1;2\n")).toEqual([["a", "b"], ["1", "2"]]); // lignes vides ignorées
  });
  it("en-têtes reconnus sans tenir compte des accents, de la casse ni des synonymes", () => {
    expect(mapHeaders(["NOM", "Téléphone", "Site Web", "e-mail", "Ville", "Pays", "Catégorie", "Adresse"])).toEqual({ name: 0, phone: 1, website: 2, email: 3, city: 4, country: 5, sector: 6, address: 7 });
    expect(mapHeaders(["foo", "bar"])).toEqual({});
  });
});

describe("validation d'une ligne : rien n'est inventé", () => {
  const map = mapHeaders(["nom", "ville", "pays", "telephone", "site", "email", "secteur"]);
  const row = (cells: string[], country = "GN") => rowToCandidate(cells, map, country);
  it("ligne complète : candidat « manual », pays par nom ou code, numéro normalisé, secteur reconnu", () => {
    const r = row(["Maquis du Port", "Conakry", "Sénégal", "+221 77 123 45 67", "maquis.example.test", "Contact@Maquis.Example.test", "Restaurant"]);
    expect(r).toMatchObject({ ok: true, value: { email: "contact@maquis.example.test", warnings: [] } });
    if (r.ok) expect(r.value.candidate).toMatchObject({ source: "manual", name: "Maquis du Port", city: "Conakry", countryCode: "SN", phone: "+221771234567", types: ["restaurant"], websiteUrl: "maquis.example.test" });
  });
  it("pays par défaut quand la colonne est vide ; numéro guinéen local accepté", () => {
    const r = row(["Garage", "Conakry", "", "622445566", "", "", ""]);
    expect(r.ok && r.value.candidate).toMatchObject({ countryCode: "GN", phone: "+224622445566" });
  });
  it("refuse sans nom, avec un pays inconnu ou un nom trop long ; ignore (avec avertissement) un numéro, un site ou un e-mail douteux", () => {
    expect(row(["", "Conakry", "", "", "", "", ""])).toEqual({ ok: false, reason: "nom manquant" });
    expect(row(["X", "Y", "Atlantide", "", "", "", ""])).toMatchObject({ ok: false, reason: expect.stringMatching(/pays inconnu/) });
    expect(row(["x".repeat(121), "", "", "", "", "", ""])).toMatchObject({ ok: false });
    const w = row(["Boutique", "", "", "12345", "pas un site", "pas-un-mail", ""]);
    expect(w.ok && w.value.warnings).toEqual(expect.arrayContaining(["ville absente", expect.stringMatching(/numéro ignoré/), expect.stringMatching(/site ignoré/), expect.stringMatching(/e-mail ignoré/)]));
    expect(w.ok && w.value.candidate.phone).toBeUndefined();
  });
});

describe("import en base (locale)", () => {
  let db: TestDb;
  beforeEach(async () => { db = await newTestDb(); });
  afterEach(async () => db.close());
  const opts = { dryRun: false, defaultCountry: "GN", enqueueAudit: true };
  const count = async (sql: string) => Number((await db.query<{ n: string }>(sql)).rows[0]!.n);

  it("APERÇU : compte ce qui serait importé, n'écrit RIEN (ni prospect, ni tâche, ni exécution)", async () => {
    const r = await importCsv(prospecting(db), CSV, { ...opts, dryRun: true });
    expect(r).toMatchObject({ dryRun: true, rows: 3, valid: 3, created: 3, duplicates: 0, invalid: 0 });
    expect(await count("select count(*) n from agency.businesses")).toBe(0);
    expect(await count("select count(*) n from agency.jobs")).toBe(0);
    expect(await count("select count(*) n from agency.runs")).toBe(0);
  });

  it("IMPORT : prospects réels (source manual), pays et numéros corrects, e-mail enregistré, audit mis en file, compteurs sans donnée personnelle", async () => {
    const r = await importCsv(prospecting(db), CSV, opts);
    expect(r).toMatchObject({ created: 3, emailsAdded: 2, duplicates: 0, invalid: 0 });
    const rows = (await db.query<{ name: string; source: string; country_code: string; phone_e164: string | null; sector: string; website_domain: string | null }>("select name, source, country_code, phone_e164, sector, website_domain from agency.businesses order by name")).rows;
    expect(rows.map((x) => [x.name, x.source, x.country_code.trim(), x.phone_e164, x.sector])).toEqual([
      ["Garage Soleil", "manual", "GN", "+224622445566", "auto"], ["Hôtel des Palmes", "manual", "SN", "+221771234567", "hotel"], ["Maquis du Port", "manual", "GN", "+224622112233", "restaurant"],
    ]);
    expect(rows.find((x) => x.name === "Maquis du Port")!.website_domain).toBe("maquis-du-port.example.test");
    expect(await count("select count(*) n from agency.jobs where step = 'audit'")).toBe(3);
    expect(await count("select count(*) n from agency.contacts where channel = 'email'")).toBe(2);
    const ev = JSON.stringify((await db.query("select data from agency.events where type = 'prospector.csv_import'")).rows);
    expect(ev).not.toMatch(/Maquis|@|\+224/);
  });

  it("l'audit peut être différé (aucune tâche créée) ; ré-importer le même fichier ne crée rien de plus", async () => {
    await importCsv(prospecting(db), CSV, { ...opts, enqueueAudit: false });
    expect(await count("select count(*) n from agency.jobs")).toBe(0);
    const again = await importCsv(prospecting(db), CSV, opts);
    expect(again).toMatchObject({ created: 0, duplicates: 3 });
    expect(await count("select count(*) n from agency.businesses")).toBe(3);
    const preview = await importCsv(prospecting(db), CSV, { ...opts, dryRun: true });
    expect(preview).toMatchObject({ created: 0, duplicates: 3 }); // l'aperçu annonce les doublons en base
  });

  it("doublons DANS le fichier ignorés ; lignes invalides listées avec leur numéro ; un prospect exclu n'est jamais importé", async () => {
    await db.query("insert into agency.suppression_list (kind, value_hash, reason) values ('phone', agency.hash_value($1), 'opt_out')", ["+224633000111"]);
    const file = "nom,ville,telephone\nBoulangerie Aïcha,Conakry,\nBoulangerie  Aicha,Conakry,\n,Conakry,\nSalon Fatou,Conakry,+224 633 00 01 11";
    const r = await importCsv(prospecting(db), file, opts);
    expect(r).toMatchObject({ rows: 4, created: 1, duplicates: 1, invalid: 1, suppressed: 1 });
    expect(r.problems.map((p) => p.line)).toEqual(expect.arrayContaining([3, 4, 5]));
    expect((await db.query<{ name: string }>("select name from agency.businesses")).rows.map((x) => x.name)).toEqual(["Boulangerie Aïcha"]);
  });

  it("e-mail déjà sur la liste d'exclusion : non enregistré", async () => {
    await db.query("insert into agency.suppression_list (kind, value_hash, reason) values ('email', agency.hash_value($1), 'opt_out')", ["info@opposee.example.test"]);
    const r = await importCsv(prospecting(db), "nom,ville,email\nChez Opposée,Conakry,info@opposee.example.test", opts);
    expect(r).toMatchObject({ created: 1, emailsAdded: 0 });
  });

  it("fichiers inutilisables : sans colonne nom, vide, trop de lignes, trop gros, pays par défaut inconnu", async () => {
    const p = prospecting(db);
    await expect(importCsv(p, "ville\nConakry", opts)).rejects.toThrow(/Colonne « nom » introuvable/);
    await expect(importCsv(p, "nom", opts)).rejects.toThrow(/Fichier vide/);
    await expect(importCsv(p, `nom\n${Array.from({ length: CSV_MAX_ROWS + 1 }, (_, i) => `E${i}`).join("\n")}`, opts)).rejects.toThrow(/Trop de lignes/);
    await expect(importCsv(p, `nom\n${"x".repeat(300_000)}`, opts)).rejects.toThrow(/trop volumineux/);
    await expect(importCsv(p, CSV, { ...opts, defaultCountry: "ZZ" })).rejects.toThrow(/Pays par défaut/);
    expect(await count("select count(*) n from agency.businesses")).toBe(0);
  });
});
