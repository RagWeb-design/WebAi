import { z } from "zod";
import type { AgentContext, AgentHandler, AgentOutcome } from "@/core/agent";
import { NeedsHumanError, PermanentError } from "@/core/errors";
import type { Job } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import { buildHandoff, handoffSourceHash, HANDOFF_CONTRACT_VERSION } from "./handoff";
import { assess, confirmedValues, entriesToWrite, inferFromRecord } from "./qualification";
import { composeDraftContent } from "./quotes";
import { planQuote, planSourceHash, type PlanInput } from "./pricing";
import { SalesRepository } from "./repository";
import { opportunityEligibility } from "./rules";
import { isTerminal } from "./rules";
import type { ClientSnapshot, OpportunityRow } from "./types";

export interface SalesAgentDeps {
  db: SqlClient;
  /** Nombre maximal de prospects pris en charge par passage d'accueil. */
  intakeLimit?: number;
}

const id = z.string().uuid();
const payloadSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("intake"), limit: z.number().int().min(1).max(100).optional() }),
  z.object({ action: z.literal("qualify"), opportunityId: id }),
  z.object({ action: z.literal("prepare_proposal"), opportunityId: id, discountCodes: z.array(z.string().max(60)).max(5).optional(), force: z.string().max(64).optional() }),
  z.object({ action: z.literal("prepare_handoff"), opportunityId: id }),
  z.object({ action: z.literal("scan"), withinDays: z.number().int().min(1).max(60).optional() }),
]);
export type SalesPayload = z.infer<typeof payloadSchema>;

/**
 * Agent Sales Manager (tâche `follow_up`). Il PRÉPARE : accueil des prospects intéressés, qualification (« déduit »/« inconnu » uniquement), devis brouillon
 * (prix du catalogue, dans la devise de l'opportunité, jamais d'estimation), dossier de transfert brouillon, suivi des échéances. Il ne peut pas : confirmer un
 * paiement, accepter un devis au nom du client, valider ou envoyer un devis, accorder une remise non autorisée, modifier un paiement confirmé, créer une
 * infrastructure, dépenser. Il n'a ni l'identité d'un humain ni le droit SQL de le faire, et ne met AUCUNE suite en file.
 *
 *  { action: "intake" }                          : ouvre une opportunité par prospect « intéressé » (Outreach) et la qualifie ;
 *  { action: "qualify", opportunityId }          : complète la qualification (déduit / inconnu) et avance les premiers statuts ;
 *  { action: "prepare_proposal", opportunityId } : brouillon de devis à partir des seules informations CONFIRMÉES ;
 *  { action: "prepare_handoff", opportunityId }  : dossier de transfert (brouillon) si acompte confirmé, accord et informations réunis ;
 *  { action: "scan" }                            : échéances des devis (expirent / expirés), prospects à accueillir.
 */
export class SalesManagerAgent implements AgentHandler {
  private readonly repo: SalesRepository;
  constructor(private readonly deps: SalesAgentDeps) {
    this.repo = new SalesRepository(deps.db);
  }

  async run(job: Job, ctx: AgentContext): Promise<AgentOutcome> {
    const parsed = payloadSchema.safeParse(job.payload);
    if (!parsed.success) throw new PermanentError(`Charge utile invalide pour follow_up (Sales Manager) : ${parsed.error.message}`);
    const p = parsed.data;
    switch (p.action) {
      case "intake": return this.intake(ctx, p.limit ?? this.deps.intakeLimit ?? 20);
      case "scan": return this.scan(ctx, p.withinDays ?? 7);
      default: {
        const opp = await this.repo.opportunity(p.opportunityId);
        if (!opp) throw new PermanentError("Opportunité introuvable.");
        if (job.leadId && job.leadId !== opp.businessId) throw new PermanentError("La tâche ne correspond pas au prospect de l'opportunité.");
        if (p.action === "qualify") return this.qualify(ctx, opp);
        if (p.action === "prepare_proposal") return this.prepareProposal(ctx, opp, p.discountCodes ?? [], p.force ?? null);
        return this.prepareHandoff(ctx, opp);
      }
    }
  }

  private async intake(ctx: AgentContext, limit: number): Promise<AgentOutcome> {
    const found = await this.repo.interestedWithoutOpportunity(limit);
    let opened = 0;
    for (const f of found) {
      const elig = opportunityEligibility({ outreachStatus: await this.repo.outreachStatus(f.businessId), suppressed: await this.repo.isSuppressed(f.businessId), hasActiveOpportunity: (await this.repo.activeOpportunity(f.businessId)) !== null });
      if (!elig.ok) { await this.repo.log(null, "intake", f.businessId, "intake_skipped", { reason: elig.reason }); continue; }
      const opp = await this.repo.openOpportunity(f.businessId);
      opened++;
      await this.qualifyOne(opp);
    }
    ctx.log("sales.intake", { found: found.length, opened });
    return { kind: "done", next: [] };
  }

  private async qualify(ctx: AgentContext, opp: OpportunityRow): Promise<AgentOutcome> {
    if (isTerminal(opp.status)) throw new PermanentError(`Opportunité terminée (${opp.status}).`);
    const r = await this.qualifyOne(opp);
    ctx.log("sales.qualified", { written: r.written, status: r.status });
    return { kind: "done", next: [] };
  }

  /** Écrit les déductions et les « inconnu », puis avance les premiers statuts (jamais au-delà de « proposition à préparer »). */
  private async qualifyOne(opp: OpportunityRow): Promise<{ written: number; status: string }> {
    const rec = await this.repo.prospectRecord(opp.businessId);
    if (!rec) throw new PermanentError("Prospect introuvable.");
    const current = await this.repo.requirements(opp.id);
    const written = await this.repo.writeEntries(opp.id, entriesToWrite(current, inferFromRecord(rec)));
    const a = assess(await this.repo.requirements(opp.id));
    let status = opp.status;
    if (status === "interested_new") { await this.repo.setStatus(opp.id, "qualifying"); status = "qualifying"; }
    if (status === "qualifying" && a.readyForProposal) { await this.repo.setStatus(opp.id, "needs_identified"); status = "needs_identified"; }
    if (status === "needs_identified" && a.readyForProposal) { await this.repo.setStatus(opp.id, "proposal_to_prepare"); status = "proposal_to_prepare"; }
    if (written > 0 || status !== opp.status) {
      await this.repo.log(opp.id, "qualification", null, "qualification_assessed", { written, confirmed: a.confirmed, inferred: a.inferred, unknown: a.unknown, missingForProposal: a.missingForProposal });
    }
    return { written, status };
  }

  private async prepareProposal(ctx: AgentContext, opp: OpportunityRow, discountCodes: string[], force: string | null): Promise<AgentOutcome> {
    if (opp.status === "needs_identified") {
      const a0 = assess(await this.repo.requirements(opp.id));
      if (a0.readyForProposal) { await this.repo.setStatus(opp.id, "proposal_to_prepare"); opp = { ...opp, status: "proposal_to_prepare" }; }
    }
    if (opp.status !== "proposal_to_prepare") {
      throw new NeedsHumanError(`Une proposition se prépare quand l'opportunité est « proposition à préparer » (statut actuel : ${opp.status}). Un humain doit confirmer les informations manquantes ou remettre l'opportunité à cet état.`);
    }
    const reqs = await this.repo.requirements(opp.id);
    const a = assess(reqs);
    if (!a.readyForProposal) throw new NeedsHumanError(`Informations à confirmer par un humain avant tout devis : ${a.missingForProposal.join(", ")}.`);
    const confirmed = confirmedValues(reqs);
    const [catalog, discounts, settings, currencies] = await Promise.all([this.repo.catalog(), this.repo.discounts(), this.repo.settings(), this.repo.currencies()]);
    const currency = currencies.find((c) => c.code === opp.currency);
    if (!currency || !currency.active) throw new NeedsHumanError(`Devise « ${opp.currency} » inactive ou inconnue : un administrateur doit la configurer.`);
    const input: PlanInput = { confirmed, catalog, discounts, settings, currency: opp.currency, discountCodes };
    const plan = planQuote(input);
    if (plan.fatal) {
      await this.repo.openBlocker(opp.id, "Tarification impossible", plan.fatal, "plan:fatal");
      await this.repo.log(opp.id, "quote", null, "proposal_blocked", { reason: plan.fatal });
      throw new NeedsHumanError(plan.fatal);
    }
    const quote = await this.repo.ensureQuote(opp.id);
    const sourceHash = planSourceHash(input, { force, dep: opp.depositBps, val: settings.quoteValidityDays, del: settings.defaultDeliveryDays, terms: settings.balanceTerms, cond: settings.particularConditions });
    const existing = await this.repo.versionBySource(quote.id, sourceHash);
    if (existing) { ctx.log("sales.proposal_exists", { versionId: existing }); return { kind: "done", next: [] }; }
    const channels = ((confirmed["contact_channels"] as ClientSnapshot["channels"] | undefined) ?? []).slice(0, 10);
    const sector = (reqs.find((r) => r.field === "sector" && r.value !== null)?.value as string | undefined) ?? null;
    const content = composeDraftContent({ confirmed, settings, currency, now: ctx.now(), lines: plan.lines, depositBps: opp.depositBps, channels, sector });
    const versionId = await this.repo.createDraft({ quoteId: quote.id, sourceHash, content, lines: plan.lines });
    for (const u of plan.unpriced) await this.repo.openBlocker(opp.id, `À chiffrer : ${u.label}`, u.reason, u.key);
    if (plan.rejectedDiscounts.length > 0) {
      await this.repo.addAgentNote(opp.id, `Remises non appliquées : ${plan.rejectedDiscounts.map((d) => `${d.code} (${d.reason})`).join(" ; ")}.`, versionId);
    }
    await this.repo.log(opp.id, "quote_version", versionId, "proposal_prepared", { lines: plan.lines.length, unpriced: plan.unpriced.length, sourceHash });
    ctx.log("sales.proposal_prepared", { versionId, unpriced: plan.unpriced.length });
    if (plan.unpriced.length > 0) throw new NeedsHumanError(`Brouillon préparé, mais ${plan.unpriced.length} prestation(s) demandée(s) restent à chiffrer par un humain : ${plan.unpriced.map((u) => u.label).join(", ")}.`);
    return { kind: "done", next: [] };
  }

  private async prepareHandoff(ctx: AgentContext, opp: OpportunityRow): Promise<AgentOutcome> {
    const version = opp.acceptedQuoteVersionId ? await this.repo.version(opp.acceptedQuoteVersionId) : null;
    const decisions = await this.repo.decisions(opp.id);
    const r = buildHandoff({
      opportunity: { id: opp.id, businessId: opp.businessId, status: opp.status, currency: opp.currency, depositBps: opp.depositBps, acceptedQuoteVersionId: opp.acceptedQuoteVersionId },
      requirements: await this.repo.requirements(opp.id), version, decision: decisions.find((d) => d.versionId === opp.acceptedQuoteVersionId && d.decision === "accepted") ?? null,
      payments: await this.repo.payments(opp.id), blockers: await this.repo.blockers(opp.id),
    });
    if (!r.ready || !r.dossier || !r.hash) {
      await this.repo.log(opp.id, "handoff", null, "handoff_blocked", { reasons: r.reasons });
      throw new NeedsHumanError(`Transfert impossible : ${r.reasons.join(" ")}`);
    }
    const sourceHash = handoffSourceHash(r.dossier);
    if (await this.repo.handoffBySource(opp.id, sourceHash)) { ctx.log("sales.handoff_exists", {}); return { kind: "done", next: [] }; }
    const hid = await this.repo.saveHandoff({ opportunityId: opp.id, versionId: version!.id, contract: HANDOFF_CONTRACT_VERSION, dossier: r.dossier, hash: r.hash, sourceHash });
    ctx.log("sales.handoff_prepared", { handoffId: hid });
    return { kind: "done", next: [] };
  }

  /** Suivi des échéances : une seule alerte par devis et par nature (idempotent). */
  private async scan(ctx: AgentContext, withinDays: number): Promise<AgentOutcome> {
    const due = await this.repo.quoteDeadlines(withinDays);
    let alerts = 0;
    for (const d of due) {
      const action = d.expired ? "quote_expired" : "quote_expiring";
      if (await this.repo.eventExists("quote_version", d.versionId, action)) continue;
      await this.repo.log(d.opportunityId, "quote_version", d.versionId, action, { number: d.number, validUntil: d.validUntil });
      alerts++;
    }
    ctx.log("sales.scan", { due: due.length, alerts });
    return { kind: "done", next: [] };
  }
}
