"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { BusinessResearchAgent } from "@/agents/business-research/agent";
import { DEFAULT_USER_AGENT, SafeFetcher } from "@/agents/website-auditor/safe-fetch";
import { hashInput } from "@/core/jobs";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";

const MAX_PER_CLICK = 5;
/** Limitation des demandes d'actualisation : pas de martèlement d'un site, ni du système. */
const MIN_MINUTES_BETWEEN_REFRESH = 5;
const MAX_REFRESH_PER_HOUR = 20;

function handlerFor(env: ReturnType<typeof startProspectingRunner>["env"], db: ReturnType<typeof asRole>) {
  return new BusinessResearchAgent({
    db,
    createFetcher: () => new SafeFetcher({ userAgent: DEFAULT_USER_AGENT, minDelayMs: 300 }),
    options: { providers: env.RESEARCH_PROVIDERS.split(",").map((p) => p.trim()).filter((p) => p !== ""), maxPages: env.RESEARCH_MAX_PAGES, totalTimeoutMs: env.RESEARCH_TIMEOUT_SECONDS * 1000 },
    freshnessHours: env.RESEARCH_FRESHNESS_HOURS,
  });
}

/**
 * Traite les tâches de recherche en attente (développement local).
 *
 * Le runner de prospection est démarré avec son environnement vérifié (aucune clé d'infrastructure tolérée) et le seul rôle
 * `app_prospecting`. Les sites sont contactés par le client réseau sécurisé de l'auditeur (protection SSRF, robots.txt respecté).
 * Limité à quelques recherches par clic. En production, le runner séparé réclame ces tâches.
 */
export async function runPendingResearch(): Promise<void> {
  const params = new URLSearchParams();
  try {
    const runner = startProspectingRunner(process.env);
    const { db } = await getAppDb();
    const prospecting = asRole(db, "app_prospecting");
    const research = handlerFor(runner.env, prospecting);
    let done = 0;
    let retry = 0;
    let failed = 0;
    for (let i = 0; i < MAX_PER_CLICK; i++) {
      const r = await processNextJob({ db: prospecting, handlers: { research }, allowedSteps: ["research"], workerId: "dev-research" });
      if (!r) break;
      if (r.outcome === "done") done++;
      else if (r.outcome === "retry") retry++;
      else failed++;
    }
    params.set("ok", `${done} dossier(s) traité(s)${retry ? `, ${retry} à réessayer plus tard` : ""}${failed ? `, ${failed} en échec` : ""}.`);
  } catch (e) {
    params.set("error", (e as Error).message);
  }
  redirect(`/research?${params.toString()}`);
}

const refreshSchema = z.object({ businessId: z.string().uuid(), dossierId: z.string().uuid() });

/** Actualise le dossier d'un prospect (nouvelle ligne d'historique, ancien dossier conservé) et le traite aussitôt. */
export async function refreshDossier(formData: FormData): Promise<void> {
  const parsed = refreshSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/research?error=Demande%20invalide.");
  const { businessId, dossierId } = parsed.data!;
  const params = new URLSearchParams();
  try {
    const runner = startProspectingRunner(process.env);
    const { db } = await getAppDb();
    const prospecting = asRole(db, "app_prospecting");

    // limitation des demandes : une actualisation en cours, une trop récente, ou trop nombreuses sur l'heure sont refusées
    const lim = (
      await prospecting.query<{ pending: string; recent: string; hour: string }>(
        `select count(*) filter (where business_id = $1 and status in ('queued', 'running')) as pending,
                count(*) filter (where business_id = $1 and created_at > now() - make_interval(mins => $2::int)) as recent,
                count(*) filter (where created_at > now() - interval '1 hour') as hour
           from agency.jobs where step = 'research' and payload->>'force' = 'true'`,
        [businessId, MIN_MINUTES_BETWEEN_REFRESH],
      )
    ).rows[0]!;
    if (Number(lim.pending) > 0) throw new Error("Une recherche est déjà en cours pour ce prospect.");
    if (Number(lim.recent) > 0) throw new Error(`Actualisation trop récente : attendez ${MIN_MINUTES_BETWEEN_REFRESH} minutes entre deux demandes.`);
    if (Number(lim.hour) >= MAX_REFRESH_PER_HOUR) throw new Error("Trop d'actualisations sur la dernière heure : réessayez plus tard.");

    const input = { businessId, force: true, at: Date.now() };
    await prospecting.query("select agency.enqueue_job('research', $1::uuid, null, $2::jsonb, $3, $4)", [
      businessId, JSON.stringify({ businessId, force: true }), `research-refresh-${hashInput(input)}`, hashInput(input),
    ]);
    const r = await processNextJob({ db: prospecting, handlers: { research: handlerFor(runner.env, prospecting) }, allowedSteps: ["research"], workerId: "dev-research" });
    params.set(r?.outcome === "done" ? "ok" : "error", r?.outcome === "done" ? "Dossier actualisé." : (r?.error ?? "Recherche reportée : erreur passagère."));
  } catch (e) {
    params.set("error", (e as Error).message);
  }
  redirect(`/research/${dossierId}?${params.toString()}`);
}
