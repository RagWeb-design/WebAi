"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { OutreachAgent } from "@/agents/outreach/agent";
import { OutreachAdminRepository } from "@/agents/outreach/repository";
import { CHANNELS, KINDS } from "@/agents/outreach/types";
import { loadProspectingEnv } from "@/core/env";
import { hashInput } from "@/core/jobs";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { processNextJob } from "@/runners/worker";

/**
 * Actions du tableau de bord Outreach.
 *  - PRÉPARER des messages / détecter les relances : l'agent `draft_outreach` (rôle `app_prospecting`). Il propose, il n'envoie rien.
 *  - Tous les ACTES HUMAINS (modifier, valider, rejeter, déclarer « envoyé », enregistrer une réponse, décider d'un refus, d'une opposition…) :
 *    rôle `app_admin` avec l'identité de l'humain déclaré. « Envoyé manuellement » = l'humain a envoyé le message LUI-MÊME, ailleurs.
 * Aucun envoi, aucun compte connecté, aucun paiement, aucune campagne externe.
 */

const uuid = z.string().uuid();
type Outcome = { ok: string } | { error: string };

async function finish(target: string, run: () => Promise<Outcome>): Promise<never> {
  let out: Outcome;
  try {
    out = await run();
  } catch (e) {
    out = { error: (e as Error).message };
  }
  return redirect(`${target}?${new URLSearchParams(out).toString()}`);
}
const fromAdmin = (r: { ok: true } | { ok: false; reason: string }, ok: string): Outcome => (r.ok ? { ok } : { error: r.reason });

function sender() {
  const env = loadProspectingEnv(process.env);
  return { agencyName: env.OUTREACH_AGENCY_NAME ?? null, senderName: env.OUTREACH_SENDER_NAME ?? null };
}
async function human(): Promise<OutreachAdminRepository> {
  const { db, adminUserId } = await getAppDb();
  return new OutreachAdminRepository(asRole(db, "app_admin", { adminUserId }), adminUserId, sender());
}
const back = (businessId: string) => `/outreach/${businessId}`;

// ---------- agent : préparer ----------

const prepareSchema = z.object({ businessId: uuid, intent: z.enum(KINDS), force: z.string().optional() });

/** Met en file `draft_outreach` puis le traite. L'agent refuse (et consigne) si le prospect ne peut pas être contacté. */
export async function prepareMessages(formData: FormData): Promise<void> {
  const p = prepareSchema.safeParse({ businessId: formData.get("businessId"), intent: formData.get("intent"), force: formData.get("force") || undefined });
  if (!p.success) redirect("/outreach?error=Demande%20invalide.");
  const { businessId, intent, force } = p.data!;
  const channels = formData.getAll("channels").map(String).filter((c): c is (typeof CHANNELS)[number] => (CHANNELS as readonly string[]).includes(c));
  await finish(back(businessId), async () => {
    const { db } = await getAppDb();
    const prospecting = asRole(db, "app_prospecting");
    const open = Number((await prospecting.query<{ n: string }>("select count(*) n from agency.jobs where step = 'draft_outreach' and business_id = $1 and status in ('queued', 'running')", [businessId])).rows[0]!.n);
    if (open > 0) return { error: "Une préparation est déjà en cours pour ce prospect." };
    const payload = { businessId, intent, ...(channels.length > 0 ? { channels } : {}), ...(force ? { force: `ui-${Date.now()}` } : {}) };
    const input = { ...payload, at: Date.now() };
    await prospecting.query("select agency.enqueue_job('draft_outreach', $1::uuid, null, $2::jsonb, $3, $4)", [businessId, JSON.stringify(payload), `outreach-manual-${hashInput(input)}`, hashInput(input)]);
    const agent = new OutreachAgent({ db: prospecting, sender: sender() });
    const r = await processNextJob({ db: prospecting, handlers: { draft_outreach: agent }, allowedSteps: ["draft_outreach"], workerId: "dev-outreach" });
    if (!r) return { error: "Aucune tâche à traiter." };
    if (r.outcome === "done") return { ok: "Brouillons préparés : relisez-les, modifiez-les si besoin, puis validez-les. Rien n'a été envoyé." };
    return { error: (await prospecting.query<{ last_error: string | null }>("select last_error from agency.jobs where id = $1", [r.jobId])).rows[0]?.last_error ?? r.error ?? "Aucun brouillon préparé." };
  });
}

/** Détecte les relances échues et prépare leurs brouillons (à valider par un humain avant tout envoi). */
export async function scanFollowups(): Promise<void> {
  let q: string;
  try {
    const { db } = await getAppDb();
    const prospecting = asRole(db, "app_prospecting");
    const key = `outreach-scan-${Date.now()}`;
    await prospecting.query("select agency.enqueue_job('draft_outreach', null, null, $1::jsonb, $2, $3)", [JSON.stringify({ scan: true }), key, hashInput({ key })]);
    const agent = new OutreachAgent({ db: prospecting, sender: sender() });
    const r = await processNextJob({ db: prospecting, handlers: { draft_outreach: agent }, allowedSteps: ["draft_outreach"], workerId: "dev-outreach" });
    q = new URLSearchParams(r?.outcome === "done" ? { ok: "Relances échues examinées : les brouillons sont à valider." } : { error: r?.error ?? "Aucune tâche." }).toString();
  } catch (e) {
    q = new URLSearchParams({ error: (e as Error).message }).toString();
  }
  redirect(`/outreach?${q}`);
}

// ---------- humain ----------

const msgSchema = z.object({ businessId: uuid, messageId: uuid });

export async function editMessage(formData: FormData): Promise<void> {
  const p = msgSchema.extend({ subject: z.string().max(200).optional(), body: z.string().min(1).max(20000), note: z.string().max(1000).optional() }).safeParse(Object.fromEntries(formData));
  if (!p.success) redirect("/outreach?error=Demande%20invalide.");
  await finish(back(p.data!.businessId), async () => fromAdmin(await (await human()).editMessage(p.data!.messageId, { subject: p.data!.subject ?? null, body: p.data!.body }, p.data!.note ?? null), "Texte modifié : le message doit être validé à nouveau."));
}

export async function validateMessage(formData: FormData): Promise<void> {
  const p = msgSchema.extend({ note: z.string().max(1000).optional() }).safeParse(Object.fromEntries(formData));
  if (!p.success) redirect("/outreach?error=Demande%20invalide.");
  await finish(back(p.data!.businessId), async () => fromAdmin(await (await human()).validateMessage(p.data!.messageId, p.data!.note ?? null), "Message validé (aucun envoi : c'est à vous de l'envoyer, puis de le déclarer)."));
}

export async function rejectMessage(formData: FormData): Promise<void> {
  const p = msgSchema.extend({ reason: z.string().max(1000).optional() }).safeParse(Object.fromEntries(formData));
  if (!p.success) redirect("/outreach?error=Demande%20invalide.");
  await finish(back(p.data!.businessId), async () => fromAdmin(await (await human()).rejectMessage(p.data!.messageId, p.data!.reason ?? null), "Message rejeté."));
}

export async function markSent(formData: FormData): Promise<void> {
  const p = msgSchema.extend({ note: z.string().max(1000).optional(), confirm: z.literal("yes", { error: "Cochez la confirmation : vous déclarez avoir envoyé ce message vous-même." }) }).safeParse(Object.fromEntries(formData));
  const b = uuid.safeParse(formData.get("businessId"));
  if (!b.success) redirect("/outreach?error=Demande%20invalide.");
  await finish(back(b.data!), async () => (p.success ? fromAdmin(await (await human()).markSent(p.data.messageId, p.data.note ?? null), "Message déclaré envoyé manuellement. Les relances se programment selon les délais de la campagne.") : { error: p.error.issues[0]?.message ?? "Demande invalide." }));
}

export async function logReply(formData: FormData): Promise<void> {
  const p = z.object({ businessId: uuid, channel: z.enum(CHANNELS), text: z.string().min(1).max(4000) }).safeParse(Object.fromEntries(formData));
  if (!p.success) redirect("/outreach?error=Saisissez%20le%20texte%20de%20la%20r%C3%A9ponse.");
  await finish(back(p.data!.businessId), async () => fromAdmin(await (await human()).logReply(p.data!.businessId, p.data!.channel, p.data!.text), "Réponse enregistrée : les relances en cours sont annulées."));
}

const DECISIONS = ["interested", "refused", "do_not_contact", "converted", "to_follow_up"] as const;
export async function decide(formData: FormData): Promise<void> {
  const p = z.object({ businessId: uuid, to: z.enum(DECISIONS), note: z.string().max(1000).optional(), confirm: z.string().optional() }).safeParse(Object.fromEntries(formData));
  if (!p.success) redirect("/outreach?error=Demande%20invalide.");
  await finish(back(p.data!.businessId), async () => {
    if ((p.data!.to === "do_not_contact" || p.data!.to === "refused") && p.data!.confirm !== "yes") return { error: "Cochez la confirmation : cette décision arrête toute relance." };
    return fromAdmin(await (await human()).decide(p.data!.businessId, p.data!.to, p.data!.note ?? null), p.data!.to === "do_not_contact" ? "Prospect exclu définitivement : liste de suppression mise à jour." : "Statut mis à jour.");
  });
}

export async function cancelFollowup(formData: FormData): Promise<void> {
  const p = z.object({ businessId: uuid, followupId: uuid, reason: z.string().max(1000).optional() }).safeParse(Object.fromEntries(formData));
  if (!p.success) redirect("/outreach?error=Demande%20invalide.");
  await finish(back(p.data!.businessId), async () => fromAdmin(await (await human()).cancelFollowup(p.data!.followupId, p.data!.reason ?? null), "Relance annulée."));
}

export async function updateCampaign(formData: FormData): Promise<void> {
  const p = z.object({ campaignId: uuid, delays: z.string().max(40), maxFollowups: z.coerce.number().int().min(0).max(5) }).safeParse(Object.fromEntries(formData));
  if (!p.success) redirect("/outreach?error=Param%C3%A8tres%20invalides.");
  const delays = p.data!.delays.split(/[,\s]+/).filter(Boolean).map(Number);
  await finish("/outreach", async () => fromAdmin(await (await human()).updateCampaign(p.data!.campaignId, { delaysDays: delays, maxFollowups: p.data!.maxFollowups }), "Délais de relance mis à jour."));
}

