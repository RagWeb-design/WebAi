"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { OutreachAgent } from "@/agents/outreach/agent";
import { OutreachAdminRepository } from "@/agents/outreach/repository";
import { loadProspectingEnv } from "@/core/env";
import { hashInput } from "@/core/jobs";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { buildProspectingHandlers } from "@/runners/handlers";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";
import { loadIntegrationsConfig } from "@/integrations/config";
import { createLlmProvider } from "@/integrations/llm/openai-compatible";
import { createAssistantInterpreter } from "@/integrations/llm/interpreter";
import { EventsQuotaLedger, QuotaGuard } from "@/integrations/quota";
import { quotaRules } from "@/integrations/rules";
import { runAssistant } from "@/workspace/orchestrator";
import type { AssistantReply } from "@/workspace/types";
import { ZONE_IDS, countryName, zoneOfCountry, type ZoneSelection } from "@/workspace/zones";

const ZONES = [...ZONE_IDS, "all"] as const;
const askSchema = z.object({
  requestId: z.string().uuid(),
  text: z.string().max(1000),
  zone: z.enum(ZONES),
  countryCode: z.string().length(2).nullish(),
  contextBusinessId: z.string().uuid().nullish(),
  confirmed: z.boolean().optional(),
});
export type AskInput = z.input<typeof askSchema>;

/**
 * Point d'entrée de l'assistant. Il ne contient AUCUNE logique métier : il assemble les agents existants (même runner de prospection,
 * rôle `app_prospecting`, environnement vérifié) et délègue à l'orchestrateur. Les erreurs sont renvoyées sous forme de réponse lisible.
 */
export async function askAssistant(input: AskInput): Promise<AssistantReply> {
  const at = new Date().toISOString();
  const fail = (text: string): AssistantReply => ({ requestId: typeof input?.requestId === "string" ? input.requestId : "invalide", understood: false, text, steps: [], at });
  const parsed = askSchema.safeParse(input);
  if (!parsed.success) return fail("Demande invalide : rien n'a été exécuté.");
  const p = parsed.data;
  try {
    const runner = startProspectingRunner(process.env);
    const { db } = await getAppDb();
    const prospecting = asRole(db, "app_prospecting");
    const { handlers, close } = buildProspectingHandlers({ db: prospecting, env: runner.env });
    try {
      const code = p.countryCode?.toUpperCase();
      // Interprète : règles d'abord ; modèle de langage GRATUIT seulement s'il est explicitement activé et sous quota (sinon : règles seules, comportement inchangé).
      const cfg = loadIntegrationsConfig(process.env);
      const interpreter = createAssistantInterpreter({ provider: createLlmProvider(cfg.llm), guard: new QuotaGuard(new EventsQuotaLedger(prospecting), quotaRules(cfg, runner.env.OVERPASS_DAILY_REQUEST_CAP)), maxOutputTokens: cfg.llm.maxOutputTokens, timeoutMs: cfg.llm.timeoutMs });
      return await runAssistant(
        { db: prospecting, env: runner.env, handlers, allowedSteps: runner.allowedSteps },
        { requestId: p.requestId, text: p.text, zone: p.zone, country: code && countryName(code) ? { code, name: countryName(code)! } : null, contextBusinessId: p.contextBusinessId ?? null, confirmed: p.confirmed === true },
        interpreter,
      );
    } finally {
      await close();
    }
  } catch (e) {
    return fail(`L'opération n'a pas pu être exécutée : ${(e as Error).message.slice(0, 300)}`);
  }
}

// ---------- préférence géographique (cookie : aucune donnée en base) ----------

export async function setProspectingZone(zone: string, countryCode?: string | null): Promise<void> {
  if (!(ZONES as readonly string[]).includes(zone)) return;
  const jar = await cookies();
  const opts = { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production" };
  jar.set("webai_zone", zone, opts);
  const code = countryCode?.toUpperCase();
  // le pays n'est conservé que s'il appartient à la zone choisie
  if (code && zone !== "all" && zoneOfCountry(code) === (zone as ZoneSelection)) jar.set("webai_country", code, opts);
  else jar.delete("webai_country");
}

// ---------- WhatsApp manuel : WebAI n'envoie JAMAIS ----------

const uuid = z.string().uuid();

/** Enregistre que le lien WhatsApp a été OUVERT depuis WebAI. Ce n'est pas un envoi : l'événement ne dit rien de plus. */
export async function logWhatsAppOpened(businessId: string, messageId: string): Promise<void> {
  if (!uuid.safeParse(businessId).success || !uuid.safeParse(messageId).success) return;
  const { db } = await getAppDb();
  await asRole(db, "app_prospecting").query("select agency.log_event('assistant.whatsapp_opened', $1::uuid, $2::jsonb)", [businessId, JSON.stringify({ messageId, channel: "whatsapp" })]);
}

function sender() {
  const env = loadProspectingEnv(process.env);
  return { agencyName: env.OUTREACH_AGENCY_NAME ?? null, senderName: env.OUTREACH_SENDER_NAME ?? null };
}
const back = (params: Record<string, string>): never => redirect(`/outreach/whatsapp?${new URLSearchParams(params).toString()}`);

/** Prépare le message WhatsApp d'UN prospect (même agent et mêmes règles qu'Outreach) : rien n'est envoyé. */
export async function prepareWhatsAppMessage(formData: FormData): Promise<void> {
  const id = uuid.safeParse(formData.get("businessId"));
  if (!id.success) return back({ error: "Demande invalide." });
  try {
    const { db } = await getAppDb();
    const prospecting = asRole(db, "app_prospecting");
    const open = Number((await prospecting.query<{ n: string }>("select count(*) n from agency.jobs where step = 'draft_outreach' and business_id = $1 and status in ('queued', 'running')", [id.data])).rows[0]?.n ?? 0);
    if (open > 0) return back({ error: "Une préparation est déjà en cours pour ce prospect." });
    const payload = { businessId: id.data, intent: "first_approach", channels: ["whatsapp"] };
    const input = { ...payload, at: Date.now() };
    await prospecting.query("select agency.enqueue_job('draft_outreach', $1::uuid, null, $2::jsonb, $3, $4)", [id.data, JSON.stringify(payload), `whatsapp-manual-${hashInput(input)}`, hashInput(input)]);
    const r = await processNextJob({ db: prospecting, handlers: { draft_outreach: new OutreachAgent({ db: prospecting, sender: sender() }) }, allowedSteps: ["draft_outreach"], workerId: "dev-outreach" });
    if (!r) return back({ error: "Aucune tâche à traiter." });
    if (r.outcome === "done") return back({ ok: "Message préparé. Rien n'a été envoyé : ouvrez WhatsApp pour le relire et l'envoyer vous-même." });
    const err = (await prospecting.query<{ last_error: string | null }>("select last_error from agency.jobs where id = $1", [r.jobId])).rows[0]?.last_error;
    return back({ error: err ?? r.error ?? "Aucun message préparé." });
  } catch (e) {
    // redirect() lève une exception de contrôle : on la laisse passer
    if ((e as { digest?: string }).digest?.startsWith("NEXT_REDIRECT")) throw e;
    return back({ error: (e as Error).message });
  }
}

/**
 * « J'ai envoyé ce message » : déclaration HUMAINE. Valide le brouillon (l'utilisateur l'a relu dans WhatsApp) puis le déclare envoyé
 * manuellement, avec les règles et les journaux d'Outreach. WebAI ne sait pas si le message est réellement parti : c'est SA déclaration.
 */
export async function declareContacted(formData: FormData): Promise<void> {
  const p = z.object({ businessId: uuid, messageId: uuid }).safeParse({ businessId: formData.get("businessId"), messageId: formData.get("messageId") });
  if (!p.success) return back({ error: "Demande invalide." });
  try {
    const { db, adminUserId } = await getAppDb();
    const repo = new OutreachAdminRepository(asRole(db, "app_admin", { adminUserId }), adminUserId, sender());
    const msg = await repo.message(p.data.messageId);
    if (!msg || msg.businessId !== p.data.businessId || msg.channel !== "whatsapp") return back({ error: "Ce message n'appartient pas à ce prospect." });
    if (msg.status === "pending_validation") {
      const v = await repo.validateMessage(p.data.messageId, "Relu dans WhatsApp par l'utilisateur, validé depuis la liste de prospection.");
      if (!v.ok) return back({ error: v.reason });
    }
    const r = await repo.markSent(p.data.messageId, "Déclaré envoyé par l'utilisateur depuis la liste de prospection WhatsApp.");
    return back(r.ok ? { ok: "Enregistré comme « contacté manuellement » (votre déclaration)." } : { error: r.reason });
  } catch (e) {
    if ((e as { digest?: string }).digest?.startsWith("NEXT_REDIRECT")) throw e;
    return back({ error: (e as Error).message });
  }
}
