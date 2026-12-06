import { createHash } from "node:crypto";
import type { SqlClient } from "@/db/sql";
import { countryName, findCountryInText } from "@/workspace/zones";
import { SECTORS, SECTOR_LABEL_FR, type Sector } from "./classify";
import { findDuplicate, type Comparable } from "./dedupe";
import { classifyWebPresence, normalizeName, normalizePhone } from "./normalize";
import { processCandidate } from "./prospector";
import { ProspectorRepository } from "./repository";
import type { PlaceCandidate, RunCounters } from "./types";

/**
 * IMPORT CSV de vraies entreprises (listes de l'agence) : gratuit, sans service externe. Les lignes passent par les MÊMES règles que la découverte automatique
 * (normalisation, exclusions, doublons, faits sourcés) ; la source enregistrée est « manual » ; l'import n'efface ni ne modifie jamais un prospect existant.
 * Limites : 256 Kio, 200 lignes. Séparateur détecté (virgule, point-virgule, tabulation), guillemets et BOM gérés.
 */
export const CSV_MAX_BYTES = 256 * 1024;
export const CSV_MAX_ROWS = 200;

const fold = (s: string): string => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const ALIASES = {
  name: ["nom", "name", "entreprise", "societe", "raison sociale", "etablissement", "company"],
  city: ["ville", "city", "localite", "commune"],
  country: ["pays", "country", "code pays", "country code"],
  phone: ["telephone", "tel", "phone", "mobile", "whatsapp", "numero", "portable"],
  website: ["site", "site web", "website", "url", "web", "site internet"],
  address: ["adresse", "address"],
  sector: ["secteur", "sector", "categorie", "category", "activite"],
  email: ["email", "e mail", "courriel", "mail"],
} as const;
export type CsvField = keyof typeof ALIASES;

/** Lecteur CSV (RFC 4180 simplifié) : guillemets doublés, retours à la ligne dans les champs, BOM, séparateur détecté sur la première ligne. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^﻿/, "");
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const count = (c: string) => (firstLine.match(new RegExp(`\\${c}`, "g")) ?? []).length;
  const delim = [";", "\t", ","].map((d) => [d, count(d)] as const).sort((a, b) => b[1] - a[1])[0]![0];
  const rows: string[][] = [];
  let row: string[] = []; let field = ""; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delim) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(field); field = ""; if (row.some((c) => c.trim() !== "")) rows.push(row); row = []; }
    else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

export function mapHeaders(header: readonly string[]): Partial<Record<CsvField, number>> {
  const map: Partial<Record<CsvField, number>> = {};
  header.forEach((h, i) => {
    const f = fold(h);
    for (const [field, names] of Object.entries(ALIASES) as [CsvField, readonly string[]][]) if (map[field] === undefined && names.includes(f)) map[field] = i;
  });
  return map;
}

/** Type « Google » équivalent : le classement de secteur de Prospector le reconnaît. */
const SECTOR_TYPE: Record<string, string> = { restaurant: "restaurant", hotel: "lodging", health: "health", auto: "car_repair", retail: "store", beauty: "beauty_salon", construction: "general_contractor", education: "school", real_estate: "real_estate_agency", professional_services: "lawyer" };
const SECTOR_BY_LABEL = new Map<string, Sector>([...SECTORS.filter((s) => s !== "unknown").flatMap((s) => [[fold(s), s], [fold(SECTOR_LABEL_FR[s]), s]] as [string, Sector][])]);

export interface ParsedRow { candidate: PlaceCandidate; email: string | null; warnings: string[] }
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

/** Une ligne devient un candidat, ou une raison de refus lisible. Les données douteuses (numéro, e-mail) sont ignorées avec un avertissement, jamais corrigées. */
export function rowToCandidate(cells: readonly string[], map: Partial<Record<CsvField, number>>, defaultCountry: string): { ok: true; value: ParsedRow } | { ok: false; reason: string } {
  const get = (f: CsvField): string => (map[f] === undefined ? "" : (cells[map[f]!] ?? "").trim());
  const name = get("name");
  if (name === "") return { ok: false, reason: "nom manquant" };
  if (name.length > 120) return { ok: false, reason: "nom trop long (120 caractères au plus)" };
  const warnings: string[] = [];
  let countryCode = defaultCountry;
  const rawCountry = get("country");
  if (rawCountry !== "") {
    const code = /^[A-Za-z]{2}$/.test(rawCountry) ? rawCountry.toUpperCase() : findCountryInText(rawCountry)?.code;
    if (!code || !countryName(code)) return { ok: false, reason: `pays inconnu « ${rawCountry.slice(0, 30)} » (code ISO à 2 lettres ou nom du pays)` };
    countryCode = code;
  }
  const city = get("city");
  if (city === "") warnings.push("ville absente");
  const rawPhone = get("phone");
  const phone = rawPhone === "" ? null : normalizePhone(rawPhone);
  if (rawPhone !== "" && !phone) warnings.push("numéro ignoré (indicatif international attendu, par exemple +224…)");
  const rawSite = get("website");
  const web = classifyWebPresence(rawSite === "" ? undefined : rawSite);
  if (rawSite !== "" && !web.websiteUrl && !web.facebookUrl) warnings.push("site ignoré (adresse invalide)");
  const rawEmail = get("email").toLowerCase();
  const email = rawEmail === "" ? null : EMAIL.test(rawEmail) ? rawEmail : null;
  if (rawEmail !== "" && !email) warnings.push("e-mail ignoré (format invalide)");
  const sector = SECTOR_BY_LABEL.get(fold(get("sector")));
  const normalized = normalizeName(name);
  if (normalized === "") return { ok: false, reason: "nom inexploitable" };
  const sourceId = `csv-${createHash("sha256").update(`${normalized}|${fold(city)}|${countryCode}`).digest("hex").slice(0, 20)}`;
  const candidate: PlaceCandidate = {
    source: "manual", sourceId, name, types: sector && SECTOR_TYPE[sector] ? [SECTOR_TYPE[sector]!] : [], countryCode,
    ...(get("address") ? { address: get("address").slice(0, 200) } : {}), ...(city ? { city: city.slice(0, 80) } : {}),
    ...(phone ? { phone } : {}), ...(rawSite ? { websiteUrl: rawSite } : {}),
  };
  return { ok: true, value: { candidate, email, warnings } };
}

export interface ImportOptions { dryRun: boolean; defaultCountry: string; enqueueAudit: boolean }
export interface ImportReport {
  dryRun: boolean; rows: number; valid: number; created: number; duplicates: number; suppressed: number; invalid: number; emailsAdded: number; warnings: number;
  problems: { line: number; reason: string }[];
  columns: string[];
}

/** Importe (ou simule) une liste CSV. Ne lève d'erreur que pour un fichier inutilisable (trop gros, sans colonne « nom »). */
export async function importCsv(db: SqlClient, text: string, opts: ImportOptions): Promise<ImportReport> {
  if (Buffer.byteLength(text) > CSV_MAX_BYTES) throw new Error(`Fichier trop volumineux (${CSV_MAX_BYTES / 1024} Kio au plus).`);
  if (!/^[A-Za-z]{2}$/.test(opts.defaultCountry) || !countryName(opts.defaultCountry)) throw new Error("Pays par défaut inconnu (code ISO à 2 lettres).");
  const table = parseCsv(text);
  if (table.length < 2) throw new Error("Fichier vide : une ligne d'en-têtes puis au moins une entreprise.");
  const map = mapHeaders(table[0]!);
  if (map.name === undefined) throw new Error("Colonne « nom » introuvable. En-têtes reconnus : nom, ville, pays, téléphone, site, adresse, secteur, e-mail.");
  const dataRows = table.slice(1);
  if (dataRows.length > CSV_MAX_ROWS) throw new Error(`Trop de lignes (${dataRows.length}) : ${CSV_MAX_ROWS} au plus par import.`);

  const report: ImportReport = { dryRun: opts.dryRun, rows: dataRows.length, valid: 0, created: 0, duplicates: 0, suppressed: 0, invalid: 0, emailsAdded: 0, warnings: 0, problems: [], columns: (Object.keys(map) as CsvField[]) };
  const note = (line: number, reason: string) => { if (report.problems.length < 20) report.problems.push({ line, reason }); };
  const parsed: { line: number; row: ParsedRow }[] = [];
  const seen = new Set<string>();
  dataRows.forEach((cells, i) => {
    const line = i + 2;
    const r = rowToCandidate(cells, map, opts.defaultCountry.toUpperCase());
    if (!r.ok) { report.invalid++; note(line, r.reason); return; }
    if (seen.has(r.value.candidate.sourceId)) { report.duplicates++; note(line, "doublon dans le fichier"); return; }
    seen.add(r.value.candidate.sourceId);
    report.warnings += r.value.warnings.length;
    for (const w of r.value.warnings) note(line, w);
    parsed.push({ line, row: r.value });
  });
  report.valid = parsed.length;

  const repo = new ProspectorRepository(db);
  if (opts.dryRun) {
    // aperçu : mêmes contrôles que l'import réel (exclusion, doublon en base), sans rien écrire
    for (const { line, row } of parsed) {
      const c = row.candidate;
      const phone = normalizePhone(c.phone);
      const web = classifyWebPresence(c.websiteUrl);
      if (await repo.isSuppressed({ sourceId: c.sourceId, phone, websiteDomain: web.websiteDomain })) { report.suppressed++; note(line, "contact sur la liste d'exclusion : ne sera pas importé"); continue; }
      const cmp: Comparable = { source: c.source, sourceId: c.sourceId, normalizedName: normalizeName(c.name), city: c.city ?? null, phone, websiteDomain: web.websiteDomain, lat: null, lng: null };
      if (findDuplicate(cmp, await repo.findCandidates(cmp))) { report.duplicates++; note(line, "existe déjà dans Prospector : ne sera pas importé"); continue; }
      report.created++;
    }
    return report;
  }

  const campaign = await repo.getOrCreateCampaign("import", "csv", opts.defaultCountry.toUpperCase(), CSV_MAX_ROWS);
  const runId = await repo.createRun(campaign.id, "manual");
  const counters: RunCounters = { found: parsed.length, created: 0, duplicates: report.duplicates, suppressed: 0, invalid: report.invalid, errors: 0 };
  for (const { line, row } of parsed) {
    try {
      const out = await processCandidate(repo, row.candidate, { campaignId: campaign.id, runId }, { enqueueAudit: opts.enqueueAudit });
      if (out.kind === "created") {
        counters.created++; report.created++;
        if (row.email && (await repo.addEmailContact(out.id, row.email))) report.emailsAdded++;
      } else if (out.kind === "duplicate") { counters.duplicates++; report.duplicates++; note(line, "existe déjà dans Prospector : ignoré"); }
      else if (out.kind === "suppressed") { counters.suppressed++; report.suppressed++; note(line, "contact sur la liste d'exclusion : ignoré"); }
      else { counters.invalid++; report.invalid++; note(line, "ligne invalide"); }
    } catch {
      counters.errors++; note(line, "erreur d'enregistrement (la ligne est ignorée, les autres continuent)");
    }
  }
  await repo.finishRun(runId, "succeeded", counters);
  await repo.logEvent("prospector.csv_import", null, { runId, ...counters, emailsAdded: report.emailsAdded }); // compteurs seulement
  return report;
}

/** Message lisible pour l'interface (≤ 900 caractères). */
export function describeImport(r: ImportReport): string {
  const head = r.dryRun
    ? `Aperçu (RIEN n'est enregistré) : ${r.rows} ligne(s) lue(s), ${r.created} à importer, ${r.duplicates} doublon(s), ${r.suppressed} exclu(s), ${r.invalid} invalide(s).`
    : `Import terminé : ${r.created} nouveau(x) prospect(s) sur ${r.rows} ligne(s), ${r.emailsAdded} e-mail(s) enregistré(s), ${r.duplicates} doublon(s), ${r.suppressed} exclu(s), ${r.invalid} invalide(s).`;
  const points = r.problems.slice(0, 6).map((p) => `ligne ${p.line} : ${p.reason}`).join(" ; ");
  return `${head}${points ? ` Points à voir : ${points}${r.problems.length > 6 ? " …" : ""}.` : ""}`.slice(0, 900);
}

