import { z } from "zod";
import type { AgentContext, AgentHandler, AgentOutcome } from "@/core/agent";
import { NeedsHumanError, PermanentError, TransientError } from "@/core/errors";
import type { Job } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import { InvalidDossierError, type Dossier } from "@/agents/business-research/dossier";
import type { SiteBrowser } from "./browser";
import { InvalidSiteConfigError } from "./config";
import { buildSite, contentHashOf, type BuildDeps } from "./engine";
import { UngroundedContentError } from "./grounding";
import { BuilderRepository } from "./repository";
import type { DemoStore } from "./store";

export interface WebsiteBuilderDeps {
  db: SqlClient;
  /** Navigateur de validation, partagé entre les tâches (Chromium est coûteux à lancer). */
  browser: SiteBrowser;
  store: DemoStore;
  /** Durée de vie d'une démonstration (jours) : toute démonstration expire (règle de la base). */
  ttlDays?: number;
  browserTimeoutMs?: number;
  /** Remplaçable dans les tests. */
  render?: BuildDeps["render"];
}

const payloadSchema = z.object({ businessId: z.string().uuid(), dossierId: z.string().uuid().optional(), force: z.boolean().optional() });

/** Prospects arrêtés : opposition, refus. Aucune démonstration n'est préparée pour eux. */
const STOPPED = new Set(["excluded", "refused", "demo_expired"]);

/** Un dossier est exploitable s'il confirme au moins une offre OU un moyen de contact (sinon : rien de réel à montrer). */
export function viability(d: Dossier): { ok: boolean; reason: string | null } {
  const has = (keys: string[]) => d.facts.some((f) => keys.includes(f.key) && f.status === "CONFIRMED" && !f.conflict);
  if (has(["offer.service", "offer.product"]) || has(["contact.phone", "contact.email", "contact.whatsapp"])) return { ok: true, reason: null };
  return { ok: false, reason: "Dossier trop pauvre : aucune offre ni aucun moyen de contact confirmé. Une démonstration ne montrerait rien de réel." };
}

/**
 * Agent Website Builder (`build_demo`). Transforme un dossier de recherche (et le rapport de l'Auditor) en un vrai site statique,
 * le vérifie, et enregistre la version. Il ne publie RIEN : la démonstration reste locale, la validation est humaine, et aucune
 * tâche `publish_demo` n'est créée ici (l'autorisation de partage externe appartient à un humain). Il ne possède aucune clé
 * d'infrastructure et ne touche ni aux domaines, ni à Vercel, ni à Supabase, ni aux paiements.
 */
export class WebsiteBuilderAgent implements AgentHandler {
  private readonly repo: BuilderRepository;
  constructor(private readonly deps: WebsiteBuilderDeps) {
    this.repo = new BuilderRepository(deps.db);
  }

  async run(job: Job, ctx: AgentContext): Promise<AgentOutcome> {
    const parsed = payloadSchema.safeParse({ ...job.payload, businessId: job.leadId ?? job.payload["businessId"] });
    if (!parsed.success) throw new PermanentError(`Charge utile invalide pour build_demo : ${parsed.error.message}`);
    const { businessId, dossierId, force } = parsed.data;

    // Reprise après panne : si cette tâche a déjà produit sa version, on ne refait rien.
    const done = await this.repo.findBuildByJob(job.id);
    if (done) {
      ctx.log("builder.resumed", { buildId: done.id, version: done.version });
      return { kind: "done", next: [] };
    }

    const business = await this.repo.loadBusiness(businessId);
    if (!business) throw new PermanentError("Prospect introuvable (supprimé ?).");
    if (STOPPED.has(business.status)) {
      await this.repo.logEvent("builder.skipped", businessId, { reason: "prospect_stopped", status: business.status });
      return { kind: "done", next: [] };
    }

    let loaded;
    try {
      loaded = await this.repo.loadDossier(businessId, dossierId ?? null);
    } catch (e) {
      if (e instanceof InvalidDossierError) throw new PermanentError(`Dossier de recherche inutilisable : ${e.message}`);
      throw e;
    }
    if (!loaded) throw new PermanentError("Aucun dossier de recherche pour ce prospect : la recherche doit passer d'abord.");

    const v = viability(loaded.dossier);
    if (!v.ok && !force) throw new NeedsHumanError(v.reason!);

    const audit = await this.repo.latestAudit(businessId);
    let result;
    try {
      result = await buildSite(
        { dossier: loaded.dossier, dossierId: loaded.id, businessName: business.name, audit },
        { browser: this.deps.browser, store: this.deps.store, ...(this.deps.render ? { render: this.deps.render } : {}), ...(this.deps.browserTimeoutMs ? { browserTimeoutMs: this.deps.browserTimeoutMs } : {}) },
      );
    } catch (e) {
      // un contenu non ancré ou une configuration invalide sont des défauts déterministes : inutile de réessayer
      if (e instanceof UngroundedContentError || e instanceof InvalidSiteConfigError) throw new PermanentError(`Génération refusée : ${e.message}`, { cause: e });
      throw e;
    }

    // Même dossier, même configuration : la version existe déjà (aucun site en double), sauf demande explicite de nouvelle version.
    if (!force) {
      const same = await this.repo.findBuildByContent(businessId, loaded.id, contentHashOf(result.config));
      if (same) {
        await this.repo.logEvent("builder.skipped", businessId, { reason: "same_content_exists", buildId: same.id, version: same.version });
        return { kind: "done", next: [] };
      }
    }

    // Navigateur indisponible ou en panne : on réessaie avant de conclure ; à la dernière tentative la version est enregistrée
    // « partielle » (jamais présentée comme entièrement vérifiée).
    if (result.browserFailed && job.attempts < job.maxAttempts) {
      throw new TransientError(`Validation dans le navigateur impossible : ${result.validation.browser.reason ?? "erreur inconnue"}`, 5 * 60_000);
    }

    const saved = await this.repo.saveBuild(result, { businessId, dossierId: loaded.id, jobId: job.id, ttlDays: this.deps.ttlDays ?? 30 });
    ctx.log("builder.done", { buildId: saved.id, version: saved.version, verdict: result.verdict, template: result.config.meta.template.slug, created: saved.created, partial: result.partial });
    // aucune suite : la validation et le partage externe sont des actes humains
    return { kind: "done", next: [] };
  }
}
