import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { RenderMode, SiteFile } from "./render";

/**
 * Stockage LOCAL des sites générés (développement) : `<racine>/<clé>/<mode>/<chemin>`. Rien n'est publié : la prévisualisation est
 * servie par l'application elle-même (route protégée), jamais par un hébergement. Un stockage objet pourra le remplacer plus tard.
 * Écriture atomique (dossier temporaire puis renommage) : un échec en cours de route ne laisse jamais un site à moitié écrit.
 */
export interface DemoStore {
  write(key: string, mode: RenderMode, files: SiteFile[]): Promise<void>;
  read(key: string, mode: RenderMode, path: string): Promise<{ content: Buffer; contentType: string } | null>;
  remove(key: string): Promise<void>;
}

export const KEY_RE = /^[A-Za-z0-9_-]{8,80}$/;
/** Liste fermée des chemins qu'un site généré peut contenir (la lecture refuse tout autre chemin). */
export const FILE_PATH_RE = /^(index\.html|[a-z0-9-]+\/index\.html|assets\/[a-z0-9-]+\.(css|js|svg|png|jpg|webp)|robots\.txt)$/;

const TYPES: Record<string, string> = { html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", webp: "image/webp", txt: "text/plain; charset=utf-8" };

export class LocalDemoStore implements DemoStore {
  private readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }

  async write(key: string, mode: RenderMode, files: SiteFile[]): Promise<void> {
    if (!KEY_RE.test(key)) throw new Error("Clé de démonstration invalide.");
    for (const f of files) if (!FILE_PATH_RE.test(f.path)) throw new Error(`Chemin de fichier refusé : ${f.path}`);
    const final = join(this.root, key, mode);
    const tmp = join(this.root, key, `.${mode}-${process.pid}-${Date.now()}`);
    await rm(tmp, { recursive: true, force: true });
    try {
      for (const f of files) {
        const full = join(tmp, f.path);
        await mkdir(dirname(full), { recursive: true });
        await writeFile(full, f.content);
      }
      await rm(final, { recursive: true, force: true }); // une reprise réécrit les mêmes fichiers
      await rename(tmp, final);
    } catch (e) {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }
  }

  async read(key: string, mode: RenderMode, path: string): Promise<{ content: Buffer; contentType: string } | null> {
    if (!KEY_RE.test(key) || (mode !== "review" && mode !== "share")) return null;
    const rel = path === "" || path.endsWith("/") ? `${path}index.html` : path;
    if (!FILE_PATH_RE.test(rel)) return null;
    const full = resolve(this.root, key, mode, rel);
    if (!full.startsWith(join(this.root, key, mode) + sep)) return null;
    try {
      return { content: await readFile(full), contentType: TYPES[rel.split(".").pop()!] ?? "application/octet-stream" };
    } catch {
      return null;
    }
  }

  async remove(key: string): Promise<void> {
    if (!KEY_RE.test(key)) return;
    await rm(join(this.root, key), { recursive: true, force: true });
  }
}
