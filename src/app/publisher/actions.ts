"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { DemoPublisherAgent } from "@/agents/demo-publisher/agent";
import { PublisherAdminRepository, PublisherRepository } from "@/agents/demo-publisher/repository";
import { LocalDemoStore } from "@/agents/website-builder/store";
import { hashInput } from "@/core/jobs";
import { getDevDb } from "@/db/dev";
import { asRole } from "@/db/role-client";
import { DEFAULT_DEMO_DIR } from "@/runners/handlers";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";

/**
 * Actions du tableau de bord du Demo Publisher.
 *  - Actes HUMAINS (autoriser, révoquer, désactiver) : rôle `app_admin` avec l'identité de l'humain déclaré. L'agent ne peut pas les faire.
 *  - Préparation d'un export : l'agent `publish_demo` (rôle `app_prospecting`) revérifie TOUTES les conditions ; il refuse sinon.
 * Rien n'est hébergé, aucun domaine ni projet n'est créé, aucun paiement ni message n'est déclenché.
 */

const idSchema = z.string().uuid();
type Outcome = { ok: string } | { error: string };
/** Exécute une action et redirige APRÈS coup (une redirection lève une exception : jamais à l'intérieur d'un try). */
async function finish(buildId: string, run: () => Promise<Outcome>): Promise<never> {
  let out: Outcome;
  try {
    out = await run();
  } catch (e) {
    out = { error: (e as Error).message };
  }
  return redirect(`/publisher/${buildId}?${new URLSearchParams(out).toString()}`);
}
const fromAdmin = (r: { ok: true } | { ok: false; reason: string }, ok: string): Outcome => (r.ok ? { ok } : { error: r.reason });

async function humanRepo(): Promise<PublisherAdminRepository> {
  const { db, adminUserId } = await getDevDb();
  return new PublisherAdminRepository(asRole(db, "app_admin", { adminUserId }), adminUserId);
}

const shareSchema = z.object({
  buildId: idSchema, days: z.coerce.number().int().min(1).max(30), note: z.string().max(1000).optional(),
  confirm: z.literal("yes", { error: "Cochez la confirmation : l'autorisation doit être explicite." }),
});

/** Autorisation de partage : acte humain, distinct de la validation de la version. */
export async function grantShare(formData: FormData): Promise<void> {
  const id = idSchema.safeParse(formData.get("buildId"));
  if (!id.success) redirect("/publisher?error=Demande%20invalide.");
  const parsed = shareSchema.safeParse(Object.fromEntries(formData));
  await finish(id.data!, async () => {
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Demande invalide." };
    const r = await (await humanRepo()).grantShare(parsed.data.buildId, { scope: "zip_export", days: parsed.data.days, note: parsed.data.note?.trim() || null });
    return fromAdmin(r, `Partage autorisé pour ${parsed.data.days} jour(s). Aucun export n'a encore été préparé.`);
  });
}

const revokeSchema = z.object({ buildId: idSchema, shareId: idSchema, reason: z.string().max(1000).optional() });
export async function revokeShare(formData: FormData): Promise<void> {
  const p = revokeSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) redirect("/publisher?error=Demande%20invalide.");
  await finish(p.data!.buildId, async () => fromAdmin(await (await humanRepo()).revokeShare(p.data!.shareId, p.data!.reason ?? null), "Autorisation révoquée ; les exports qu'elle couvrait sont désactivés."));
}

const deactivateSchema = z.object({ buildId: idSchema, publicationId: idSchema.optional(), reason: z.string().max(1000).optional() });
/** Désactive une publication (si `publicationId`) ou toute la démonstration (publications + autorisations). */
export async function deactivate(formData: FormData): Promise<void> {
  const raw = Object.fromEntries(formData);
  const p = deactivateSchema.safeParse({ ...raw, publicationId: raw["publicationId"] || undefined });
  if (!p.success) redirect("/publisher?error=Demande%20invalide.");
  await finish(p.data!.buildId, async () => {
    const repo = await humanRepo();
    return p.data!.publicationId
      ? fromAdmin(await repo.deactivatePublication(p.data!.publicationId, p.data!.reason ?? null), "Export désactivé.")
      : fromAdmin(await repo.deactivateDemo(p.data!.buildId, p.data!.reason ?? null), "Démonstration désactivée : exports désactivés et autorisations révoquées.");
  });
}

const exportSchema = z.object({ buildId: idSchema });

/** Prépare l'export ZIP : met en file `publish_demo` puis le traite. L'agent refuse (et consigne) si une condition manque. */
export async function prepareExport(formData: FormData): Promise<void> {
  const p = exportSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) redirect("/publisher?error=Demande%20invalide.");
  const buildId = p.data!.buildId;
  await finish(buildId, async () => {
    const runner = startProspectingRunner(process.env);
    const { db } = await getDevDb();
    const prospecting = asRole(db, "app_prospecting");
    const loaded = await new PublisherRepository(prospecting).loadBuild(buildId);
    if (!loaded) return { error: "Version introuvable." };
    const open = Number((await prospecting.query<{ n: string }>("select count(*) n from agency.jobs where step = 'publish_demo' and business_id = $1 and status in ('queued', 'running')", [loaded.business.id])).rows[0]!.n);
    if (open > 0) return { error: "Une préparation d'export est déjà en cours pour ce prospect." };
    const payload = { businessId: loaded.business.id, buildId, channel: "zip", manual: true };
    const input = { ...payload, at: Date.now() };
    await prospecting.query("select agency.enqueue_job('publish_demo', $1::uuid, null, $2::jsonb, $3, $4)", [loaded.business.id, JSON.stringify(payload), `publish-manual-${hashInput(input)}`, hashInput(input)]);
    const agent = new DemoPublisherAgent({
      db: prospecting, store: new LocalDemoStore(DEFAULT_DEMO_DIR), exportTtlDays: runner.env.PUBLISHER_EXPORT_TTL_DAYS,
      hosting: { settings: { enabled: runner.env.PUBLISHER_HOSTING_ENABLED, providerId: runner.env.PUBLISHER_HOSTING_PROVIDER ?? null } },
    });
    const r = await processNextJob({ db: prospecting, handlers: { publish_demo: agent }, allowedSteps: ["publish_demo"], workerId: "dev-publisher" });
    if (!r) return { error: "Aucune tâche à traiter." };
    if (r.outcome === "done") return { ok: "Export prêt : téléchargez-le ci-dessous." };
    const why = (await prospecting.query<{ last_error: string | null }>("select last_error from agency.jobs where id = $1", [r.jobId])).rows[0]?.last_error ?? r.error ?? "Export refusé.";
    return { error: why };
  });
}

/** Fait expirer les publications échues (tâche `purge_demo` traitée à la demande en développement). */
export async function expireNow(): Promise<void> {
  let q: string;
  try {
    const { db } = await getDevDb();
    const n = await new PublisherRepository(asRole(db, "app_prospecting")).expireDue();
    q = new URLSearchParams({ ok: `${n} export(s) arrivé(s) à échéance marqué(s) « expiré ».` }).toString();
  } catch (e) {
    q = new URLSearchParams({ error: (e as Error).message }).toString();
  }
  redirect(`/publisher?${q}`);
}
