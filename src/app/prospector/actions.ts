"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { SECTORS } from "@/agents/prospector/classify";
import { ProspectorAgent, createProvider } from "@/agents/prospector/prospector";
import { hashInput } from "@/core/jobs";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";

const form = z.object({
  sector: z.enum(["any", ...SECTORS.filter((s) => s !== "unknown")]),
  city: z.string().trim().min(1, "La ville est obligatoire.").max(80),
  limit: z.coerce.number().int().min(1).max(200),
  confirmPaid: z.string().optional(),
});

const back = (params: Record<string, string>): never => redirect(`/prospector?${new URLSearchParams(params).toString()}`);

/**
 * Lancement manuel d'une recherche (développement local).
 *
 * Le bouton met en file une tâche `discover`, puis la traite aussitôt avec le runner de prospection :
 * rôle `app_prospecting` uniquement, environnement vérifié (aucune clé d'infrastructure tolérée).
 * En production, ce serait le runner séparé qui réclamerait la tâche.
 */
export async function launchSearch(formData: FormData): Promise<void> {
  const parsed = form.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return back({ error: parsed.error.issues[0]?.message ?? "Formulaire invalide." });
  const { sector, city, limit, confirmPaid } = parsed.data;

  let runner;
  try {
    runner = startProspectingRunner(process.env);
  } catch (e) {
    return back({ error: (e as Error).message });
  }
  // Un appel payant exige une confirmation explicite, contrôlée côté serveur.
  if (runner.env.PROSPECTOR_PROVIDER === "google_places" && confirmPaid !== "yes") {
    return back({ error: "Google Places est facturé : cochez la confirmation pour lancer cette recherche." });
  }

  const { db } = await getAppDb();
  const prospecting = asRole(db, "app_prospecting");
  let provider;
  try {
    provider = createProvider(runner.env, { db: prospecting }); // OpenStreetMap : plafond et cache en base
  } catch (e) {
    return back({ error: (e as Error).message });
  }
  const payload = { sector, city, limit, trigger: "manual" as const };
  const input = { ...payload, at: Date.now() };
  await db.query("select agency.enqueue_job('discover', null, null, $1::jsonb, $2, $3)", [
    JSON.stringify(payload),
    `discover-${hashInput(input)}`,
    hashInput(input),
  ]);

  const report = await processNextJob({
    db: prospecting,
    handlers: { discover: new ProspectorAgent({ db: prospecting, provider, maxResultsCap: runner.env.PROSPECTOR_MAX_RESULTS_PER_RUN }) },
    allowedSteps: runner.allowedSteps,
    workerId: "dev-inline",
  });
  if (report?.outcome === "done") return back({ ok: "1" });
  return back({ error: report?.error ?? "Aucune tâche à traiter." });
}
