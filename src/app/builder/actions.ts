"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { BuilderReviewRepository } from "@/agents/website-builder/repository";
import { hashInput } from "@/core/jobs";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { buildProspectingHandlers } from "@/runners/handlers";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";

const MAX_PER_CLICK = 2;
/** Limitation des demandes : pas de martèlement du système, ni de génération en rafale. */
const MIN_MINUTES_BETWEEN_BUILDS = 2;
const MAX_BUILDS_PER_HOUR = 30;

/**
 * Traite les tâches de génération en attente (développement local). Le runner de prospection est démarré avec son environnement
 * vérifié (aucune clé d'infrastructure tolérée) et le seul rôle `app_prospecting`. La démonstration reste LOCALE : rien n'est publié.
 */
async function processBuilds(max: number): Promise<{ done: number; retry: number; failed: number; needsHuman: number; error?: string }> {
  const runner = startProspectingRunner(process.env);
  const { db } = await getAppDb();
  const prospecting = asRole(db, "app_prospecting");
  const { handlers, close } = buildProspectingHandlers({ db: prospecting, env: runner.env });
  const out = { done: 0, retry: 0, failed: 0, needsHuman: 0, error: undefined as string | undefined };
  try {
    for (let i = 0; i < max; i++) {
      const r = await processNextJob({ db: prospecting, handlers: { build_demo: handlers.build_demo! }, allowedSteps: ["build_demo"], workerId: "dev-builder" });
      if (!r) break;
      if (r.outcome === "done") out.done++;
      else if (r.outcome === "retry") out.retry++;
      else if (r.outcome === "needs_human") { out.needsHuman++; out.error = r.error; }
      else { out.failed++; out.error = r.error; }
    }
  } finally {
    await close();
  }
  return out;
}

const summary = (r: Awaited<ReturnType<typeof processBuilds>>) =>
  `${r.done} démonstration(s) générée(s)${r.retry ? `, ${r.retry} à réessayer plus tard` : ""}${r.needsHuman ? `, ${r.needsHuman} demandent un humain` : ""}${r.failed ? `, ${r.failed} en échec` : ""}.`;

export async function runPendingBuilds(): Promise<void> {
  const params = new URLSearchParams();
  try {
    const r = await processBuilds(MAX_PER_CLICK);
    params.set(r.failed || r.needsHuman ? "error" : "ok", r.failed || r.needsHuman ? `${summary(r)} ${r.error ?? ""}`.trim() : summary(r));
  } catch (e) {
    params.set("error", (e as Error).message);
  }
  redirect(`/builder?${params.toString()}`);
}

const startSchema = z.object({ businessId: z.string().uuid(), dossierId: z.string().uuid(), force: z.string().optional(), from: z.string().optional() });

/**
 * Met en file une génération pour un prospect (et la traite aussitôt). `force` = nouvelle version même si le contenu est identique,
 * ou squelette partiel pour un dossier trop pauvre : toujours une demande humaine explicite.
 */
export async function startBuild(formData: FormData): Promise<void> {
  const parsed = startSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/builder?error=Demande%20invalide.");
  const { businessId, dossierId, force, from } = parsed.data!;
  const back = (p: URLSearchParams) => redirect(`${from && /^\/builder\/[0-9a-f-]{36}$/i.test(from) ? from : "/builder"}?${p.toString()}`);
  const params = new URLSearchParams();
  try {
    const { db } = await getAppDb();
    const prospecting = asRole(db, "app_prospecting");
    const lim = (await prospecting.query<{ pending: string; recent: string; hour: string }>(
      `select count(*) filter (where business_id = $1 and status in ('queued', 'running')) as pending,
              count(*) filter (where business_id = $1 and created_at > now() - make_interval(mins => $2::int)) as recent,
              count(*) filter (where created_at > now() - interval '1 hour') as hour
         from agency.jobs where step = 'build_demo' and payload->>'manual' = 'true'`, [businessId, MIN_MINUTES_BETWEEN_BUILDS])).rows[0]!;
    if (Number(lim.pending) > 0) throw new Error("Une génération est déjà en cours pour ce prospect.");
    if (Number(lim.recent) > 0) throw new Error(`Demande trop récente : attendez ${MIN_MINUTES_BETWEEN_BUILDS} minutes entre deux générations.`);
    if (Number(lim.hour) >= MAX_BUILDS_PER_HOUR) throw new Error("Trop de générations sur la dernière heure : réessayez plus tard.");
    const payload = { businessId, dossierId, manual: true, ...(force === "1" ? { force: true } : {}) };
    const input = { ...payload, at: Date.now() };
    await prospecting.query("select agency.enqueue_job('build_demo', $1::uuid, null, $2::jsonb, $3, $4)", [businessId, JSON.stringify(payload), `build-manual-${hashInput(input)}`, hashInput(input)]);
    const r = await processBuilds(1);
    params.set(r.failed || r.needsHuman || r.retry ? "error" : "ok", r.failed || r.needsHuman || r.retry ? `${summary(r)} ${r.error ?? ""}`.trim() : "Démonstration générée.");
  } catch (e) {
    params.set("error", (e as Error).message);
  }
  back(params);
}

const reviewSchema = z.object({ buildId: z.string().uuid(), decision: z.enum(["validated", "needs_fix"]), note: z.string().max(1000).optional() });

/**
 * Avis HUMAIN sur une version : seule action de ce module qui utilise le rôle du tableau de bord (`app_admin`, avec l'identité de
 * l'humain déclaré). Valider ne publie rien et ne partage rien : la suite (présentation, partage externe) reste une décision humaine.
 */
export async function reviewBuild(formData: FormData): Promise<void> {
  const parsed = reviewSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/builder?error=Demande%20invalide.");
  const { buildId, decision, note } = parsed.data!;
  const params = new URLSearchParams();
  try {
    const { db, adminUserId } = await getAppDb();
    const r = await new BuilderReviewRepository(asRole(db, "app_admin", { adminUserId }), adminUserId).review(buildId, decision, note?.trim() || null);
    if (r.ok) params.set("ok", decision === "validated" ? "Démonstration marquée comme validée (aucun partage n'a été effectué)." : "Démonstration marquée « à corriger ».");
    else params.set("error", r.reason);
  } catch (e) {
    params.set("error", (e as Error).message);
  }
  redirect(`/builder/${buildId}?${params.toString()}`);
}
