import { join } from "node:path";
import { LocalScreenshotStore } from "@/agents/website-auditor/screenshots";
import { getDevDb } from "@/db/dev";
import { DEFAULT_SCREENSHOT_DIR } from "@/runners/handlers";

export const dynamic = "force-dynamic";

/**
 * Sert une capture d'écran d'un audit. Le chemin du fichier vient TOUJOURS de la base (jamais de l'URL) et le stockage
 * refuse toute traversée de répertoire : l'URL ne contient qu'un identifiant d'audit et le nom d'un format.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string; viewport: string }> }): Promise<Response> {
  const { id, viewport } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || (viewport !== "mobile" && viewport !== "desktop")) return new Response("Introuvable", { status: 404 });
  const { db } = await getDevDb();
  const row = (await db.query<{ screenshots: { viewport: string; path: string }[] }>("select screenshots from agency.audits where id = $1", [id])).rows[0];
  const ref = row?.screenshots.find((s) => s.viewport === viewport);
  if (!ref) return new Response("Introuvable", { status: 404 });
  const data = await new LocalScreenshotStore(join(DEFAULT_SCREENSHOT_DIR)).read(ref.path);
  if (!data) return new Response("Introuvable", { status: 404 });
  return new Response(new Uint8Array(data), {
    headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff", "content-disposition": "inline" },
  });
}
