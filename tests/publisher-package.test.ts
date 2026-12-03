import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PackageError, assertNoSecrets, buildPackage, slugOf, type PackageBuild } from "@/agents/demo-publisher/package";
import { readZip } from "@/agents/demo-publisher/zip";
import type { ManifestEntry } from "@/agents/website-builder/engine";
import type { DemoStore } from "@/agents/website-builder/store";
import type { RenderMode } from "@/agents/website-builder/render";

/** Paquet d'export : uniquement la version partageable, intègre, sans secret ni fichier interdit. Magasin en mémoire, entreprise fictive. */
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const KEY = "abcdef123456-demo0001";
type Files = Record<string, string | Buffer>;

function fixture(share: Files, review: Files = {}) {
  const mem = new Map<string, Buffer>();
  const files: ManifestEntry[] = [];
  for (const [mode, set] of [["share", share], ["review", review]] as [RenderMode, Files][]) {
    for (const [path, c] of Object.entries(set)) {
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c, "utf8");
      mem.set(`${mode}/${path}`, buf);
      files.push({ path, mode, bytes: buf.length, sha256: sha(buf) });
    }
  }
  const store: DemoStore = {
    async write() {}, async remove() {},
    async read(key, mode, path) { const b = mem.get(`${mode}/${path}`); return key === KEY && b ? { content: b, contentType: "text/plain" } : null; },
  };
  const build: PackageBuild = {
    id: "00000000-0000-4000-8000-000000000001", version: 3, previewKey: KEY, files, contentHash: "c".repeat(64), templateSlug: "restaurant-warm", builderVersion: "1.0.0",
    createdAt: "2026-12-01T10:00:00.000Z", siteName: "Chez Fictif — Café & Grill",
  };
  return { store, build, mem };
}
const SHARE: Files = {
  "index.html": "<!doctype html><title>Chez Fictif</title><link rel=stylesheet href=assets/site.css><a href=menu/index.html>Menu</a>",
  "menu/index.html": "<!doctype html><title>Menu</title><h1>Menu</h1>",
  "assets/site.css": "body{margin:0}",
  "assets/site.js": "document.title='x';",
  "robots.txt": "User-agent: *\nDisallow: /\n",
};
const REVIEW: Files = { "index.html": "<!doctype html><p>À confirmer — version INTERNE</p>", "assets/site.css": "/* interne */" };
const EXP = "2026-12-15T10:00:00.000Z";

describe("paquet d'export : contenu", () => {
  it("contient toutes les pages, CSS, JS, ressources, un README, les métadonnées et les sommes de contrôle, sous un seul dossier racine", async () => {
    const { store, build } = fixture(SHARE, REVIEW);
    const p = await buildPackage(build, EXP, store);
    expect(p.rootDir).toBe("demo-chez-fictif-cafe-grill-v3");
    const names = readZip(p.zip).map((e) => e.path.slice(p.rootDir.length + 1)).sort();
    expect(names).toEqual(["README.md", "SHA256SUMS.txt", "assets/site.css", "assets/site.js", "index.html", "menu/index.html", "robots.txt", "site-metadata.json"]);
    expect(readZip(p.zip).every((e) => e.path.startsWith(`${p.rootDir}/`))).toBe(true);
    expect(p.sha256).toBe(sha(p.zip));
  });

  it("n'inclut JAMAIS la version interne : ni ses fichiers, ni ses mentions « À confirmer »", async () => {
    const { store, build } = fixture(SHARE, REVIEW);
    const p = await buildPackage(build, EXP, store);
    const all = readZip(p.zip);
    expect(all.some((e) => e.content.toString("utf8").includes("INTERNE") || e.content.toString("utf8").includes("À confirmer"))).toBe(false);
    expect(all.find((e) => e.path.endsWith("/index.html") && !e.path.includes("menu"))!.content.toString()).toBe(SHARE["index.html"]);
  });

  it("README : prévisualisation sans serveur, avec serveur, vérification d'intégrité, mention « non officielle », expiration", async () => {
    const { store, build } = fixture(SHARE);
    const p = await buildPackage(build, EXP, store);
    const readme = readZip(p.zip).find((e) => e.path.endsWith("README.md"))!.content.toString("utf8");
    expect(readme).toMatch(/NON OFFICIELLE/);
    expect(readme).toMatch(/index\.html/);
    expect(readme).toMatch(/python3 -m http\.server/);
    expect(readme).toMatch(/sha256sum -c SHA256SUMS\.txt/);
    expect(readme).toMatch(/jusqu'au 2026-12-15/);
    expect(readme).toMatch(/noindex/);
  });

  it("métadonnées et sommes de contrôle exactes ; aucune donnée interne (identifiants, relecteur, dossier, avis)", async () => {
    const { store, build } = fixture(SHARE, REVIEW);
    const p = await buildPackage(build, EXP, store);
    const entries = readZip(p.zip);
    const meta = JSON.parse(entries.find((e) => e.path.endsWith("site-metadata.json"))!.content.toString("utf8"));
    expect(meta).toMatchObject({ format: "demo-export/1", site: { name: "Chez Fictif — Café & Grill", template: "restaurant-warm" }, demo: { version: 3, expiresAt: EXP, generatedAt: build.createdAt } });
    expect(Object.keys(meta).sort()).toEqual(["demo", "files", "format", "generator", "notice", "site"]);
    expect(JSON.stringify(meta)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|review|dossier|businessId|reviewed|admin/i);
    const sums = entries.find((e) => e.path.endsWith("SHA256SUMS.txt"))!.content.toString("utf8").trim().split("\n");
    for (const line of sums) {
      const [h, path] = line.split("  ") as [string, string];
      expect(sha(entries.find((e) => e.path === `${p.rootDir}/${path}`)!.content)).toBe(h);
    }
    expect(sums).toHaveLength(Object.keys(SHARE).length);
    for (const f of meta.files as { path: string; bytes: number; sha256: string }[]) expect(sha(entries.find((e) => e.path === `${p.rootDir}/${f.path}`)!.content)).toBe(f.sha256);
  });

  it("déterministe : mêmes entrées, mêmes octets, même empreinte ; une expiration différente change le paquet", async () => {
    const { store, build } = fixture(SHARE);
    const a = await buildPackage(build, EXP, store);
    const b = await buildPackage(build, EXP, store);
    expect(a.zip.equals(b.zip)).toBe(true);
    expect((await buildPackage(build, "2026-12-16T10:00:00.000Z", store)).sha256).not.toBe(a.sha256);
  });

  it("nom de dossier sûr pour un nom d'entreprise hostile", () => {
    expect(slugOf("../../Étoile du Sud !!")).toBe("etoile-du-sud");
    expect(slugOf("🍗🍗")).toBe("demo");
    expect(slugOf("A".repeat(200)).length).toBeLessThanOrEqual(40);
  });
});

describe("paquet d'export : refus", () => {
  it("version partageable absente ou sans accueil : refusée", async () => {
    const onlyReview = fixture({}, REVIEW);
    await expect(buildPackage(onlyReview.build, EXP, onlyReview.store)).rejects.toMatchObject({ code: "share_unavailable" });
    const noIndex = fixture({ "assets/site.css": "x{}" });
    await expect(buildPackage(noIndex.build, EXP, noIndex.store)).rejects.toMatchObject({ code: "share_unavailable" });
  });

  it("fichier altéré depuis la génération, ou disparu : refusé (empreinte SHA-256 de l'inventaire)", async () => {
    const f = fixture(SHARE);
    f.mem.set("share/assets/site.css", Buffer.from("body{background:url(//evil)}"));
    await expect(buildPackage(f.build, EXP, f.store)).rejects.toMatchObject({ code: "integrity" });
    const g = fixture(SHARE);
    g.mem.delete("share/menu/index.html");
    await expect(buildPackage(g.build, EXP, g.store)).rejects.toMatchObject({ code: "share_unavailable" });
  });

  it.each([
    [".env", "SUPABASE_SERVICE_ROLE_KEY=abc"],
    [".env.local", "X=1"],
    ["assets/.env", "X=1"],
    ["data.sqlite", "x"],
    ["db/dev.db", "x"],
    ["../secret.txt", "x"],
    ["id_rsa", "x"],
    ["assets/site.pem", "x"],
    ["node_modules/a.js", "x"],
    [".git/config", "x"],
  ])("fichier interdit « %s » dans l'inventaire : export refusé", async (path) => {
    const f = fixture({ ...SHARE, [path]: "contenu" });
    await expect(buildPackage(f.build, EXP, f.store)).rejects.toBeInstanceOf(PackageError);
  });

  it.each([
    ["clé privée", "-----BEGIN RSA PRIVATE KEY-----\nMIIE"],
    ["clé de paiement", "const k = 'sk_live_51H8abcdefghijklmnop';"],
    ["clé de service Supabase", "SUPABASE_SERVICE_ROLE_KEY"],
    ["variable d'infrastructure", "process.env.VERCEL_TOKEN"],
    ["jeton JWT", "t='eyJhbGciOiJIUzI1NiIsInR5cCI6IkpX.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrst'"],
    ["URL de base de données", "postgres://admin:motdepasse@db.exemple.com:5432/app"],
    ["clé d'accès AWS", "AKIAABCDEFGHIJKLMNOP"],
    ["jeton GitHub", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
  ])("secret dans un fichier du site (%s) : export refusé", async (label, text) => {
    for (const path of ["assets/site.js", "index.html", "robots.txt"]) {
      const f = fixture({ ...SHARE, [path]: `${SHARE[path] ?? ""}\n${text}` });
      await expect(buildPackage(f.build, EXP, f.store)).rejects.toMatchObject({ code: "secret_found" });
    }
    expect(label.length).toBeGreaterThan(0);
  });

  it("base de données SQLite déguisée en fichier du site : refusée", async () => {
    const f = fixture({ ...SHARE, "assets/site.js": Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.alloc(100)]) });
    await expect(buildPackage(f.build, EXP, f.store)).rejects.toMatchObject({ code: "forbidden_file" });
  });

  it("assertNoSecrets accepte un site normal", () => {
    for (const [p, c] of Object.entries(SHARE)) expect(() => assertNoSecrets(p, Buffer.from(c as string))).not.toThrow();
  });
});

