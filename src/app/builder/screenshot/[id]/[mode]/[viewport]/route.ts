import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { createStores } from "@/runners/stores";

export const dynamic = "force-dynamic";

/** Capture d'écran d'une version. Le chemin vient de la base, jamais de l'URL ; la version partageable exige la validation humaine. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string; mode: string; viewport: string }> }): Promise<Response> {
  const { id, mode, viewport } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || (mode !== "review" && mode !== "share") || !["mobile", "tablet", "desktop"].includes(viewport)) return new Response("Introuvable", { status: 404 });
  const { db } = await getAppDb();
  const row = (await asRole(db, "app_prospecting").query<{ screenshots: { viewport: string; mode: string; path: string }[]; review_status: string }>("select screenshots, review_status from agency.site_builds where id = $1", [id])).rows[0];
  if (!row || (mode === "share" && row.review_status !== "validated")) return new Response("Introuvable", { status: 404 });
  const ref = row.screenshots.find((s) => s.viewport === viewport && s.mode === mode);
  if (!ref) return new Response("Introuvable", { status: 404 });
  const data = await createStores(db).builderShots.read(ref.path);
  if (!data) return new Response("Introuvable", { status: 404 });
  return new Response(new Uint8Array(data), { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=600", "x-content-type-options": "nosniff", "content-disposition": "inline", "x-robots-tag": "noindex" } });
}
