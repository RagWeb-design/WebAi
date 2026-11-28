import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, normalize, resolve, sep } from "node:path";

/** Stockage des captures d'écran. Local en développement ; un stockage objet pourra le remplacer sans toucher au reste. */
export interface ScreenshotStore {
  /** Enregistre une image et renvoie son chemin relatif au stockage. */
  save(key: string, label: string, data: Buffer): Promise<string>;
  read(relativePath: string): Promise<Buffer | null>;
}

const SAFE = /^[A-Za-z0-9_-]{1,80}$/;

export class LocalScreenshotStore implements ScreenshotStore {
  private readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }

  async save(key: string, label: string, data: Buffer): Promise<string> {
    if (!SAFE.test(key) || !SAFE.test(label)) throw new Error("Nom de capture invalide.");
    const dir = join(this.root, key);
    await mkdir(dir, { recursive: true });
    const rel = `${key}/${label}.jpg`;
    await writeFile(join(this.root, rel), data); // écraser est voulu : une reprise réécrit la même capture
    return rel;
  }

  /** Lecture protégée : le chemin doit rester dans le dossier de stockage (aucune traversée de répertoire). */
  async read(relativePath: string): Promise<Buffer | null> {
    const parts = relativePath.split("/");
    if (parts.length !== 2 || !SAFE.test(parts[0]!) || !/^[A-Za-z0-9_-]{1,80}\.jpg$/.test(parts[1]!)) return null;
    const full = resolve(this.root, normalize(relativePath));
    if (!full.startsWith(this.root + sep)) return null;
    try {
      return await readFile(full);
    } catch {
      return null;
    }
  }
}
