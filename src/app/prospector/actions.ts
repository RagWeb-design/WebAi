"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { SECTORS } from "@/agents/prospector/classify";
import { CSV_MAX_BYTES, describeImport, importCsv } from "@/agents/prospector/csv-import";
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

// ---------- import CSV de vraies entreprises (gratuit, aucun service externe) ----------

const importForm = z.object({ mode: z.enum(["preview", "import"]), country: z.string().length(2), enqueueAudit: z.string().optional() });
const backImport = (params: Record<string, string>): never => redirect(`/prospector?${new URLSearchParams(params).toString()}#import`);

/**
 * Importe un fichier CSV d'entreprises RÉELLES fourni par l'agence. « Aperçu » n'écrit rien ; « Importer » enregistre avec les mêmes règles que la recherche
 * (doublons, exclusions, faits sourcés, source « manual »). Rôle `app_prospecting`, comme la recherche. Les analyses (tâches d'audit) ne sont mises en file
 * que si la case est cochée.
 */
export async function importProspects(formData: FormData): Promise<void> {
  const parsed = importForm.safeParse(Object.fromEntries([...formData.entries()].filter(([, v]) => typeof v === "string")));
  if (!parsed.success) return backImport({ imperr: "Formulaire invalide." });
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return backImport({ imperr: "Choisissez un fichier CSV." });
  if (file.size > CSV_MAX_BYTES) return backImport({ imperr: `Fichier trop volumineux (${CSV_MAX_BYTES / 1024} Kio au plus).` });
  let out: { imp: string } | { imperr: string };
  try {
    const { db } = await getAppDb();
    const report = await importCsv(asRole(db, "app_prospecting"), await file.text(), { dryRun: parsed.data.mode === "preview", defaultCountry: parsed.data.country.toUpperCase(), enqueueAudit: parsed.data.enqueueAudit === "yes" });
    out = { imp: describeImport(report) };
  } catch (e) {
    out = { imperr: (e as Error).message.slice(0, 300) };
  }
  return backImport(out); // la redirection lève une exception de contrôle : elle reste HORS du try
}
