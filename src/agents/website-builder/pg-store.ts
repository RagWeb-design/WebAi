import type { SqlClient } from "@/db/sql";
import { FILE_PATH_RE, KEY_RE, type DemoStore } from "./store";
import type { RenderMode, SiteFile } from "./render";

const TYPES: Record<string, string> = { html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", webp: "image/webp", txt: "text/plain; charset=utf-8" };

/**
 * Stockage des sites générés dans PostgreSQL (déploiement Vercel : pas de disque durable). Mêmes règles que le stockage local :
 * liste fermée de chemins, clé validée, écriture atomique (transaction : un échec ne laisse jamais un site à moitié écrit).
 * Fichier d'un site = (namespace 'demo', clé, chemin « mode/chemin »).
 */
export class PgDemoStore implements DemoStore {
  constructor(private readonly db: SqlClient) {}

  async write(key: string, mode: RenderMode, files: SiteFile[]): Promise<void> {
    if (!KEY_RE.test(key)) throw new Error("Clé de démonstration invalide.");
    for (const f of files) if (!FILE_PATH_RE.test(f.path)) throw new Error(`Chemin de fichier refusé : ${f.path}`);
    await this.db.transaction(async (tx) => {
      await tx.query("delete from agency.file_objects where namespace = 'demo' and object_key = $1 and path like $2", [key, `${mode}/%`]); // une reprise réécrit les mêmes fichiers
      for (const f of files) {
        await tx.query("insert into agency.file_objects (namespace, object_key, path, content, content_type) values ('demo', $1, $2, $3, $4)",
          [key, `${mode}/${f.path}`, Buffer.from(f.content), TYPES[f.path.split(".").pop()!] ?? "application/octet-stream"]);
      }
    });
  }

  async read(key: string, mode: RenderMode, path: string): Promise<{ content: Buffer; contentType: string } | null> {
    if (!KEY_RE.test(key) || (mode !== "review" && mode !== "share")) return null;
    const rel = path === "" || path.endsWith("/") ? `${path}index.html` : path;
    if (!FILE_PATH_RE.test(rel)) return null;
    const { rows } = await this.db.query<{ content: Buffer; content_type: string }>("select content, content_type from agency.file_objects where namespace = 'demo' and object_key = $1 and path = $2", [key, `${mode}/${rel}`]);
    const r = rows[0];
    return r ? { content: Buffer.from(r.content), contentType: r.content_type } : null;
  }

  async remove(key: string): Promise<void> {
    if (!KEY_RE.test(key)) return;
    await this.db.query("delete from agency.file_objects where namespace = 'demo' and object_key = $1", [key]);
  }
}
