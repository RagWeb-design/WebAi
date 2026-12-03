import { analytics, reportRows, toCsv } from "@/agents/agency-orchestrator/analytics";
import { ForbiddenError } from "@/agents/agency-orchestrator/admin";
import { can } from "@/agents/agency-orchestrator/policies";
import { periodSchema } from "@/agents/agency-orchestrator/validation";
import { human, reader, reportForbidden } from "../../data";

export const dynamic = "force-dynamic";

/** Export CSV : droit « analytics.export » ; les lignes financières n'y figurent qu'avec « finance.view ». Cellules neutralisées contre l'injection de formules. */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const parsed = periodSchema.safeParse({ from: url.searchParams.get("from") || undefined, to: url.searchParams.get("to") || undefined });
  if (!parsed.success) return new Response("Période invalide.", { status: 400 });
  const period = { from: parsed.data.from ?? null, to: parsed.data.to ?? null };
  if (period.from && period.to && period.from > period.to) return new Response("Période invalide.", { status: 400 });
  const admin = await human();
  try {
    await admin.require("analytics.export");
  } catch (e) {
    if (e instanceof ForbiddenError) { await reportForbidden(e, (await admin.me()).userId); return new Response("Accès refusé : droit « analytics.export » manquant.", { status: 403 }); }
    throw e;
  }
  const me = await admin.me();
  const report = await analytics((await reader()).sql, period, { includeFinance: can(me.role, "finance.view") });
  const name = `analyses-${period.from ?? "debut"}_${period.to ?? "fin"}.csv`;
  return new Response(toCsv(reportRows(report)), { status: 200, headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" } });
}
