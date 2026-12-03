import { mkdirSync, writeFileSync } from "node:fs";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { dirname, posix, resolve, sep } from "node:path";

/**
 * ZIP minimal, sans dépendance :
 *  - ÉCRITURE déterministe (mêmes entrées → mêmes octets : ordre trié, date fixe, permissions fixes) pour que l'empreinte d'un export soit stable ;
 *  - LECTURE défensive (Zip Slip, chemins absolus ou piégés, liens symboliques, doublons, bombes de décompression, CRC) : tout ce qui est
 *    douteux est REFUSÉ avant d'écrire quoi que ce soit sur le disque.
 */

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

export interface ZipEntry {
  /** Chemin POSIX relatif (jamais absolu, jamais « .. »). */
  path: string;
  content: Buffer;
}

export interface ZipLimits { maxEntries: number; maxEntryBytes: number; maxTotalBytes: number; maxPathLength: number }
export const ZIP_LIMITS: Readonly<ZipLimits> = { maxEntries: 500, maxEntryBytes: 20_000_000, maxTotalBytes: 100_000_000, maxPathLength: 200 };

/** Date DOS fixe : 1980-01-01 00:00:00 (déterminisme). */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const FILE_MODE = 0o100644;
const VERSION_MADE_BY = (3 << 8) | 20; // Unix, ZIP 2.0
const UTF8_FLAG = 0x0800;

/** Valide un chemin d'entrée : relatif, POSIX, sans traversée, sans caractère de contrôle ni lecteur Windows. Lève ZipError sinon. */
export function assertSafeEntryPath(name: string): string {
  if (name === "" || name.length > ZIP_LIMITS.maxPathLength) throw new ZipError(`Chemin vide ou trop long : ${JSON.stringify(name.slice(0, 60))}`);
  if (/[\0-\x1f\x7f\\]/.test(name)) throw new ZipError(`Caractère interdit dans le chemin : ${JSON.stringify(name.slice(0, 60))}`);
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name) || name.startsWith("~")) throw new ZipError(`Chemin absolu refusé : ${name}`);
  const parts = name.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) throw new ZipError(`Chemin piégé refusé (traversée) : ${name}`);
  if (posix.normalize(name) !== name) throw new ZipError(`Chemin non normalisé refusé : ${name}`);
  return name;
}

/** Bas niveau : encode sans valider les noms (réservé aux tests qui fabriquent des archives hostiles). */
export function encodeZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.path, "utf8");
    const data = deflateRawSync(e.content, { level: 9 });
    const crc = crc32(e.content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(e.content.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(VERSION_MADE_BY, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(UTF8_FLAG, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(e.content.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((FILE_MODE << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Crée une archive : chemins validés, doublons refusés (insensible à la casse), entrées triées. */
export function createZip(entries: ZipEntry[]): Buffer {
  if (entries.length === 0 || entries.length > ZIP_LIMITS.maxEntries) throw new ZipError("Nombre d'entrées invalide.");
  const seen = new Set<string>();
  let total = 0;
  for (const e of entries) {
    assertSafeEntryPath(e.path);
    const k = e.path.toLowerCase();
    if (seen.has(k)) throw new ZipError(`Entrée en double : ${e.path}`);
    seen.add(k);
    total += e.content.length;
    if (e.content.length > ZIP_LIMITS.maxEntryBytes || total > ZIP_LIMITS.maxTotalBytes) throw new ZipError("Archive trop volumineuse.");
  }
  return encodeZip([...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)));
}

/**
 * Lecture défensive. Refuse : signature absente ou archive tronquée, nombre ou taille excessifs, entrée chiffrée, méthode inconnue, lien symbolique,
 * chemin non sûr, doublon, incohérence entre en-tête local et répertoire central, taille décompressée trompeuse (bombe), CRC faux.
 */
export function readZip(buf: Buffer, limits: Partial<ZipLimits> = {}): ZipEntry[] {
  const L = { ...ZIP_LIMITS, ...limits };
  if (buf.length < 22) throw new ZipError("Archive trop courte.");
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd === -1) throw new ZipError("Fin d'archive introuvable : ce n'est pas un ZIP valide.");
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipError("ZIP64 non pris en charge.");
  if (count > L.maxEntries) throw new ZipError(`Trop d'entrées (${count}).`);
  if (cdOffset + cdSize > buf.length) throw new ZipError("Répertoire central hors de l'archive.");
  const out: ZipEntry[] = [];
  const seen = new Set<string>();
  let total = 0;
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new ZipError("Répertoire central corrompu.");
    const madeBy = buf.readUInt16LE(p + 4);
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const ext = buf.readUInt32LE(p + 38);
    const lho = buf.readUInt32LE(p + 42);
    if (p + 46 + nlen + elen + clen > buf.length) throw new ZipError("Entrée tronquée.");
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    if (name.endsWith("/")) throw new ZipError(`Répertoire explicite refusé : ${name}`); // nos archives n'en contiennent pas
    assertSafeEntryPath(name);
    if (flags & 0x1) throw new ZipError(`Entrée chiffrée refusée : ${name}`);
    if (method !== 0 && method !== 8) throw new ZipError(`Méthode de compression non prise en charge : ${name}`);
    if ((madeBy >> 8) === 3) {
      const mode = ext >>> 16;
      if ((mode & 0o170000) !== 0 && (mode & 0o170000) !== 0o100000) throw new ZipError(`Entrée spéciale (lien, périphérique) refusée : ${name}`);
    }
    const k = name.toLowerCase();
    if (seen.has(k)) throw new ZipError(`Entrée en double : ${name}`);
    seen.add(k);
    if (usize > L.maxEntryBytes) throw new ZipError(`Entrée trop volumineuse : ${name}`);
    total += usize;
    if (total > L.maxTotalBytes) throw new ZipError("Taille décompressée totale excessive.");
    if (lho + 30 > buf.length || buf.readUInt32LE(lho) !== 0x04034b50) throw new ZipError(`En-tête local invalide : ${name}`);
    const lnlen = buf.readUInt16LE(lho + 26);
    const lelen = buf.readUInt16LE(lho + 28);
    if (buf.toString("utf8", lho + 30, lho + 30 + lnlen) !== name) throw new ZipError(`Nom incohérent entre les en-têtes : ${name}`);
    const start = lho + 30 + lnlen + lelen;
    if (start + csize > buf.length) throw new ZipError(`Données tronquées : ${name}`);
    const raw = buf.subarray(start, start + csize);
    let content: Buffer;
    try {
      content = method === 0 ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: Math.max(1, usize) });
    } catch {
      throw new ZipError(`Données illisibles ou plus grandes que déclaré : ${name}`);
    }
    if (content.length !== usize) throw new ZipError(`Taille décompressée incohérente : ${name}`);
    if (crc32(content) !== crc) throw new ZipError(`CRC incorrect : ${name}`);
    out.push({ path: name, content });
  }
  return out;
}

/** Chemin de destination sûr sous `root` (défense en profondeur lors d'une extraction : ne sort jamais de `root`). */
export function safeExtractTarget(root: string, name: string): string {
  assertSafeEntryPath(name);
  const base = resolve(root);
  const full = resolve(base, ...name.split("/"));
  if (full !== base && !full.startsWith(base + sep)) throw new ZipError(`Extraction hors du dossier refusée : ${name}`);
  return full;
}

/** Extraction sûre : l'archive est ENTIÈREMENT lue et validée avant d'écrire le moindre fichier ; chaque cible reste sous `dir`. */
export function extractZip(buf: Buffer, dir: string): string[] {
  const entries = readZip(buf);
  const targets = entries.map((e) => ({ target: safeExtractTarget(dir, e.path), e }));
  for (const { target, e } of targets) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, e.content, { flag: "wx" }); // jamais d'écrasement d'un fichier existant
  }
  return entries.map((e) => e.path);
}
