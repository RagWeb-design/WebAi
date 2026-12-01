import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_SNAPSHOT_PAGES, SnapshotError, SnapshotFetcher, classifyUrl, importBundle, loadManifest, verifySnapshot } from "@/agents/website-auditor/snapshot";
import { FAKE_CONTACT, FAKE_HOME, FAKE_ORIGIN, FAKE_ROBOTS, makeBundle } from "./helpers/snapshot";

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "snapshot-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const imp = (text: string) => importBundle(dir, text, { allowedOrigin: FAKE_ORIGIN, now: () => new Date("2026-12-01T12:00:00Z") });
const refused = (text: string): SnapshotError => { try { imp(text); } catch (e) { return e as SnapshotError; } throw new Error("l'import aurait dû être refusé"); };
const noFiles = () => !existsSync(join(dir, "manifest.json")) && !existsSync(join(dir, "raw")) && !existsSync(join(dir, "bundles"));

describe("import : un fichier valide", () => {
  it("conserve les octets exacts, le fichier d'import d'origine et la provenance de chaque ressource", () => {
    const text = makeBundle([{ path: "/robots.txt", body: FAKE_ROBOTS }, { path: "/", body: FAKE_HOME, xRobotsTag: "all" }]);
    const r = imp(text);
    expect(r.accepted.map((a) => `${a.file}:${a.status}`)).toEqual(["robots.txt:added", "home.html:added"]);
    expect(readFileSync(join(dir, "raw/home.html"), "utf8")).toBe(FAKE_HOME);
    expect(readFileSync(join(dir, "raw/robots.txt"), "utf8")).toBe(FAKE_ROBOTS);
    expect(readFileSync(join(dir, r.bundleFile), "utf8")).toBe(text); // le fichier reçu est conservé tel quel
    const m = loadManifest(dir)!;
    expect(m.allowedOrigin).toBe(FAKE_ORIGIN);
    const home = m.entries.find((e) => e.file === "home.html")!;
    expect(home).toMatchObject({ kind: "page", requestedUrl: `${FAKE_ORIGIN}/`, status: 200, capturedBy: "user-browser", xRobotsTag: "all", importedAt: "2026-12-01T12:00:00.000Z", bundle: r.bundleFile });
    expect(home.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(verifySnapshot(dir)).toMatchObject({ ok: true, problems: [] });
  });

  it("nommage : robots.txt, sitemap.xml, accueil = home, chemins = identifiants sûrs", () => {
    expect(classifyUrl(`${FAKE_ORIGIN}/robots.txt`, FAKE_ORIGIN)).toMatchObject({ kind: "robots", file: "robots.txt" });
    expect(classifyUrl(`${FAKE_ORIGIN}/sitemap.xml`, FAKE_ORIGIN)).toMatchObject({ kind: "sitemap", file: "sitemap.xml" });
    expect(classifyUrl(`${FAKE_ORIGIN}/`, FAKE_ORIGIN).file).toBe("home.html");
    expect(classifyUrl(`${FAKE_ORIGIN}/À-Propos/`, FAKE_ORIGIN).file).toBe("a-propos.html");
    expect(classifyUrl(`${FAKE_ORIGIN}/menu/poulet.php`, FAKE_ORIGIN).file).toBe("menu-poulet-php.html");
    for (const u of ["/../../etc/passwd", "/%2e%2e/x", "/a/../../b"]) expect(classifyUrl(`${FAKE_ORIGIN}${u}`, FAKE_ORIGIN).file).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*\.html$/);
  });

  it("un second import identique est sans effet ; un contenu modifié remplace la version, l'ancienne est CONSERVÉE", () => {
    imp(makeBundle([{ path: "/", body: FAKE_HOME }]));
    expect(imp(makeBundle([{ path: "/", body: FAKE_HOME }])).accepted[0]!.status).toBe("unchanged");
    expect(imp(makeBundle([{ path: "/", body: FAKE_HOME + "<!-- v2 -->" }])).accepted[0]!.status).toBe("replaced");
    expect(readFileSync(join(dir, "raw/home.html"), "utf8")).toContain("v2");
    const old = readdirSync(join(dir, "raw/history"));
    expect(old).toHaveLength(1);
    expect(readFileSync(join(dir, "raw/history", old[0]!), "utf8")).toBe(FAKE_HOME);
    expect(loadManifest(dir)!.history).toHaveLength(1);
    expect(verifySnapshot(dir).ok).toBe(true);
  });
});

describe("import : refus (tout ou rien, rien n'est écrit)", () => {
  it("SHA-256 incorrect", () => {
    const e = refused(makeBundle([{ path: "/", body: FAKE_HOME }], FAKE_ORIGIN, { tamperSha: true }));
    expect(e.problems.join(" ")).toMatch(/SHA-256 INCORRECT/);
    expect(noFiles()).toBe(true);
  });
  it("taille incohérente", () => {
    expect(refused(makeBundle([{ path: "/", body: FAKE_HOME }], FAKE_ORIGIN, { tamperBytes: true })).problems.join(" ")).toMatch(/Taille incohérente/);
    expect(noFiles()).toBe(true);
  });
  it("un seul élément invalide fait refuser TOUT le fichier (même les éléments valides)", () => {
    const good = JSON.parse(makeBundle([{ path: "/", body: FAKE_HOME }]));
    const bad = JSON.parse(makeBundle([{ path: "/contact", body: FAKE_CONTACT }], FAKE_ORIGIN, { tamperSha: true }));
    refused(JSON.stringify({ ...good, items: [...good.items, ...bad.items] }));
    expect(noFiles()).toBe(true);
  });
  it.each([
    ["origine du fichier d'import étrangère", () => makeBundle([{ path: "/", body: "x" }], "https://www.autre-site.test")],
    ["sous-domaine voisin", () => makeBundle([{ path: "/", body: "x" }], "https://evil.chez-fictif.test")],
    ["http au lieu de https", () => makeBundle([{ path: "/", body: "x" }], "http://www.chez-fictif.test")],
    ["domaine nu (sans www)", () => makeBundle([{ path: "/", body: "x" }], "https://chez-fictif.test")],
  ])("domaine non autorisé : %s", (_n, make) => {
    expect(refused(make()).message).toMatch(/Domaine non autorisé|Import REFUSÉ/);
    expect(noFiles()).toBe(true);
  });
  it("URL demandée ou URL finale hors du domaine, identifiants, paramètres, fragment", () => {
    const base = JSON.parse(makeBundle([{ path: "/", body: "x" }]));
    const variant = (patch: Record<string, unknown>) => JSON.stringify({ ...base, items: [{ ...base.items[0], ...patch }] });
    expect(refused(variant({ requestedUrl: "https://www.autre-site.test/" })).problems.join(" ")).toMatch(/Domaine non autorisé/);
    expect(refused(variant({ requestedUrl: "https://www.chez-fictif.test@evil.test/" })).problems.join(" ")).toMatch(/Domaine non autorisé/);
    expect(refused(variant({ requestedUrl: "https://user:pw@www.chez-fictif.test/" })).problems.join(" ")).toMatch(/Domaine non autorisé/);
    expect(refused(variant({ requestedUrl: `${FAKE_ORIGIN}/?q=1` })).problems.join(" ")).toMatch(/paramètres/);
    expect(refused(variant({ requestedUrl: `${FAKE_ORIGIN}/#x` })).problems.join(" ")).toMatch(/paramètres|fragment/);
    expect(refused(variant({ finalUrl: "https://www.autre-site.test/" })).problems.join(" ")).toMatch(/Redirection vers un domaine non autorisé/);
    expect(refused(variant({ finalUrl: "http://www.chez-fictif.test/" })).problems.join(" ")).toMatch(/Redirection vers un domaine non autorisé/);
    expect(noFiles()).toBe(true);
  });
  it("format invalide : JSON illisible, champ en trop, encodage inconnu, base64 ou gzip corrompu", () => {
    const base = JSON.parse(makeBundle([{ path: "/", body: "x" }]));
    expect(refused("{pas du json").message).toMatch(/Format d'import invalide/);
    expect(refused(JSON.stringify({ ...base, extra: 1 })).message).toMatch(/Format d'import invalide/);
    expect(refused(JSON.stringify({ ...base, items: [{ ...base.items[0], encoding: "identity" }] })).message).toMatch(/Format d'import invalide/);
    expect(refused(JSON.stringify({ ...base, items: [{ ...base.items[0], data: "!!pas du base64!!" }] })).message).toMatch(/Format d'import invalide/);
    expect(refused(JSON.stringify({ ...base, items: [{ ...base.items[0], data: Buffer.from("pas du gzip").toString("base64") }] })).problems.join(" ")).toMatch(/illisible/);
    expect(refused(JSON.stringify({ ...base, format: "autre/9" })).message).toMatch(/Format d'import invalide/);
    expect(noFiles()).toBe(true);
  });
  it("auteur de la capture : « user-browser » par défaut, « user-device-script » accepté, toute autre valeur refusée", () => {
    const base = JSON.parse(makeBundle([{ path: "/", body: FAKE_HOME }]));
    expect(refused(JSON.stringify({ ...base, items: [{ ...base.items[0], capturedBy: "agent-du-projet" }] })).message).toMatch(/Format d'import invalide/);
    imp(JSON.stringify({ ...base, items: [{ ...base.items[0], capturedBy: "user-device-script" }] }));
    expect(loadManifest(dir)!.entries[0]!.capturedBy).toBe("user-device-script");
    rmSync(dir, { recursive: true, force: true });
    imp(makeBundle([{ path: "/", body: FAKE_HOME }])); // ancien format sans le champ
    expect(loadManifest(dir)!.entries[0]!.capturedBy).toBe("user-browser");
  });
  it("bombe de décompression : plafond de taille", () => {
    const huge = Buffer.alloc(3_000_000, 97);
    const base = JSON.parse(makeBundle([{ path: "/", body: "x" }]));
    const text = JSON.stringify({ ...base, items: [{ ...base.items[0], bytes: 1000, data: gzipSync(huge).toString("base64") }] });
    expect(refused(text).problems.join(" ")).toMatch(/illisible/);
    expect(noFiles()).toBe(true);
  });
  it(`au plus ${MAX_SNAPSHOT_PAGES} pages HTML (robots.txt et sitemap non comptés)`, () => {
    const pages = Array.from({ length: MAX_SNAPSHOT_PAGES }, (_, i) => ({ path: `/p${i}`, body: `<title>p${i}</title>` }));
    imp(makeBundle([{ path: "/robots.txt", body: FAKE_ROBOTS }, { path: "/sitemap.xml", body: "<urlset></urlset>" }, ...pages]));
    expect(loadManifest(dir)!.entries).toHaveLength(MAX_SNAPSHOT_PAGES + 2);
    expect(refused(makeBundle([{ path: "/une-de-trop", body: "<title>x</title>" }])).problems.join(" ")).toMatch(/Plus de 8 pages/);
    expect(loadManifest(dir)!.entries).toHaveLength(MAX_SNAPSHOT_PAGES + 2);
  });
  it("collision de noms (deux URL, même fichier) et doublon dans un même import", () => {
    imp(makeBundle([{ path: "/menu", body: "<title>a</title>" }]));
    expect(refused(makeBundle([{ path: "/menu/", body: "<title>b</title>" }])).problems.join(" ")).toMatch(/Collision de nom/);
    expect(refused(makeBundle([{ path: "/contact", body: "<title>c</title>" }, { path: "/contact", body: "<title>c</title>" }])).problems.join(" ")).toMatch(/deux fois/);
  });
});

describe("vérification hors ligne", () => {
  beforeEach(() => { imp(makeBundle([{ path: "/robots.txt", body: FAKE_ROBOTS }, { path: "/", body: FAKE_HOME }])); });
  it("détecte un fichier modifié, manquant ou ajouté à la main, et refuse de construire un client", () => {
    writeFileSync(join(dir, "raw/home.html"), FAKE_HOME.replace("Conakry", "Paris"));
    expect(verifySnapshot(dir).problems.join(" ")).toMatch(/SHA-256 différent|taille/);
    expect(() => new SnapshotFetcher(dir, { userAgent: "t" })).toThrow(/Instantané invalide/);
    writeFileSync(join(dir, "raw/home.html"), FAKE_HOME);
    expect(verifySnapshot(dir).ok).toBe(true);
    writeFileSync(join(dir, "raw/ajout.html"), "<title>x</title>");
    expect(verifySnapshot(dir).problems.join(" ")).toMatch(/non répertorié/);
    rmSync(join(dir, "raw/ajout.html"));
    rmSync(join(dir, "raw/robots.txt"));
    expect(verifySnapshot(dir).problems.join(" ")).toMatch(/robots\.txt : fichier brut manquant/);
  });
  it("détecte un manifeste falsifié vers un autre domaine", () => {
    const m = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    m.entries[0].requestedUrl = "https://www.autre-site.test/robots.txt";
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(m));
    expect(verifySnapshot(dir).problems.join(" ")).toMatch(/Domaine non autorisé/);
  });
  it("aucun instantané : non valide", () => {
    expect(verifySnapshot(join(dir, "inexistant")).ok).toBe(false);
  });
});

describe("SnapshotFetcher : client sans réseau", () => {
  const ua = "AIWebAgencyAuditBot/test";
  beforeEach(() => { imp(makeBundle([{ path: "/robots.txt", body: FAKE_ROBOTS }, { path: "/", body: FAKE_HOME, xRobotsTag: "noarchive", contentType: "text/html; charset=utf-8" }, { path: "/menu", body: "<title>m</title>", finalUrl: `${FAKE_ORIGIN}/menu/`, redirected: true }])); });

  it("rend le contenu importé avec sa provenance, sans délai, TLS, chaîne de redirections ni en-tête autre que content-type et x-robots-tag", async () => {
    const f = new SnapshotFetcher(dir, { userAgent: ua });
    const r = await f.fetch(`${FAKE_ORIGIN}/`);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.body.toString("utf8")).toBe(FAKE_HOME);
    expect(r).toMatchObject({ status: 200, egress: "snapshot", timings: null, chain: [], contentType: "text/html; charset=utf-8" });
    expect(r.tls).toBeUndefined();
    expect(Object.keys(r.headers).sort()).toEqual(["content-type", "x-robots-tag"]);
    expect(r.snapshot).toMatchObject({ file: "raw/home.html", capturedBy: "user-browser", requestedUrl: `${FAKE_ORIGIN}/`, redirected: false });
    expect(r.snapshot!.sha256).toBe(loadManifest(dir)!.entries.find((e) => e.file === "home.html")!.sha256);
    expect(r.bytes.transferred).toBe(0); // inconnu
    expect(f.userAgent).toBe(ua);
  });

  it("une ressource non importée est « non importée » (inconnue) : jamais 404, introuvable ni cassée", async () => {
    const f = new SnapshotFetcher(dir, { userAgent: ua });
    for (const u of [`${FAKE_ORIGIN}/contact`, `${FAKE_ORIGIN}/sitemap.xml`, `${FAKE_ORIGIN}/style.css`, "https://cdn.autre-site.test/x.js", `${FAKE_ORIGIN}/?page=2`]) {
      const r = await f.fetch(u);
      expect(r).toMatchObject({ ok: false, kind: "not_imported" });
    }
    expect(await f.fetch(`${FAKE_ORIGIN}/`, { method: "HEAD" })).toMatchObject({ ok: false, kind: "not_imported" }); // un HEAD supposerait une connexion
    expect(await f.fetch("pas une url")).toMatchObject({ ok: false, kind: "invalid_url" });
    expect(f.missing).toHaveLength(6);
  });

  it("une redirection observée rend aussi lisible l'URL finale ; tronque à maxBytes ; checkDestination ne contacte rien", async () => {
    const f = new SnapshotFetcher(dir, { userAgent: ua });
    expect((await f.fetch(`${FAKE_ORIGIN}/menu/`))).toMatchObject({ ok: true, finalUrl: `${FAKE_ORIGIN}/menu/` });
    const t = await f.fetch(`${FAKE_ORIGIN}/`, { maxBytes: 100 });
    expect(t).toMatchObject({ ok: true, truncated: true });
    if (t.ok) expect(t.body.length).toBe(100);
    expect(await f.checkDestination(`${FAKE_ORIGIN}/x`)).toEqual({ ok: true });
    expect(await f.checkDestination("https://www.autre-site.test/")).toMatchObject({ ok: false });
  });
});
