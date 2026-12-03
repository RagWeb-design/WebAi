import { decideDownload } from "@/agents/demo-publisher/download";
import { PublisherAdminRepository } from "@/agents/demo-publisher/repository";
import { LocalDemoStore } from "@/agents/website-builder/store";
import { getDevDb } from "@/db/dev";
import { asRole } from "@/db/role-client";
import { DEFAULT_DEMO_DIR } from "@/runners/handlers";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store", "x-robots-tag": "noindex", "x-content-type-options": "nosniff" } as const;

/**
 * Téléchargement d'un export ZIP. Les conditions de publication sont revérifiées à CHAQUE téléchargement et chaque téléchargement est
 * consigné dans l'historique (acte du tableau de bord, identité de l'humain déclaré). Le nom du fichier est dérivé du paquet (jamais de l'URL).
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string; publicationId: string }> }): Promise<Response> {
  const { id, publicationId } = await ctx.params;
  const { db, adminUserId } = await getDevDb();
  const repo = new PublisherAdminRepository(asRole(db, "app_admin", { adminUserId }), adminUserId);
  const d = await decideDownload(repo, new LocalDemoStore(DEFAULT_DEMO_DIR), id, publicationId);
  if (!d.ok) return new Response(d.reason, { status: d.status, headers: { ...NO_STORE, "content-type": "text/plain; charset=utf-8" } });
  const pub = (await repo.publication(publicationId))!;
  await repo.recordDownload(pub, { filename: d.filename });
  return new Response(new Uint8Array(d.zip), {
    headers: { ...NO_STORE, "content-type": "application/zip", "content-length": String(d.zip.length), "content-disposition": `attachment; filename="${d.filename}"`, "x-package-sha256": d.sha256 },
  });
}
