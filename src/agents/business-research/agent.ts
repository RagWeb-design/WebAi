import { z } from "zod";
import type { AgentContext, AgentHandler, AgentOutcome } from "@/core/agent";
import { PermanentError, TransientError } from "@/core/errors";
import type { Job, NewJob } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import { researchBusiness, type ResearchOptions } from "./engine";
import type { FetcherLike } from "./providers/types";
import { ResearchRepository, type StoredDossier } from "./repository";

export interface BusinessResearchDeps {
  db: SqlClient;
  /** Un client réseau NEUF par recherche (compteur de requêtes et cadence propres à chaque site). */
  createFetcher: () => FetcherLike;
  options?: Partial<ResearchOptions>;
  /** Un dossier identique plus récent que ce délai (heures) est réutilisé. 0 : toujours refaire. */
  freshnessHours?: number;
}

const payloadSchema = z.object({ businessId: z.string().uuid(), force: z.boolean().optional() });

/** Prospects arrêtés : opposition, refus. La recherche ne contacte plus leur site. */
const STOPPED = new Set(["excluded", "refused", "demo_expired"]);

/**
 * Suite d'un dossier : UNIQUEMENT un dossier complet part vers la démonstration. Un dossier incomplet s'arrête ici, visible dans
 * le tableau de bord (aucune démonstration n'est construite sur des informations manquantes). Jamais de tâche `research` ou `audit`
 * en retour : aucune boucle possible entre agents. La clé d'idempotence est liée au dossier : une reprise ne duplique rien.
 */
export function nextJobsFor(dossier: Pick<StoredDossier, "id" | "businessId" | "status">): NewJob[] {
  if (dossier.status !== "complete") return [];
  return [{ step: "build_demo", leadId: dossier.businessId, payload: { businessId: dossier.businessId, dossierId: dossier.id }, idempotencyInput: { businessId: dossier.businessId, dossierId: dossier.id } }];
}

/**
 * Agent 3, Business Research. Traite l'étape `research` : constitue le dossier de faits vérifiés d'un prospect, l'enregistre,
 * puis transmet les dossiers complets à l'agent suivant. Il ne crée AUCUNE infrastructure : il n'en a ni la clé ni le droit.
 */
export class BusinessResearchAgent implements AgentHandler {
  private readonly repo: ResearchRepository;
  constructor(private readonly deps: BusinessResearchDeps) {
    this.repo = new ResearchRepository(deps.db);
  }

  async run(job: Job, ctx: AgentContext): Promise<AgentOutcome> {
    const parsed = payloadSchema.safeParse({ ...job.payload, businessId: job.leadId ?? job.payload["businessId"] });
    if (!parsed.success) throw new PermanentError(`Charge utile invalide pour research : ${parsed.error.message}`);
    const { businessId, force } = parsed.data;

    // Reprise après panne : si cette tâche a déjà produit son dossier, on ne refait rien.
    const done = await this.repo.findDossierByJob(job.id);
    if (done) {
      ctx.log("research.resumed", { dossierId: done.id });
      return { kind: "done", next: nextJobsFor(done) };
    }

    const business = await this.repo.loadBusiness(businessId);
    if (!business) throw new PermanentError("Prospect introuvable (supprimé ?).");
    if (STOPPED.has(business.status)) {
      await this.repo.logEvent("research.skipped", businessId, { reason: "prospect_stopped", status: business.status });
      return { kind: "done", next: [] };
    }

    const providers = this.deps.options?.providers ?? ["internal", "website"];
    const inputHash = ResearchRepository.inputHash(business.subject, providers);

    // Aucun doublon : un dossier récent de la même entrée est réutilisé (sauf demande explicite d'actualisation).
    if (!force) {
      const fresh = await this.repo.findFreshDossier(businessId, inputHash, this.deps.freshnessHours ?? 24);
      if (fresh) {
        await this.repo.logEvent("research.skipped", businessId, { reason: "fresh_dossier_exists", dossierId: fresh.id });
        return { kind: "done", next: nextJobsFor(fresh) }; // mise en file idempotente : aucun doublon possible
      }
    }

    const previous = await this.repo.latestDossierId(businessId);
    const result = await researchBusiness(business.subject, {
      fetcher: this.deps.createFetcher(), ...(this.deps.options ? { options: this.deps.options } : {}), jobId: job.id, previousDossierId: previous,
    });

    // Erreur passagère (délai, DNS temporaire, coupure, 5xx) : on réessaie plus tard avant de conclure.
    // À la dernière tentative, le dossier est enregistré avec ses limites (jamais présenté comme complet).
    if (result.transientFailure && job.attempts < job.maxAttempts) {
      throw new TransientError("Site momentanément injoignable : nouvelle tentative plus tard.", 10 * 60_000);
    }

    const saved = await this.repo.saveDossier(result.dossier, businessId, job.id, inputHash);
    ctx.log("research.done", {
      dossierId: saved.id, status: result.dossier.completeness.status, completeness: result.dossier.completeness.score, created: saved.created,
      conflicts: result.dossier.conflicts.length, restrictedExcluded: result.restrictedExcluded,
    });
    return { kind: "done", next: nextJobsFor({ id: saved.id, businessId, status: result.dossier.completeness.status }) };
  }
}
