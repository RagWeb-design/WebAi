import { z } from "zod";
import type { AgentContext, AgentHandler, AgentOutcome } from "@/core/agent";
import { PermanentError, TransientError } from "@/core/errors";
import type { Job, NewJob } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import { auditSubject, type EngineOptions, type FetcherLike } from "./audit-engine";
import type { BrowserAnalyzer } from "./browser";
import type { PsiProvider } from "./psi";
import { AuditorRepository, type StoredAudit } from "./repository";
import { RUBRIC_VERSION } from "./scoring";

export interface AuditorDeps {
  db: SqlClient;
  /** Un client réseau NEUF par audit (compteur de requêtes et cadence propres à chaque site). */
  createFetcher: () => FetcherLike;
  browser: BrowserAnalyzer;
  psi?: PsiProvider | null;
  options?: Partial<EngineOptions>;
  /** Un audit plus récent que ce délai (heures) est réutilisé au lieu d'être refait. 0 : toujours refaire. */
  freshnessHours?: number;
}

const payloadSchema = z.object({ businessId: z.string().uuid(), force: z.boolean().optional() });

/** Prospects arrêtés : opposition, refus. L'auditeur ne contacte plus leur site. */
const STOPPED = new Set(["excluded", "refused", "demo_expired"]);

/** Une opportunité (priorité au moins moyenne) part vers la recherche d'informations ; le reste s'arrête là. */
export function nextJobsFor(audit: Pick<StoredAudit, "businessId" | "id" | "commercialPriority">): NewJob[] {
  if (audit.commercialPriority === "low") return [];
  return [{ step: "research", leadId: audit.businessId, idempotencyInput: { businessId: audit.businessId, afterAudit: audit.id } }];
}

/**
 * Agent 2, Website Auditor. Traite l'étape `audit` : analyse la présence en ligne d'un prospect, enregistre le résultat,
 * puis transmet les opportunités à l'agent suivant. Il ne crée AUCUNE infrastructure : il n'en a ni la clé ni le droit.
 */
export class WebsiteAuditorAgent implements AgentHandler {
  private readonly repo: AuditorRepository;
  constructor(private readonly deps: AuditorDeps) {
    this.repo = new AuditorRepository(deps.db);
  }

  async run(job: Job, ctx: AgentContext): Promise<AgentOutcome> {
    const parsed = payloadSchema.safeParse({ ...job.payload, businessId: job.leadId ?? job.payload["businessId"] });
    if (!parsed.success) throw new PermanentError(`Charge utile invalide pour audit : ${parsed.error.message}`);
    const { businessId, force } = parsed.data;

    // Reprise après panne : si cette tâche a déjà produit son audit, on ne refait rien.
    const done = await this.repo.findAuditByJob(job.id);
    if (done) {
      ctx.log("auditor.resumed", { auditId: done.id });
      return { kind: "done", next: nextJobsFor(done) };
    }

    const business = await this.repo.loadBusiness(businessId);
    if (!business) throw new PermanentError("Prospect introuvable (supprimé ?).");
    if (STOPPED.has(business.status)) {
      await this.repo.logEvent("auditor.skipped", businessId, { reason: "prospect_stopped", status: business.status });
      return { kind: "done", next: [] };
    }

    // Aucun doublon : un audit récent du même site est réutilisé (sauf demande explicite).
    if (!force) {
      const fresh = await this.repo.findFreshAudit(businessId, business.subject.websiteUrl, RUBRIC_VERSION, this.deps.freshnessHours ?? 24);
      if (fresh) {
        await this.repo.logEvent("auditor.skipped", businessId, { reason: "fresh_audit_exists", auditId: fresh.id });
        return { kind: "done", next: [] }; // la suite a déjà été mise en file par l'audit précédent
      }
    }

    const report = await auditSubject(business.subject, {
      fetcher: this.deps.createFetcher(), browser: this.deps.browser, psi: this.deps.psi ?? null,
      ...(this.deps.options ? { options: this.deps.options } : {}), screenshotKey: job.id,
    });

    // Erreur passagère (délai, DNS temporaire, coupure) : on réessaie plus tard avant de conclure.
    // À la dernière tentative, le résultat « inaccessible » est enregistré tel quel, jamais comme une mauvaise note.
    if (report.detection.transient && job.attempts < job.maxAttempts) {
      throw new TransientError(`Site momentanément injoignable (${report.detection.errorKind}).`, 10 * 60_000);
    }

    const saved = await this.repo.saveAudit(report, businessId, job.id);
    ctx.log("auditor.done", { auditId: saved.id, classification: report.classification, priority: report.priority.level, created: saved.created });
    return { kind: "done", next: nextJobsFor({ id: saved.id, businessId, commercialPriority: report.priority.level }) };
  }
}
