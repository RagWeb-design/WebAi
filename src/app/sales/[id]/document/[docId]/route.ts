import { SalesRepository } from "@/agents/sales-manager/repository";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Téléchargement d'une pièce jointe (preuve fournie par le client : NON une confirmation bancaire). Jamais affichée dans la page : toujours en téléchargement. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string; docId: string }> }): Promise<Response> {
  const { id, docId } = await ctx.params;
  if (!UUID.test(id) || !UUID.test(docId)) return new Response("Introuvable", { status: 404 });
  const { db } = await getAppDb();
  const repo = new SalesRepository(asRole(db, "app_prospecting"));
  const owned = (await repo.documents(id)).some((d) => d.id === docId);
  const doc = owned ? await repo.document(docId) : null;
  if (!doc) return new Response("Introuvable", { status: 404 });
  return new Response(new Uint8Array(doc.bytes), {
    headers: {
      "content-type": doc.mime, "content-disposition": `attachment; filename="${doc.filename.replace(/[^\w.\- ]/g, "_")}"`, "cache-control": "no-store", "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}
