import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { SELFTEST_PATH, SELFTEST_STEPS, selftestState, verifySelftest, type SelftestStep } from "@/core/selftest-auth";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { runSelftestStep } from "@/integrations/osm-selftest";

/**
 * AUTO-TEST TEMPORAIRE d'OpenStreetMap (Preview uniquement ; supprimé après validation). Voir src/core/selftest-auth.ts pour les conditions.
 * Contrôle de signature refait ici, indépendamment du proxy (défense en profondeur). Une signature ne sert qu'une fois (journal en base).
 * Rien d'autre n'est accessible par cette route ; le rapport ne contient aucune donnée d'entreprise.
 */
export const maxDuration = 60;
export const dynamic = "force-dynamic";
const NO_STORE = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } as const;

export async function GET(req: NextRequest): Promise<NextResponse> {
  const sp = req.nextUrl.searchParams;
  const step = sp.get("step");
  const verdict = verifySelftest({ env: process.env, method: "GET", path: SELFTEST_PATH, step, n: sp.get("n"), timestamp: sp.get("ts"), signature: sp.get("sig"), remember: false });
  if (verdict === "disabled") return new NextResponse("Not found", { status: 404, headers: NO_STORE });
  if (verdict !== "ok") return new NextResponse("Authentification requise.", { status: 401, headers: NO_STORE });
  const state = selftestState(process.env);
  try {
    const { db } = await getAppDb();
    const reader = asRole(db, "app_prospecting");
    // usage unique : la signature (empreinte) est consignée avant l'exécution
    const fp = createHash("sha256").update(sp.get("sig")!).digest("hex").slice(0, 24);
    const used = Number((await reader.query<{ n: number }>("select count(*)::int n from agency.events where type = 'selftest.used' and data->>'sig' = $1", [fp])).rows[0]!.n);
    if (used > 0) return new NextResponse("Authentification requise.", { status: 401, headers: NO_STORE });
    await reader.query("select agency.log_event('selftest.used', null, $1::jsonb)", [JSON.stringify({ sig: fp })]);
    const report = await runSelftestStep({ db: reader, env: process.env }, step as SelftestStep, Number(sp.get("n")));
    return NextResponse.json({ ok: true, env: "preview", expiresAt: state.ok ? state.expiresAt.toISOString() : null, deployment: process.env.VERCEL_DEPLOYMENT_ID?.slice(-8) ?? null, report }, { headers: NO_STORE });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message.slice(0, 300) }, { status: 500, headers: NO_STORE });
  }
}
void SELFTEST_STEPS;
