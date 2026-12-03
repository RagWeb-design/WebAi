import { createHash } from "node:crypto";
import type { ManifestEntry } from "../website-builder/engine";
import { FILE_PATH_RE, type DemoStore } from "../website-builder/store";
import { createZip, type ZipEntry } from "./zip";

/**
 * Paquet d'export d'une démonstration : UNIQUEMENT la version PARTAGEABLE (mode `share`), relue depuis le stockage et comparée, fichier par fichier,
 * à l'inventaire SHA-256 enregistré par le Website Builder. Jamais la version interne (« À confirmer », mentions de provenance), jamais de secret,
 * de base de données ou de fichier d'environnement : chemins en liste fermée + contrôle du contenu. Déterministe : mêmes entrées, mêmes octets.
 */

export const PACKAGE_FORMAT = "demo-export/1";
export const PUBLISHER_VERSION = "1.0.0";
export const NOTICE = "Proposition de démonstration NON OFFICIELLE : elle n'a pas été approuvée par l'entreprise et ne doit pas être publiée ni diffusée sans accord.";

export class PackageError extends Error {
  constructor(readonly code: "share_unavailable" | "integrity" | "forbidden_file" | "secret_found" | "invalid", message: string) {
    super(message);
    this.name = "PackageError";
  }
}

export interface PackageBuild {
  id: string;
  version: number;
  previewKey: string;
  files: ManifestEntry[];
  contentHash: string;
  templateSlug: string;
  builderVersion: string;
  createdAt: string;
  /** Nom d'affichage (version partageable) : jamais l'identifiant du prospect. */
  siteName: string;
}

export interface BuiltPackage {
  zip: Buffer;
  sha256: string;
  rootDir: string;
  /** Fichiers de la démonstration + README, métadonnées et sommes de contrôle. */
  entries: { path: string; bytes: number; sha256: string }[];
}

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** Noms qui ne doivent JAMAIS figurer dans un export, quel que soit leur chemin. */
const FORBIDDEN_NAME = /(^|\/)(\.env[^/]*|\.git[^/]*|\.npmrc|\.netrc|node_modules|\.data|\.next|id_(rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*\.(sqlite3?|db|sql|dump|bak|pem|key|p12|pfx|jks|kdbx)|credentials[^/]*|secrets?[^/]*|dev-db[^/]*|pg_wal[^/]*|PG_VERSION)$/i;

/** Motifs de secrets, dans tout fichier texte du site. */
const SECRET_PATTERNS: [string, RegExp][] = [
  ["clé privée", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["clé de paiement", /\b(sk|rk)_(live|test)_[A-Za-z0-9]{10,}/],
  ["clé de service Supabase", /service[_-]?role/i],
  ["variable d'infrastructure", /\b(SUPABASE|VERCEL|STRIPE|AWS|GOOGLE_PLACES|PAGESPEED|DATABASE)_[A-Z_]*(KEY|TOKEN|SECRET|URL)\b/],
  ["jeton JWT", /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{8,}/],
  ["URL de base de données", /\bpostgres(ql)?:\/\/[^\s"']+:[^\s"']+@/i],
  ["clé d'accès AWS", /\bAKIA[0-9A-Z]{16}\b/],
  ["jeton GitHub", /\bgh[pousr]_[A-Za-z0-9]{20,}\b/],
];

const TEXT_EXT = /\.(html|css|js|svg|txt|json|md)$/i;

/** Contrôle de contenu : refuse un fichier d'environnement, une base ou un secret. Exporté pour les tests. */
export function assertNoSecrets(path: string, content: Buffer): void {
  if (FORBIDDEN_NAME.test(path)) throw new PackageError("forbidden_file", `Fichier interdit dans un export : ${path}`);
  if (content.subarray(0, 16).toString("latin1").startsWith("SQLite format 3")) throw new PackageError("forbidden_file", `Base de données détectée : ${path}`);
  if (!TEXT_EXT.test(path)) return;
  const text = content.toString("utf8");
  for (const [label, re] of SECRET_PATTERNS) if (re.test(text)) throw new PackageError("secret_found", `Secret détecté (${label}) dans ${path} : export refusé.`);
}

export function slugOf(name: string): string {
  const s = name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "");
  return s === "" ? "demo" : s;
}

const frDate = (iso: string) => new Date(iso).toISOString().slice(0, 10);

function readme(b: PackageBuild, expiresAt: string, root: string, files: { path: string; bytes: number }[]): string {
  return `# Démonstration de site web — ${b.siteName}

${NOTICE}

Cette archive contient un site web complet (pages HTML, feuilles de style, scripts et ressources locales). Elle n'a besoin d'aucune connexion Internet,
d'aucun compte et d'aucun logiciel payant. Version ${b.version} — valable jusqu'au ${frDate(expiresAt)}.

## Prévisualiser le site

1. **Extraire l'archive** dans un dossier (clic droit → « Extraire tout » sous Windows ; double-clic sous macOS ; \`unzip\` sous Linux).
2. **Le plus simple** : ouvrir le fichier \`index.html\` dans un navigateur (double-clic). Les liens de navigation fonctionnent sans serveur.
3. **Option (même rendu qu'en ligne)** : depuis le dossier extrait, lancer un petit serveur local, puis ouvrir http://localhost:8080 :
   \`python3 -m http.server 8080\`

## Contenu

${files.map((f) => `- \`${f.path.slice(root.length + 1)}\` (${f.bytes} octets)`).join("\n")}

## Vérifier l'intégrité

\`SHA256SUMS.txt\` liste l'empreinte SHA-256 de chaque fichier du site. Sous Linux ou macOS : \`sha256sum -c SHA256SUMS.txt\`.

## À savoir

- Les informations affichées proviennent de sources publiques et du dossier de l'entreprise ; rien n'a été inventé. Les éléments non confirmés ont été omis.
- Le formulaire de contact est une démonstration : il n'envoie rien.
- La page demande aux moteurs de recherche de ne pas l'indexer (\`noindex\`). Ne la publiez pas sans autorisation écrite de l'entreprise.
- \`site-metadata.json\` décrit la version (modèle, empreinte, dates) ; il ne contient aucun secret ni donnée interne.
`;
}

export async function buildPackage(build: PackageBuild, expiresAt: string, store: DemoStore): Promise<BuiltPackage> {
  const shareFiles = build.files.filter((f) => f.mode === "share");
  if (shareFiles.length === 0 || !shareFiles.some((f) => f.path === "index.html")) throw new PackageError("share_unavailable", "La version partageable n'est pas disponible pour cette démonstration.");
  const root = `demo-${slugOf(build.siteName)}-v${build.version}`;
  const site: ZipEntry[] = [];
  for (const f of [...shareFiles].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    if (!FILE_PATH_RE.test(f.path)) throw new PackageError("forbidden_file", `Chemin hors de la liste fermée : ${f.path}`);
    const got = await store.read(build.previewKey, "share", f.path);
    if (!got) throw new PackageError("share_unavailable", `Fichier de la version partageable introuvable : ${f.path}`);
    if (got.content.length !== f.bytes || sha(got.content) !== f.sha256) throw new PackageError("integrity", `Fichier altéré depuis sa génération : ${f.path}`);
    assertNoSecrets(f.path, got.content);
    site.push({ path: `${root}/${f.path}`, content: got.content });
  }
  const sums = Buffer.from(site.map((e) => `${sha(e.content)}  ${e.path.slice(root.length + 1)}`).join("\n") + "\n", "utf8");
  const meta = Buffer.from(JSON.stringify({
    format: PACKAGE_FORMAT,
    generator: `AI Web Agency Demo Publisher ${PUBLISHER_VERSION}`,
    notice: NOTICE,
    site: { name: build.siteName, template: build.templateSlug, builderVersion: build.builderVersion },
    demo: { version: build.version, contentHash: build.contentHash, generatedAt: build.createdAt, expiresAt },
    files: site.map((e) => ({ path: e.path.slice(root.length + 1), bytes: e.content.length, sha256: sha(e.content) })),
  }, null, 2) + "\n", "utf8");
  const readmeBuf = Buffer.from(readme(build, expiresAt, root, site.map((e) => ({ path: e.path, bytes: e.content.length }))), "utf8");
  const extras: ZipEntry[] = [
    { path: `${root}/README.md`, content: readmeBuf },
    { path: `${root}/SHA256SUMS.txt`, content: sums },
    { path: `${root}/site-metadata.json`, content: meta },
  ];
  for (const e of extras) assertNoSecrets(e.path, e.content);
  const all = [...site, ...extras];
  const zip = createZip(all);
  return { zip, sha256: sha(zip), rootDir: root, entries: all.map((e) => ({ path: e.path, bytes: e.content.length, sha256: sha(e.content) })) };
}
