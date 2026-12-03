import type { SqlClient } from "@/db/sql";
import type { ScreenshotStore } from "./screenshots";

const SAFE = /^[A-Za-z0-9_-]{1,80}$/;
const KEY_OK = SAFE;

/** Captures d'écran dans PostgreSQL (déploiement Vercel). Mêmes noms et mêmes contrôles que le stockage local. */
export class PgScreenshotStore implements ScreenshotStore {
  constructor(private readonly db: SqlClient, private readonly namespace: "shot_audit" | "shot_builder") {}

  async save(key: string, label: string, data: Buffer): Promise<string> {
    if (!SAFE.test(key) || !SAFE.test(label)) throw new Error("Nom de capture invalide.");
    const rel = `${key}/${label}.jpg`;
    await this.db.transaction(async (tx) => {
      await tx.query("delete from agency.file_objects where namespace = $1 and object_key = $2 and path = $3", [this.namespace, key, `${label}.jpg`]); // écraser est voulu : une reprise réécrit la capture
      await tx.query("insert into agency.file_objects (namespace, object_key, path, content, content_type) values ($1, $2, $3, $4, 'image/jpeg')", [this.namespace, key, `${label}.jpg`, data]);
    });
    return rel;
  }

  async read(relativePath: string): Promise<Buffer | null> {
    const parts = relativePath.split("/");
    if (parts.length !== 2 || !KEY_OK.test(parts[0]!) || !/^[A-Za-z0-9_-]{1,80}\.jpg$/.test(parts[1]!)) return null;
    const { rows } = await this.db.query<{ content: Buffer }>("select content from agency.file_objects where namespace = $1 and object_key = $2 and path = $3", [this.namespace, parts[0], parts[1]]);
    return rows[0] ? Buffer.from(rows[0].content) : null;
  }
}
