import { loadProspectingEnv } from "@/core/env";
import { renderQuotePdf } from "@/agents/sales-manager/quotes";
import { SalesRepository } from "@/agents/sales-manager/repository";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";

export const dynamic = "force-dynamic";

/** Export PDF d'une version de devis (lecture seule). Le PDF sert à un envoi MANUEL : la plateforme n'envoie rien. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string; versionId: string }> }): Promise<Response> {
  const { id, versionId } = await ctx.params;
  const { db } = await getAppDb();
  const repo = new SalesRepository(asRole(db, "app_prospecting"));
  const v = await repo.version(versionId);
  if (!v || v.opportunityId !== id) return new Response("Introuvable", { status: 404 });
  const currency = (await repo.currencies()).find((c) => c.code === v.currency) ?? { code: v.currency, name: v.currency, symbol: v.currency, minorUnits: 0, active: true };
  const pdf = renderQuotePdf(v, { currency, agencyName: loadProspectingEnv(process.env).OUTREACH_AGENCY_NAME ?? null, quoteNumber: v.number, createdAt: v.createdAt });
  return new Response(new Uint8Array(pdf), {
    headers: {
      "content-type": "application/pdf", "content-disposition": `attachment; filename="${v.number}-v${v.version}.pdf"`, "cache-control": "no-store", "x-content-type-options": "nosniff",
    },
  });
}
