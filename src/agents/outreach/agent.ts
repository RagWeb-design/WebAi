import { z } from "zod";
import type { AgentContext, AgentHandler, AgentOutcome } from "@/core/agent";
import { NeedsHumanError, PermanentError } from "@/core/errors";
import type { Job } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import { generateDrafts } from "./generator";
import { OutreachRepository } from "./repository";
import { CHANNELS, KINDS, type Kind, type SenderIdentity } from "./types";

export interface OutreachAgentDeps {
  db: SqlClient;
  /** Identité de l'expéditeur, issue de la configuration. Absente = emplacements « {{…}} » à compléter par un humain. */
  sender: SenderIdentity;
  /** Nombre maximal de relances examinées par passage de détection. */
  scanLimit?: number;
}

const draftSchema = z.object({
  businessId: z.string().uuid(),
  intent: z.enum(KINDS).default("first_approach"),
  channels: z.array(z.enum(CHANNELS)).min(1).optional(),
  /** Nonce de régénération explicite (demande humaine d'une nouvelle version). */
  force: z.string().max(64).optional(),
  followupId: z.string().uuid().optional(),
});
const scanSchema = z.object({ scan: z.literal(true), limit: z.number().int().min(1).max(100).optional() });

/**
 * Agent Outreach (`draft_outreach`) : PRÉPARE des communications et les soumet à la validation d'un humain. Il ne peut pas envoyer de message, connecter un compte
 * WhatsApp ou e-mail, dépenser, toucher aux informations financières, lancer une campagne externe, ni contourner la liste de suppression : il n'a ni l'identifiant d'un
 * humain, ni le droit SQL de valider, rejeter, modifier un texte ou déclarer un envoi. Il ne met AUCUNE suite en file.
 *
 *  { businessId, intent, channels?, force? } : brouillons (plusieurs variantes par canal) pour un prospect ;
 *  { scan: true }                             : détecte les relances échues et prépare leurs brouillons (à valider par un humain avant tout envoi).
 */
export class OutreachAgent implements AgentHandler {
  private readonly repo: OutreachRepository;
  constructor(private readonly deps: OutreachAgentDeps) {
    this.repo = new OutreachRepository(deps.db);
  }

  async run(job: Job, ctx: AgentContext): Promise<AgentOutcome> {
    const scan = scanSchema.safeParse(job.payload);
    if (scan.success) return this.scan(ctx, scan.data.limit ?? this.deps.scanLimit ?? 20);
    const parsed = draftSchema.safeParse({ ...job.payload, businessId: job.leadId ?? job.payload["businessId"] });
    if (!parsed.success) throw new PermanentError(`Charge utile invalide pour draft_outreach : ${parsed.error.message}`);
    const r = await this.prepare(job, ctx, parsed.data.businessId, parsed.data.intent, { channels: parsed.data.channels, force: parsed.data.force ?? null, followupId: parsed.data.followupId ?? null });
    if (!r.ok) throw new NeedsHumanError(r.reason);
    return { kind: "done", next: [] }; // aucune suite automatique : validation et envoi sont humains
  }

  private async prepare(
    job: Job | null, ctx: AgentContext, businessId: string, kind: Kind, o: { channels: readonly (typeof CHANNELS)[number][] | undefined; force: string | null; followupId: string | null },
  ): Promise<{ ok: true; created: number } | { ok: false; reason: string }> {
    const base = await this.repo.loadContext(businessId, kind, this.deps.sender);
    if (!base) throw new PermanentError("Prospect introuvable.");
    const { campaignId } = await this.repo.ensureProspect(businessId);
    const gen = generateDrafts(base, kind, { ...(o.channels ? { channels: o.channels } : {}), force: o.force });
    const blocked = gen.skipped.find((s) => s.reason.startsWith("blocked:"));
    if (blocked) {
      const code = blocked.reason.slice("blocked:".length);
      await this.repo.audit({ businessId, actor: "agent", action: "draft_blocked", followupId: o.followupId, detail: { kind, code, jobId: job?.id ?? null } });
      return { ok: false, reason: `Aucun message préparé (${code}) : ${blockedText(code)}` };
    }
    if (gen.drafts.length === 0) {
      await this.repo.audit({ businessId, actor: "agent", action: "no_draft", followupId: o.followupId, detail: { kind, skipped: gen.skipped } });
      return { ok: false, reason: `Aucun brouillon valide : ${gen.skipped.map((s) => `${s.channel}${s.variant ? `/${s.variant}` : ""} ${s.reason}`).join(" ; ") || "rien à proposer"}.` };
    }
    const saved = await this.repo.saveDrafts({ businessId, campaignId, drafts: gen.drafts, jobId: job?.id ?? null, followupId: o.followupId });
    await this.repo.audit({
      businessId, actor: "agent", action: "drafts_prepared", followupId: o.followupId,
      detail: { kind, created: saved.created.length, existing: saved.existing, superseded: saved.superseded, skipped: gen.skipped, generator: gen.drafts[0]!.generatorVersion, jobId: job?.id ?? null },
    });
    ctx.log("outreach.drafts_prepared", { created: saved.created.length, kind });
    return { ok: true, created: saved.created.length };
  }

  /** Relances échues : proposées puis préparées en brouillons à valider. Un refus, une opposition ou une réponse les a déjà annulées (base). */
  private async scan(ctx: AgentContext, limit: number): Promise<AgentOutcome> {
    const due = await this.repo.dueFollowups(ctx.now(), limit);
    let prepared = 0;
    for (const f of due) {
      await this.repo.proposeFollowup(f.id, f.businessId);
      const r = await this.prepare(null, ctx, f.businessId, "follow_up", { channels: undefined, force: null, followupId: f.id });
      if (r.ok) prepared += r.created;
    }
    ctx.log("outreach.scan", { due: due.length, prepared });
    await this.repo.audit({ businessId: null, actor: "system", action: "followup_scan", detail: { due: due.length, drafts: prepared } });
    return { kind: "done", next: [] };
  }
}

const TEXT: Record<string, string> = {
  suppressed: "le prospect figure sur la liste de suppression", excluded: "le prospect est exclu", do_not_contact: "le prospect a demandé à ne plus être contacté", converted: "le prospect est déjà converti",
  refused: "le prospect a refusé", no_refusal_to_answer: "aucun refus à qui répondre", refusal_reply_already_sent: "une réponse au refus a déjà été envoyée", no_prior_contact: "aucun premier message n'a été envoyé",
  max_followups_reached: "le nombre maximal de relances est atteint", already_contacted: "un premier message a déjà été envoyé", no_validated_demo: "aucune démonstration validée par un humain",
  no_reply_to_answer: "aucune réponse du prospect n'est enregistrée", replied: "le prospect a répondu : une réponse humaine est attendue", unknown_prospect: "prospect introuvable",
};
const blockedText = (code: string) => TEXT[code] ?? "préparation interdite";
