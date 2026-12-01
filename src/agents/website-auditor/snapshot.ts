import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import type { FetchFailure, FetchOptions, FetchResult, SnapshotProvenance } from "./safe-fetch";

/**
 * MODE INSTANTANÉ LOCAL — contenu importé depuis des fichiers, JAMAIS depuis le réseau.
 *
 * Ce module n'importe ni `node:net`, `node:http(s)`, `node:tls`, `node:dns`, `node:dgram` ni `fetch` : il LIT des fichiers et rend les
 * mêmes résultats qu'un client réseau (`FetcherLike`), pour que l'Auditor et Business Research tournent sans connexion.
 * Une frontière testée (tests/snapshot-boundaries.test.ts) l'impose.
 *
 * Règles d'honnêteté :
 *  - un fichier est capturé PAR L'UTILISATEUR (navigateur, ou script lancé sur son téléphone) et non par le projet ; sa provenance (URL, date, agent, SHA-256) est conservée ;
 *  - tout fichier dont le SHA-256 ou la taille ne correspond pas est refusé ; tout domaine hors liste est refusé ;
 *  - une ressource NON importée est « non importée » (inconnue) : jamais « absente », « 404 » ni « cassée » ;
 *  - aucun résultat DNS, TLS, délai ou disponibilité n'est fabriqué : ces champs restent nuls ;
 *  - seuls `content-type` et `x-robots-tag` sont conservés parmi les en-têtes de réponse.
 */

export const SNAPSHOT_FORMAT = "rfc-snapshot/1";
export const BUNDLE_FORMAT = "rfc-snapshot-bundle/1";
export const IMPORTER_VERSION = "1.0.0";
/** Pages HTML importées au plus (robots.txt et sitemap.xml non comptés). */
export const MAX_SNAPSHOT_PAGES = 8;
export const MAX_FILE_BYTES = 2_500_000;
const MAX_ITEMS_PER_BUNDLE = 12;
const MAX_BUNDLE_CHARS = 14_000_000;

export class SnapshotError extends Error {
  constructor(message: string, readonly problems: string[] = []) {
    super(message);
    this.name = "SnapshotError";
  }
}

const sha256Hex = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

// ---------- formats ----------

const CAPTURED_BY = ["user-browser", "user-device-script"] as const;

const itemSchema = z.object({
  requestedUrl: z.string().min(8).max(500),
  finalUrl: z.string().min(8).max(1000),
  redirected: z.boolean(),
  status: z.number().int().min(100).max(599),
  contentType: z.string().max(200).nullable(),
  xRobotsTag: z.string().max(500).nullable(),
  bytes: z.number().int().min(0).max(MAX_FILE_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  capturedAt: z.iso.datetime(),
  userAgent: z.string().min(1).max(400),
  /** Facultatif (format 1 inchangé pour les anciens fichiers) : navigateur de l'utilisateur (défaut) ou script lancé par l'utilisateur sur son téléphone. */
  capturedBy: z.enum(CAPTURED_BY).optional(),
  encoding: z.literal("gzip+base64"),
  data: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/).max(Math.ceil(MAX_FILE_BYTES * 1.4)),
}).strict();

const bundleSchema = z.object({
  format: z.literal(BUNDLE_FORMAT),
  origin: z.string().min(8).max(200),
  items: z.array(itemSchema).min(1).max(MAX_ITEMS_PER_BUNDLE),
}).strict();

const entrySchema = z.object({
  file: z.string().regex(/^(robots\.txt|sitemap\.xml|[a-z0-9]+(-[a-z0-9]+)*\.html)$/).max(100),
  kind: z.enum(["robots", "sitemap", "page"]),
  requestedUrl: z.string(),
  finalUrl: z.string(),
  redirected: z.boolean(),
  status: z.number().int(),
  contentType: z.string().nullable(),
  xRobotsTag: z.string().nullable(),
  bytes: z.number().int().min(0),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  capturedAt: z.string(),
  capturedBy: z.enum(CAPTURED_BY),
  userAgent: z.string(),
  importedAt: z.string(),
  importerVersion: z.string(),
  bundle: z.string(),
}).strict();

const manifestSchema = z.object({
  format: z.literal(SNAPSHOT_FORMAT),
  allowedOrigin: z.string(),
  createdAt: z.string(),
  entries: z.array(entrySchema),
  /** Versions remplacées (conservées sous raw/history/) : rien n'est jamais supprimé. */
  history: z.array(z.object({ file: z.string(), requestedUrl: z.string(), sha256: z.string(), replacedAt: z.string() }).strict()),
}).strict();

export type SnapshotEntry = z.infer<typeof entrySchema>;
export type SnapshotManifest = z.infer<typeof manifestSchema>;

// ---------- URL et nommage ----------

export interface ClassifiedUrl {
  kind: SnapshotEntry["kind"];
  file: string;
  /** URL canonique (origine + chemin, sans paramètre ni fragment). */
  url: string;
}

/** Valide que l'URL appartient EXACTEMENT à l'origine autorisée et en déduit le nom du fichier. Lève SnapshotError sinon. */
export function classifyUrl(raw: string, allowedOrigin: string): ClassifiedUrl {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SnapshotError(`URL invalide : ${raw.slice(0, 120)}`);
  }
  if (u.origin !== allowedOrigin || u.protocol !== "https:" || u.username !== "" || u.password !== "") {
    throw new SnapshotError(`Domaine non autorisé : ${u.origin} (seul ${allowedOrigin} est accepté).`);
  }
  if (u.search !== "" || u.hash !== "") throw new SnapshotError(`URL avec paramètres ou fragment refusée : ${raw.slice(0, 120)}`);
  if (u.pathname.length > 200) throw new SnapshotError("Chemin trop long.");
  if (u.pathname === "/robots.txt") return { kind: "robots", file: "robots.txt", url: u.origin + u.pathname };
  if (u.pathname === "/sitemap.xml") return { kind: "sitemap", file: "sitemap.xml", url: u.origin + u.pathname };
  let decoded = u.pathname;
  try {
    decoded = decodeURIComponent(u.pathname);
  } catch {
    /* pourcentage mal formé : le chemin brut est nettoyé ci-dessous */
  }
  const slug = decoded.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/g, "");
  return { kind: "page", file: `${slug === "" ? "home" : slug}.html`, url: u.origin + u.pathname };
}

/** Même origine (hôte exact, HTTPS) ; les paramètres sont tolérés (redirection finale), les identifiants jamais. */
function assertSameOrigin(raw: string, allowedOrigin: string): void {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SnapshotError(`URL finale invalide : ${raw.slice(0, 120)}`);
  }
  if (u.origin !== allowedOrigin || u.protocol !== "https:" || u.username !== "" || u.password !== "") {
    throw new SnapshotError(`Redirection vers un domaine non autorisé : ${u.origin} (seul ${allowedOrigin} est accepté).`);
  }
}

// ---------- dossier ----------

const manifestPath = (dir: string) => join(dir, "manifest.json");
const rawDir = (dir: string) => join(dir, "raw");

function atomicWrite(path: string, data: string | Buffer): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

export function loadManifest(dir: string): SnapshotManifest | null {
  if (!existsSync(manifestPath(dir))) return null;
  try {
    return manifestSchema.parse(JSON.parse(readFileSync(manifestPath(dir), "utf8")));
  } catch (e) {
    throw new SnapshotError(`manifest.json illisible ou invalide : ${(e as Error).message.split("\n")[0]}`);
  }
}

export interface ImportOutcome {
  accepted: { file: string; requestedUrl: string; sha256: string; bytes: number; status: "added" | "unchanged" | "replaced" }[];
  bundleFile: string;
}

/**
 * Importe UN fichier JSON produit par le script de capture du navigateur. Tout ou rien : si un seul élément est refusé, RIEN n'est écrit.
 * Vérifie : format, origine exacte, SHA-256 et taille du contenu décodé, plafonds, absence de collision de noms, 8 pages HTML au plus.
 */
export function importBundle(dir: string, bundleText: string, opts: { allowedOrigin: string; now?: () => Date }): ImportOutcome {
  const now = (opts.now ?? (() => new Date()))();
  if (bundleText.length > MAX_BUNDLE_CHARS) throw new SnapshotError("Fichier d'import trop volumineux.");
  let bundle: z.infer<typeof bundleSchema>;
  try {
    bundle = bundleSchema.parse(JSON.parse(bundleText));
  } catch (e) {
    throw new SnapshotError(`Format d'import invalide : ${(e as Error).message.split("\n")[0]}`);
  }
  if (bundle.origin !== opts.allowedOrigin) throw new SnapshotError(`Domaine non autorisé : ${bundle.origin} (seul ${opts.allowedOrigin} est accepté). Rien n'a été importé.`);

  const existing = loadManifest(dir);
  const manifest: SnapshotManifest = existing ?? { format: SNAPSHOT_FORMAT, allowedOrigin: opts.allowedOrigin, createdAt: now.toISOString(), entries: [], history: [] };
  if (manifest.allowedOrigin !== opts.allowedOrigin) throw new SnapshotError("Le dossier existant appartient à un autre domaine.");

  const bundleSha = sha256Hex(Buffer.from(bundleText, "utf8"));
  const bundleName = `bundles/${now.toISOString().replace(/[:.]/g, "-")}-${bundleSha.slice(0, 12)}.json`;
  const problems: string[] = [];
  const prepared: { c: ClassifiedUrl; item: z.infer<typeof itemSchema>; raw: Buffer }[] = [];
  const nameOwner = new Map<string, string>(manifest.entries.map((e) => [e.file, e.requestedUrl]));

  for (const item of bundle.items) {
    try {
      const c = classifyUrl(item.requestedUrl, opts.allowedOrigin);
      assertSameOrigin(item.finalUrl, opts.allowedOrigin);
      const owner = nameOwner.get(c.file);
      if (owner !== undefined && owner !== c.url && owner !== item.requestedUrl) throw new SnapshotError(`Collision de nom : ${c.url} et ${owner} donneraient le même fichier ${c.file}.`);
      nameOwner.set(c.file, c.url);
      let raw: Buffer;
      try {
        raw = gunzipSync(Buffer.from(item.data, "base64"), { maxOutputLength: MAX_FILE_BYTES });
      } catch {
        throw new SnapshotError(`Contenu illisible (gzip/base64) pour ${c.url}.`);
      }
      if (raw.length !== item.bytes) throw new SnapshotError(`Taille incohérente pour ${c.url} : ${raw.length} octets reçus, ${item.bytes} annoncés.`);
      if (sha256Hex(raw) !== item.sha256) throw new SnapshotError(`SHA-256 INCORRECT pour ${c.url} : le fichier a été altéré ou mal copié. Refusé.`);
      if (prepared.some((p) => p.c.file === c.file)) throw new SnapshotError(`${c.url} apparaît deux fois dans le même import.`);
      prepared.push({ c, item, raw });
    } catch (e) {
      problems.push((e as Error).message);
    }
  }
  const pageUrls = new Set(manifest.entries.filter((e) => e.kind === "page").map((e) => e.file));
  for (const p of prepared) if (p.c.kind === "page") pageUrls.add(p.c.file);
  if (pageUrls.size > MAX_SNAPSHOT_PAGES) problems.push(`Plus de ${MAX_SNAPSHOT_PAGES} pages HTML (${pageUrls.size}) : limite du test dépassée.`);
  if (problems.length > 0) throw new SnapshotError(`Import REFUSÉ (rien n'a été écrit) : ${problems.length} problème(s).`, problems);

  mkdirSync(join(dir, "bundles"), { recursive: true });
  mkdirSync(join(rawDir(dir), "history"), { recursive: true });
  atomicWrite(join(dir, bundleName), bundleText); // le fichier reçu est conservé tel quel (preuve d'origine)

  const accepted: ImportOutcome["accepted"] = [];
  for (const { c, item, raw } of prepared) {
    const target = join(rawDir(dir), c.file);
    const prev = manifest.entries.find((e) => e.file === c.file);
    let status: "added" | "unchanged" | "replaced" = "added";
    if (prev) {
      if (prev.sha256 === item.sha256) status = "unchanged";
      else {
        status = "replaced";
        renameSync(target, join(rawDir(dir), "history", `${c.file}.${prev.sha256.slice(0, 12)}`)); // l'ancienne version reste consultable
        manifest.history.push({ file: c.file, requestedUrl: prev.requestedUrl, sha256: prev.sha256, replacedAt: now.toISOString() });
      }
    }
    if (status !== "unchanged") atomicWrite(target, raw);
    if (status !== "unchanged") {
      const entry: SnapshotEntry = {
        file: c.file, kind: c.kind, requestedUrl: c.url, finalUrl: item.finalUrl, redirected: item.redirected, status: item.status, contentType: item.contentType,
        xRobotsTag: item.xRobotsTag, bytes: item.bytes, sha256: item.sha256, capturedAt: item.capturedAt, capturedBy: item.capturedBy ?? "user-browser", userAgent: item.userAgent,
        importedAt: now.toISOString(), importerVersion: IMPORTER_VERSION, bundle: bundleName,
      };
      manifest.entries = [...manifest.entries.filter((e) => e.file !== c.file), entry];
    }
    accepted.push({ file: c.file, requestedUrl: c.url, sha256: item.sha256, bytes: item.bytes, status });
  }
  manifest.entries.sort((a, b) => a.file.localeCompare(b.file));
  atomicWrite(manifestPath(dir), JSON.stringify(manifest, null, 1));
  return { accepted, bundleFile: bundleName };
}

export interface VerifyReport {
  ok: boolean;
  problems: string[];
  entries: SnapshotEntry[];
}

/** Revérifie, hors ligne, chaque fichier brut (existence, taille, SHA-256), le domaine et l'absence de fichier inattendu. */
export function verifySnapshot(dir: string): VerifyReport {
  const problems: string[] = [];
  let manifest: SnapshotManifest | null = null;
  try {
    manifest = loadManifest(dir);
  } catch (e) {
    problems.push((e as Error).message);
  }
  if (!manifest) return { ok: false, problems: problems.length > 0 ? problems : ["Aucun instantané importé (manifest.json absent)."], entries: [] };
  for (const e of manifest.entries) {
    try {
      const c = classifyUrl(e.requestedUrl, manifest.allowedOrigin);
      if (c.file !== e.file) problems.push(`${e.file} : nom incohérent avec ${e.requestedUrl}.`);
      assertSameOrigin(e.finalUrl, manifest.allowedOrigin);
    } catch (err) {
      problems.push(`${e.file} : ${(err as Error).message}`);
    }
    const p = join(rawDir(dir), e.file);
    if (!existsSync(p)) {
      problems.push(`${e.file} : fichier brut manquant.`);
      continue;
    }
    const raw = readFileSync(p);
    if (raw.length !== e.bytes) problems.push(`${e.file} : taille ${raw.length} ≠ ${e.bytes} annoncée.`);
    if (sha256Hex(raw) !== e.sha256) problems.push(`${e.file} : SHA-256 différent du manifeste (fichier modifié).`);
    if (!existsSync(join(dir, e.bundle))) problems.push(`${e.file} : fichier d'import d'origine ${e.bundle} manquant.`);
  }
  if (existsSync(rawDir(dir))) {
    const known = new Set(manifest.entries.map((e) => e.file));
    for (const n of readdirSync(rawDir(dir))) if (n !== "history" && !known.has(n)) problems.push(`raw/${n} : fichier non répertorié dans le manifeste.`);
  }
  if (manifest.entries.filter((e) => e.kind === "page").length > MAX_SNAPSHOT_PAGES) problems.push(`Plus de ${MAX_SNAPSHOT_PAGES} pages HTML.`);
  return { ok: problems.length === 0, problems, entries: manifest.entries };
}

// ---------- client « sans réseau » ----------

const notImported = (url: string, why: string): FetchFailure => ({ ok: false, kind: "not_imported", message: `Ressource non importée dans l'instantané local : état INCONNU (${why}).`, url, chain: [] });

/**
 * Même interface qu'un client réseau (`FetcherLike`), alimenté UNIQUEMENT par les fichiers importés et vérifiés.
 * Chaque demande est consignée (`requested`, `missing`) : le rapport final liste ce qui a été lu et ce qui est resté inconnu.
 */
export class SnapshotFetcher {
  readonly userAgent: string;
  /** Marqueur lu par l'Auditor et Research : le contenu vient d'un instantané. */
  readonly snapshotMode = true as const;
  readonly requested: string[] = [];
  readonly missing: string[] = [];
  requestCount = 0;
  private readonly byUrl = new Map<string, { entry: SnapshotEntry; raw: Buffer }>();
  readonly allowedOrigin: string;

  constructor(private readonly dir: string, opts: { userAgent: string }) {
    this.userAgent = opts.userAgent;
    const v = verifySnapshot(dir);
    if (!v.ok) throw new SnapshotError(`Instantané invalide : ${v.problems.length} problème(s).`, v.problems);
    this.allowedOrigin = loadManifest(dir)!.allowedOrigin;
    for (const e of v.entries) this.byUrl.set(e.requestedUrl, { entry: e, raw: readFileSync(join(rawDir(dir), e.file)) });
    // une redirection observée rend aussi lisible l'URL finale (même contenu, même fichier), sans jamais écraser une URL demandée
    for (const e of v.entries) {
      try {
        const f = new URL(e.finalUrl);
        const key = f.origin + f.pathname;
        if (f.search === "" && !this.byUrl.has(key)) this.byUrl.set(key, this.byUrl.get(e.requestedUrl)!);
      } catch {
        /* URL finale déjà validée à l'import */
      }
    }
  }

  /** Aucune destination n'est « contactée » : seule l'origine importée est considérée comme lisible. */
  async checkDestination(rawUrl: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    try {
      return new URL(rawUrl).origin === this.allowedOrigin ? { ok: true } : { ok: false, reason: "domaine hors instantané" };
    } catch {
      return { ok: false, reason: "invalid_url" };
    }
  }

  async fetch(rawUrl: string, opts: FetchOptions = {}): Promise<FetchResult> {
    this.requestCount++;
    let u: URL;
    try {
      u = new URL(rawUrl);
    } catch {
      return { ok: false, kind: "invalid_url", message: "URL invalide.", url: rawUrl, chain: [] };
    }
    const key = u.origin + u.pathname;
    this.requested.push(rawUrl);
    const hit = u.search === "" ? this.byUrl.get(key) : undefined;
    if (!hit || (opts.method ?? "GET") !== "GET") {
      this.missing.push(rawUrl);
      return notImported(rawUrl, u.origin !== this.allowedOrigin ? "domaine hors instantané" : (opts.method === "HEAD" ? "requête HEAD impossible sans connexion" : "page non importée"));
    }
    const { entry, raw } = hit;
    const max = opts.maxBytes ?? MAX_FILE_BYTES;
    const body = raw.length > max ? raw.subarray(0, max) : raw;
    const headers: Record<string, string> = {};
    if (entry.contentType) headers["content-type"] = entry.contentType;
    if (entry.xRobotsTag) headers["x-robots-tag"] = entry.xRobotsTag;
    const snapshot: SnapshotProvenance = {
      file: `raw/${entry.file}`, sha256: entry.sha256, requestedUrl: entry.requestedUrl, capturedAt: entry.capturedAt, capturedBy: entry.capturedBy, userAgent: entry.userAgent, redirected: entry.redirected,
    };
    return {
      ok: true, url: rawUrl, finalUrl: entry.finalUrl, status: entry.status, headers, body: Buffer.from(body), truncated: raw.length > max,
      contentType: entry.contentType ?? "", chain: [], timings: null, bytes: { transferred: 0, decoded: body.length }, egress: "snapshot", snapshot,
    };
  }
}
