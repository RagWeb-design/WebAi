import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ZIP_LIMITS, ZipError, assertSafeEntryPath, createZip, encodeZip, extractZip, readZip, safeExtractTarget } from "@/agents/demo-publisher/zip";

const work = mkdtempSync(join(tmpdir(), "publisher-zip-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const E = (path: string, text = "contenu") => ({ path, content: Buffer.from(text) });
const refusedRead = (b: Buffer) => { try { readZip(b); } catch (e) { return e as Error; } throw new Error("la lecture aurait dû être refusée"); };

describe("ZIP : écriture déterministe et relecture", () => {
  it("mêmes entrées dans un autre ordre = mêmes octets ; relecture identique ; accents et gros fichiers", () => {
    const a = createZip([E("d/b.html", "<p>é à ü 🍗</p>"), E("a.txt", "x".repeat(300_000)), E("c.css", "")]);
    const b = createZip([E("c.css", ""), E("a.txt", "x".repeat(300_000)), E("d/b.html", "<p>é à ü 🍗</p>")]);
    expect(a.equals(b)).toBe(true);
    const back = readZip(a);
    expect(back.map((e) => e.path)).toEqual(["a.txt", "c.css", "d/b.html"]); // triées
    expect(back[0]!.content.length).toBe(300_000);
    expect(back[2]!.content.toString("utf8")).toBe("<p>é à ü 🍗</p>");
    expect(back[1]!.content.length).toBe(0); // fichier vide
    expect(a.length).toBeLessThan(2000); // compressé
  });

  it("interopérable : Python (zipfile) et unzip relisent et vérifient l'archive, les fichiers extraits sont identiques", () => {
    const zip = createZip([E("racine/index.html", "<h1>Bonjour é</h1>"), E("racine/assets/site.css", "body{margin:0}")]);
    const f = join(work, "interop.zip");
    writeFileSync(f, zip);
    const py = spawnSync("python3", ["-I", "-c", "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(','.join(z.namelist()));print(z.read('racine/index.html').decode())", f], { encoding: "utf8" });
    expect(py.status).toBe(0);
    expect(py.stdout).toContain("racine/assets/site.css,racine/index.html");
    expect(py.stdout).toContain("<h1>Bonjour é</h1>");
    const hasUnzip = spawnSync("unzip", ["-v"], { encoding: "utf8" }).status === 0;
    if (hasUnzip) {
      expect(spawnSync("unzip", ["-tq", f], { encoding: "utf8" }).status).toBe(0);
      const out = join(work, "unzipped");
      execFileSync("unzip", ["-q", f, "-d", out]);
      expect(readFileSync(join(out, "racine/index.html"), "utf8")).toBe("<h1>Bonjour é</h1>");
    }
  });

  it("extraction : fichiers identiques, aucun écrasement d'un fichier existant", () => {
    const zip = createZip([E("r/a.txt", "A"), E("r/s/b.txt", "B")]);
    const out = join(work, "ex1");
    expect(extractZip(zip, out)).toEqual(["r/a.txt", "r/s/b.txt"]);
    expect(readFileSync(join(out, "r/s/b.txt"), "utf8")).toBe("B");
    expect(() => extractZip(zip, out)).toThrow(/EEXIST|exist/i);
  });
});

describe("ZIP : Zip Slip et chemins piégés", () => {
  const BAD = ["../evil.txt", "a/../../evil.txt", "/etc/passwd", "C:/Windows/x", "c:\\x", "a\\..\\b", "~/x", "a//b", "./a", "a/./b", "a/", "", "a/../b", "x\0y", "a\nb"];
  it.each(BAD)("l'écriture refuse %j", (name) => {
    expect(() => createZip([E(name)])).toThrow(ZipError);
    expect(() => assertSafeEntryPath(name)).toThrow(ZipError);
  });
  it.each(BAD.filter((n) => n !== "" && !n.endsWith("/")))("la LECTURE d'une archive hostile (nom %j) est refusée, rien n'est extrait", (name) => {
    const evil = encodeZip([E("ok.txt"), E(name)]);
    expect(() => readZip(evil)).toThrow(ZipError);
    const out = join(work, `evil-${Math.abs([...name].reduce((a, c) => a * 31 + c.charCodeAt(0), 7))}`);
    expect(() => extractZip(evil, out)).toThrow(ZipError);
    expect(existsSync(out)).toBe(false); // validation complète AVANT toute écriture : même « ok.txt » n'existe pas
  });
  it("une extraction qui sortirait du dossier est refusée même si la lecture était contournée", () => {
    expect(() => safeExtractTarget(join(work, "x"), "../y.txt")).toThrow(ZipError);
    expect(() => safeExtractTarget(join(work, "x"), "ok/y.txt")).not.toThrow();
  });
  it("noms identiques à la casse près refusés ; répertoire explicite refusé", () => {
    expect(() => createZip([E("A.txt"), E("a.TXT")])).toThrow(/double/);
    expect(refusedRead(encodeZip([E("A.txt"), E("a.txt")])).message).toMatch(/double/);
    expect(refusedRead(encodeZip([E("dossier/")])).message).toMatch(/Répertoire|refus/i);
  });
  it("lien symbolique, entrée chiffrée et méthode inconnue refusés", () => {
    const base = encodeZip([E("lien", "../../etc/passwd")]);
    const symlink = Buffer.from(base);
    const cd = symlink.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    symlink.writeUInt32LE((0o120777 << 16) >>> 0, cd + 38);
    expect(refusedRead(symlink).message).toMatch(/spéciale|lien/);
    const enc = Buffer.from(base);
    enc.writeUInt16LE(enc.readUInt16LE(cd + 8) | 1, cd + 8);
    expect(refusedRead(enc).message).toMatch(/chiffrée/);
    const meth = Buffer.from(base);
    meth.writeUInt16LE(99, cd + 10);
    expect(refusedRead(meth).message).toMatch(/Méthode/);
  });
});

describe("ZIP : archives corrompues, tronquées ou piégées (bombes)", () => {
  const good = createZip([E("a.txt", "bonjour tout le monde ".repeat(50)), E("b.txt", "b")]);
  it("tronquée, vide, aléatoire : refusées", () => {
    expect(refusedRead(good.subarray(0, good.length - 10)).message).toMatch(/Fin d'archive|corrompu|tronqu/i);
    expect(refusedRead(Buffer.alloc(5)).message).toMatch(/courte/);
    expect(refusedRead(Buffer.from("pas du tout un zip, ".repeat(10))).message).toMatch(/Fin d'archive/);
  });
  it("CRC faux ou données modifiées : refusés", () => {
    const bad = Buffer.from(good);
    const lh = bad.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    bad.writeUInt32LE(0xdeadbeef, lh + 14); // CRC de l'en-tête local ignoré ; on altère celui du répertoire central
    const cd = bad.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    bad.writeUInt32LE(0xdeadbeef, cd + 16);
    expect(refusedRead(bad).message).toMatch(/CRC/);
    const flipped = Buffer.from(good);
    flipped[lh + 30 + 5 + 3] = (flipped[lh + 30 + 5 + 3] ?? 0) ^ 0xff; // un octet des données compressées
    expect(() => readZip(flipped)).toThrow(ZipError);
  });
  it("bombe : taille déclarée mensongère ou excessive refusée sans décompresser en mémoire", () => {
    const big = encodeZip([E("bomb.txt", "0".repeat(5_000_000))]);
    const lying = Buffer.from(big);
    const cd = lying.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    lying.writeUInt32LE(100, cd + 24); // déclare 100 octets
    expect(refusedRead(lying).message).toMatch(/plus grandes|incohérente|illisibles/);
    expect(() => readZip(big, { maxEntryBytes: 1_000_000 })).toThrow(/trop volumineuse/);
    expect(() => readZip(createZip([E("a", "x".repeat(900)), E("b", "y".repeat(900))]), { maxTotalBytes: 1000 })).toThrow(/totale/);
    expect(() => readZip(createZip([E("a"), E("b"), E("c")]), { maxEntries: 2 })).toThrow(/Trop d'entrées/);
  });
  it("limites par défaut raisonnables", () => {
    expect(ZIP_LIMITS.maxEntries).toBeLessThanOrEqual(500);
    expect(readdirSync(work).length).toBeGreaterThan(0);
  });
});
