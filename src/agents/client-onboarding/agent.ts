import { z } from "zod";
import type { AgentContext, AgentHandler, AgentOutcome } from "@/core/agent";
import { NeedsHumanError, PermanentError } from "@/core/errors";
import type { Job, NewJob } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import { checkEligibility } from "./eligibility";
import { DELIVERY_CATALOG } from "./delivery";
import { completeness, plannedContacts, planInfoItems } from "./intake";
import { domainPlan, supabasePlan, vercelPlan } from "./infrastructure";
import { buildPlan, milestonesFor } from "./project-plan";
import { OnboardingRepository } from "./repository";
import { buildSpecification, classifyRequest, salesNoteBody, SPEC_GENERATOR_VERSION } from "./specification";
import { checklistFor, summarize } from "./testing";
import { parseHandoff } from "./handoff";
import type { ProjectRow, SpecContent } from "./types";
import { isTerminal } from "./rules";

export interface OnboardingAgentDeps { db: SqlClient; intakeLimit?: number }

const id = z.string().uuid();
const payloadSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("intake"), limit: z.number().int().min(1).max(50).optional(), handoffId: id.optional() }),
  z.object({ action: z.literal("prepare"), projectId: id }),
  z.object({ action: z.literal("classify"), projectId: id }),
  z.object({ action: z.literal("scan") }),
]);
export type OnboardingPayload = z.infer<typeof payloadSchema>;

/**
 * Agent Client Onboarding & Deployment (tâche `prepare_package`, zone préparation : AUCUN identifiant d'infrastructure). Il PRÉPARE :
 *   { action: "intake" }                 : ouvre un projet par dossier commercial validé, SI les conditions d'entrée sont remplies (sinon : refus consigné) ;
 *   { action: "prepare", projectId }     : collecte (informations « reçu, à vérifier » ou « manquant »), contacts, brouillon de cahier des charges, plan de réalisation,
 *                                          contrats d'infrastructure (brouillons), liste de contrôles, dossier de livraison — selon l'avancement ; revérifie le contrat commercial ;
 *   { action: "classify", projectId }    : demandes hors périmètre → transmises au Sales Manager (jamais de prix) ;
 *   { action: "scan" }                   : maintenance de tous les projets actifs.
 * Il ne peut pas : confirmer un paiement, valider un cahier des charges, approuver au nom du client, vérifier une information, signer une livraison, créer un compte, acheter un
 * domaine, déployer. Il n'a ni l'identité d'un humain ni le droit SQL de le faire. Tout est idempotent : rejouer une tâche ne crée aucun doublon.
 */
export class ClientOnboardingAgent implements AgentHandler {
  private readonly repo: OnboardingRepository;
  constructor(private readonly deps: OnboardingAgentDeps) {
    this.repo = new OnboardingRepository(deps.db);
  }

  async run(job: Job, ctx: AgentContext): Promise<AgentOutcome> {
    const parsed = payloadSchema.safeParse(job.payload);
    if (!parsed.success) throw new PermanentError(`Charge utile invalide pour prepare_package (Client Onboarding) : ${parsed.error.message}`);
    const p = parsed.data;
    switch (p.action) {
      case "intake": return this.intake(ctx, p.limit ?? this.deps.intakeLimit ?? 10, p.handoffId ?? null);
      case "scan": return this.scan(ctx);
      default: {
        const project = await this.repo.project(p.projectId);
        if (!project) throw new PermanentError("Projet introuvable.");
        if (job.leadId && job.leadId !== project.businessId) throw new PermanentError("La tâche ne correspond pas au client du projet.");
        if (p.action === "prepare") return this.prepare(ctx, project);
        await this.classify(project);
        return { kind: "done", next: [] };
      }
    }
  }

  // ------------------------------------------------------------ accueil

  private async intake(ctx: AgentContext, limit: number, only: string | null): Promise<AgentOutcome> {
    const ids = only ? [only] : await this.repo.validatedHandoffsWithoutProject(limit);
    const next: NewJob[] = [];
    let opened = 0, refused = 0;
    for (const handoffId of ids) {
      const existing = await this.repo.projectByHandoff(handoffId);
      if (existing) { next.push(this.prepareJob(existing)); continue; }   // rejeu : le projet existe déjà
      const h = await this.repo.handoff(handoffId);
      const verdict = checkEligibility(await this.repo.eligibilityInput(handoffId));
      if (!verdict.ok) { await this.repo.logRefusal(handoffId, h?.businessId ?? null, verdict.reasons); refused++; continue; }
      try {
        const project = await this.repo.createProject(handoffId);
        await this.repo.log(project.id, "project", project.id, "project_opened", { reference: project.reference, handoffId, quote: verdict.dossier?.quote.number });
        next.push(this.prepareJob(project));
        opened++;
      } catch (e) {
        // La base a le dernier mot : si elle refuse, le refus est consigné avec SES motifs.
        const message = (e as Error).message;
        if (!/Accueil refusé|Dossier commercial introuvable|déjà|duplicate|unique/i.test(message)) throw e;
        await this.repo.logRefusal(handoffId, h?.businessId ?? null, [message.replace(/^.*Accueil refusé : ?/, "")]);
        refused++;
      }
    }
    ctx.log("onboarding.intake", { candidates: ids.length, opened, refused });
    return { kind: "done", next };
  }
  private prepareJob(p: ProjectRow): NewJob {
    return { step: "prepare_package", leadId: p.businessId, payload: { action: "prepare", projectId: p.id }, idempotencyInput: { prepare: p.id, first: true } };
  }

  // ------------------------------------------------------------ préparation d'un projet

  private async prepare(ctx: AgentContext, project: ProjectRow): Promise<AgentOutcome> {
    if (isTerminal(project.status)) { ctx.log("onboarding.skipped", { status: project.status }); return { kind: "done", next: [] }; }
    // Le contrat commercial est revérifié par la BASE à chaque passage : s'il a changé, le projet est bloqué (jamais corrigé en silence).
    const problems = await this.repo.entryProblems(project.handoffId);
    if (problems.length > 0) {
      const reason = `Contrat commercial invalide : ${problems.join(" ; ")}`.slice(0, 900);
      await this.repo.setBlocked(project.id, reason);
      await this.repo.log(project.id, "project", project.id, "blocked_by_agent", { reasons: problems }, `blocked:${project.id}:${problems.join("|").length}`);
      throw new NeedsHumanError(reason);
    }
    const h = await this.repo.handoff(project.handoffId);
    const parsed = parseHandoff(h?.dossier);
    if (!h || !parsed.ok) throw new NeedsHumanError("Le dossier commercial est illisible.");
    const dossier = parsed.dossier;
    const counters = { info: 0, contacts: 0, spec: false, tasks: 0, tech: 0, report: false, delivery: false };

    // 1. collecte : seules les clés absentes sont créées ; rien de ce qu'un humain a saisi n'est réécrit
    const existingInfo = await this.repo.info(project.id);
    const have = new Set(existingInfo.map((i) => i.key));
    for (const planned of planInfoItems(dossier, project.handoffId)) {
      if (have.has(planned.key)) continue;
      await this.repo.insertInfo(project.id, planned);
      counters.info++;
    }
    for (const c of plannedContacts(dossier)) { await this.repo.insertContact(project.id, c); }
    let status = project.status;
    if (status === "intake") { await this.repo.setStatus(project.id, "collecting"); status = "collecting"; }
    const info = await this.repo.info(project.id);
    if (status === "collecting" && completeness(info).ready) { await this.repo.setStatus(project.id, "specification"); status = "specification"; }

    // 2. cahier des charges (brouillon) — jamais validé par l'agent
    if (status === "specification") {
      const inScope = (await this.repo.changeRequests(project.id)).filter((r) => r.status === "in_scope").map((r) => ({ id: r.id, description: r.description, matchedRef: r.matchedRef ?? "" }));
      const { content, sourceHash } = buildSpecification({ dossier, info, inScopeRequests: inScope });
      const spec = await this.repo.createSpecDraft(project.id, content, sourceHash, SPEC_GENERATOR_VERSION);
      counters.spec = spec.created;
      if (spec.created) await this.repo.log(project.id, "spec", spec.id, "spec_drafted", { outOfScope: content.scope.outOfScope.length });
    }

    // 3. plan de réalisation, contrats d'infrastructure
    const latest = (await this.repo.specs(project.id)).find((s) => s.status === "validated" || s.status === "draft");
    if (latest && (await this.repo.tasks(project.id)).length === 0) counters.tasks = await this.createPlan(project, latest.content);
    if (latest) counters.tech = await this.createTechDrafts(project, dossier.client.companyName);

    // 4. étapes tardives
    const reports = await this.repo.reports(project.id);
    const latestFinal = reports.find((r) => r.status === "final");
    const needsRetest = status === "testing" && !reports.some((r) => r.status === "draft") && (!latestFinal || !summarize(latestFinal.results).clean);   // après corrections : nouveau rapport
    if (needsRetest || (["client_validation", "launch_ready", "launched"].includes(status) && reports.length === 0)) {
      const checks = checklistFor({ needsDatabase: project.needsDatabase, hasIntegrations: (latest?.content.integrations.length ?? 0) > 0 });
      await this.repo.createReport(project.id, checks);
      counters.report = true;
    }
    if (["client_validation", "launch_ready", "launched"].includes(status) && !(await this.repo.delivery(project.id))) {
      await this.repo.createDelivery(project.id, DELIVERY_CATALOG);
      counters.delivery = true;
    }
    await this.classify(project);
    ctx.log("onboarding.prepared", { project: project.reference, status, ...counters });
    return { kind: "done", next: [] };
  }

  private async createPlan(project: ProjectRow, spec: SpecContent): Promise<number> {
    const plan = buildPlan(spec, project.needsDatabase);
    const phases = [...new Set(plan.map((t) => t.phase))];
    for (const m of milestonesFor(phases)) await this.repo.insertMilestone(project.id, m);
    const milestones = new Map((await this.repo.milestones(project.id)).map((m) => [m.code, m.id]));
    const ids = new Map<string, string>();
    let position = 0;
    for (const t of plan) {
      ids.set(t.key, await this.repo.insertTask(project.id, { title: t.title, description: t.description, phase: t.phase, priority: t.priority, acceptance: t.acceptance, specRef: t.specRef, milestoneId: milestones.get(t.phase) ?? null, position: position++ }));
    }
    for (const t of plan) for (const d of t.dependsOn) await this.repo.addDependency(project.id, ids.get(t.key)!, ids.get(d)!);
    await this.repo.log(project.id, "plan", null, "plan_drafted", { tasks: plan.length });
    return plan.length;
  }

  private async createTechDrafts(project: ProjectRow, _company: string): Promise<number> {
    let n = 0;
    if (await this.repo.insertTechDraft(project.id, "vercel", vercelPlan({ reference: project.reference, needsDatabase: project.needsDatabase }))) n++;
    if (await this.repo.insertTechDraft(project.id, "domain", domainPlan(null))) n++;
    if (project.needsDatabase && (await this.repo.insertTechDraft(project.id, "supabase", supabasePlan({ reference: project.reference })))) n++;
    return n;
  }

  // ------------------------------------------------------------ périmètre

  /** Les demandes hors périmètre vont au Sales Manager pour devis. L'agent ne conclut JAMAIS « inclus » : un doute reste « à qualifier » pour un humain. */
  private async classify(project: ProjectRow): Promise<void> {
    const open = (await this.repo.changeRequests(project.id)).filter((r) => r.status === "open");
    if (open.length === 0) return;
    const h = await this.repo.handoff(project.handoffId);
    const parsed = parseHandoff(h?.dossier);
    const sold = parsed.ok ? parsed.dossier.services.map((s) => ({ code: s.code, label: s.label })) : [];
    for (const r of open) {
      const v = classifyRequest(r.description, sold);
      if (v.verdict === "out_of_scope") {
        await this.repo.forwardToSales(project, r.id, v.reason, salesNoteBody(project, r.description, v.reason));
        await this.repo.log(project.id, "change_request", r.id, "forwarded_to_sales", { extra: v.extra });
      } else {
        await this.repo.log(project.id, "change_request", r.id, "needs_human_scope_decision", { reason: v.reason }, `scope:${r.id}`);
      }
    }
  }

  // ------------------------------------------------------------ maintenance

  private async scan(ctx: AgentContext): Promise<AgentOutcome> {
    const intake = await this.intake(ctx, this.deps.intakeLimit ?? 10, null);
    const next = intake.kind === "done" ? [...intake.next] : [];
    const active = await this.repo.projects({ activeOnly: true });
    const today = new Date(ctx.now()).toISOString().slice(0, 10);
    let blocked = 0;
    for (const p of active) {
      try { await this.prepare(ctx, p); }
      catch (e) { if (e instanceof NeedsHumanError) blocked++; else throw e; }
      for (const t of (await this.repo.tasks(p.id)).filter((x) => x.dueOn && x.dueOn < today && !["done", "cancelled"].includes(x.status))) {
        await this.repo.log(p.id, "task", t.id, "task_overdue", { code: t.code, dueOn: t.dueOn }, `overdue:${t.id}:${today}`);
      }
    }
    ctx.log("onboarding.scan", { projects: active.length, blocked });
    return { kind: "done", next };
  }
}
