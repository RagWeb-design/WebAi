import { OnboardingRepository } from "@/agents/client-onboarding/repository";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Téléchargement d'un document du client : le document doit appartenir au projet de l'URL (isolation entre clients). Toujours en pièce jointe, jamais interprété. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string; docId: string }> }): Promise<Response> {
  const { id, docId } = await ctx.params;
  if (!UUID.test(id) || !UUID.test(docId)) return new Response("Introuvable", { status: 404 });
  const { db } = await getAppDb();
  const repo = new OnboardingRepository(asRole(db, "app_prospecting"));
  const doc = await repo.document(id, docId);
  if (!doc) return new Response("Introuvable", { status: 404 });
  return new Response(new Uint8Array(doc.content), {
    headers: {
      "content-type": doc.mime, "content-disposition": `attachment; filename="${doc.filename.replace(/[^\w.\- ]/g, "_")}"`, "cache-control": "no-store", "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}
