"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { hashInput } from "@/core/jobs";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { startProspectingRunner } from "@/runners/prospecting";
import { buildProspectingHandlers } from "@/runners/handlers";
import { processNextJob } from "@/runners/worker";

const MAX_PER_CLICK = 5;

/**
 * Traite les tâches d'audit en attente (développement local).
 *
 * Le runner de prospection est démarré avec son environnement vérifié (aucune clé d'infrastructure tolérée) et le seul rôle
 * `app_prospecting`. Les sites sont contactés par le client réseau sécurisé de l'auditeur ; le navigateur n'exécute aucun script.
 * Limité à quelques audits par clic pour garder la page réactive. En production, le runner séparé réclame ces tâches.
 */
export async function runPendingAudits(): Promise<void> {
  const params = new URLSearchParams();
  try {
    const runner = startProspectingRunner(process.env);
    const { db } = await getAppDb();
    const prospecting = asRole(db, "app_prospecting");
    const { handlers, close } = buildProspectingHandlers({ db: prospecting, env: runner.env });
    let done = 0;
    let retry = 0;
    let failed = 0;
    try {
      for (let i = 0; i < MAX_PER_CLICK; i++) {
        const r = await processNextJob({ db: prospecting, handlers: { audit: handlers.audit }, allowedSteps: ["audit"], workerId: "dev-auditor" });
        if (!r) break;
        if (r.outcome === "done") done++;
        else if (r.outcome === "retry") retry++;
        else failed++;
      }
    } finally {
      await close();
    }
    params.set("ok", `${done} audit(s) terminé(s)${retry ? `, ${retry} à réessayer plus tard` : ""}${failed ? `, ${failed} en échec` : ""}.`);
  } catch (e) {
    params.set("error", (e as Error).message);
  }
  redirect(`/auditor?${params.toString()}`);
}

const rerunSchema = z.object({ businessId: z.string().uuid(), auditId: z.string().uuid() });

/** Relance l'audit d'un prospect (nouvelle ligne d'historique) et le traite aussitôt. */
export async function rerunAudit(formData: FormData): Promise<void> {
  const parsed = rerunSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/auditor?error=Demande%20invalide.");
  const { businessId, auditId } = parsed.data!;
  const params = new URLSearchParams();
  try {
    const runner = startProspectingRunner(process.env);
    const { db } = await getAppDb();
    const input = { businessId, force: true, at: Date.now() };
    await db.query("select agency.enqueue_job('audit', $1::uuid, null, $2::jsonb, $3, $4)", [
      businessId, JSON.stringify({ businessId, force: true }), `audit-rerun-${hashInput(input)}`, hashInput(input),
    ]);
    const prospecting = asRole(db, "app_prospecting");
    const { handlers, close } = buildProspectingHandlers({ db: prospecting, env: runner.env });
    try {
      const r = await processNextJob({ db: prospecting, handlers: { audit: handlers.audit }, allowedSteps: ["audit"], workerId: "dev-auditor" });
      params.set(r?.outcome === "done" ? "ok" : "error", r?.outcome === "done" ? "Nouvelle analyse enregistrée." : (r?.error ?? "Analyse reportée : erreur passagère."));
    } finally {
      await close();
    }
  } catch (e) {
    params.set("error", (e as Error).message);
  }
  redirect(`/auditor/${auditId}?${params.toString()}`);
}
