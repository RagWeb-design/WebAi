import { PREVIEW_HEADERS } from "@/agents/website-builder/browser";
import { LocalDemoStore } from "@/agents/website-builder/store";
import { getDevDb } from "@/db/dev";
import { asRole } from "@/db/role-client";
import { DEFAULT_DEMO_DIR } from "@/runners/handlers";

export const dynamic = "force-dynamic";

/**
 * Prévisualisation LOCALE d'une démonstration générée. Le chemin du fichier ne vient JAMAIS de l'URL : l'URL ne porte qu'un identifiant
 * de version, un mode et un chemin relatif validé par la liste fermée du stockage (aucune traversée de répertoire).
 *  review : version interne (emplacements « À confirmer »), toujours consultable localement ;
 *  share  : version partageable, servie UNIQUEMENT après validation humaine de cette version.
 * Chaque réponse porte la politique CSP stricte, `noindex` et `nosniff` ; rien n'est publié.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string; mode: string; path?: string[] }> }): Promise<Response> {
  const { id, mode, path } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || (mode !== "review" && mode !== "share")) return new Response("Introuvable", { status: 404 });
  const { db } = await getDevDb();
  const row = (await asRole(db, "app_prospecting").query<{ preview_key: string; review_status: string }>("select preview_key, review_status from agency.site_builds where id = $1", [id])).rows[0];
  if (!row) return new Response("Introuvable", { status: 404 });
  if (mode === "share" && row.review_status !== "validated") {
    return new Response("La version partageable n'est disponible qu'après validation humaine de cette version.", { status: 403, headers: { "content-type": "text/plain; charset=utf-8", "x-robots-tag": "noindex" } });
  }
  const rel = (path ?? []).join("/");
  const file = await new LocalDemoStore(DEFAULT_DEMO_DIR).read(row.preview_key, mode, rel);
  if (!file) return new Response("Introuvable", { status: 404, headers: { "x-robots-tag": "noindex" } });
  return new Response(new Uint8Array(file.content), { headers: { ...PREVIEW_HEADERS, "content-type": file.contentType, "cache-control": "no-store", "content-disposition": "inline" } });
}
