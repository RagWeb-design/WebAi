import { createHash } from "node:crypto";
import { posix } from "node:path";

/**
 * Aperçu intégré (iframe `sandbox="allow-scripts"`, sans `allow-same-origin`) : le document est dans une origine opaque, et ses sous-ressources
 * (feuille de style, script) sont des requêtes séparées qui, derrière la protection d'accès, n'aboutissent pas toujours (aperçu sans mise en forme).
 * Plutôt que d'affaiblir le cloisonnement, la route d'aperçu place la feuille de style et le script DANS la page servie, et les autorise dans la
 * politique CSP par leur EMPREINTE (sha256) : seul ce contenu exact peut s'exécuter ; aucune permission générale (`unsafe-inline`) n'est ajoutée.
 * Les fichiers stockés et l'export ne sont pas modifiés : seule la réponse de l'aperçu l'est.
 */
const MAX_ASSET_BYTES = 300_000;
const LINK_RE = /<link rel="stylesheet" href="([^"<>\s]+)">/g;
const SCRIPT_RE = /<script src="([^"<>\s]+)" defer><\/script>/g;
const ASSET_PATH_RE = /^[A-Za-z0-9_\-./]{1,200}$/;

export interface InlineResult {
  html: string;
  styleHashes: string[];
  scriptHashes: string[];
}

/** Chemin d'un fichier du site visé par un lien RELATIF depuis une page ; null si le lien sort du site, est absolu ou inattendu. */
export function resolveAsset(pagePath: string, href: string): string | null {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:|^\/|\\|\?|#/.test(href)) return null;
  const resolved = posix.normalize(posix.join(posix.dirname(pagePath), href));
  if (resolved.startsWith("..") || resolved.startsWith("/") || !ASSET_PATH_RE.test(resolved)) return null;
  return resolved;
}

const sha256 = (text: string): string => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

export async function inlinePreviewAssets(html: string, pagePath: string, read: (path: string) => Promise<string | null>): Promise<InlineResult> {
  const styleHashes: string[] = [];
  const scriptHashes: string[] = [];
  const cache = new Map<string, string | null>();
  const load = async (href: string, forbidden: RegExp): Promise<string | null> => {
    const path = resolveAsset(pagePath, href);
    if (!path) return null;
    if (!cache.has(path)) {
      const text = await read(path);
      cache.set(path, text !== null && Buffer.byteLength(text, "utf8") <= MAX_ASSET_BYTES && !forbidden.test(text) ? text : null);
    }
    return cache.get(path) ?? null;
  };

  let out = html;
  // feuilles de style : <link rel="stylesheet" href="…"> → <style>…</style> (contenu sans « </style »)
  for (const m of [...html.matchAll(LINK_RE)]) {
    const css = await load(m[1]!, /<\/style/i);
    if (css === null) continue; // non remplaçable : la balise d'origine reste telle quelle
    out = out.replace(m[0], `<style>${css}</style>`);
    styleHashes.push(sha256(css));
  }
  // scripts différés : exécutés après l'analyse du document, donc placés en fin de <body> (contenu sans « </script » ni « <!-- »)
  const scripts: string[] = [];
  for (const m of [...html.matchAll(SCRIPT_RE)]) {
    const js = await load(m[1]!, /<\/script|<!--/i);
    if (js === null) continue;
    out = out.replace(m[0], "");
    scripts.push(`<script>${js}</script>`);
    scriptHashes.push(sha256(js));
  }
  if (scripts.length > 0) {
    const tag = scripts.join("\n");
    out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, () => `${tag}\n</body>`) : `${out}\n${tag}`;
  }
  return { html: out, styleHashes: [...new Set(styleHashes)], scriptHashes: [...new Set(scriptHashes)] };
}

/** Politique CSP de l'aperçu : la même, avec les empreintes exactes du contenu inséré (jamais `unsafe-inline`). */
export function previewCsp(base: string, r: Pick<InlineResult, "styleHashes" | "scriptHashes">): string {
  let csp = base;
  if (r.styleHashes.length > 0) csp = csp.replace("style-src 'self'", `style-src 'self' ${r.styleHashes.join(" ")}`);
  if (r.scriptHashes.length > 0) csp = csp.replace("script-src 'self'", `script-src 'self' ${r.scriptHashes.join(" ")}`);
  return csp;
}
