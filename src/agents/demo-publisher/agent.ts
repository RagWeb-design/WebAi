import { z } from "zod";
import type { AgentContext, AgentHandler, AgentOutcome } from "@/core/agent";
import { NeedsHumanError, PermanentError } from "@/core/errors";
import type { Job } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import type { DemoStore } from "../website-builder/store";
import { assertHostedUrl, resolveHosting, HOSTING_PROVIDERS, type HostingProvider, type HostingSettings } from "./hosting";
import { buildPackage, PackageError, type BuiltPackage } from "./package";
import { PublisherRepository, SCOPE_OF, type LoadedBuild, type ShareRow } from "./repository";
import { evaluateGates, publicationExpiry, type Channel, type Refusal } from "./rules";

export interface DemoPublisherDeps {
  db: SqlClient;
  store: DemoStore;
  /** Durée maximale d'un export (jours) ; plafonnée par l'autorisation de partage et l'expiration de la démonstration. */
  exportTtlDays?: number;
  /** Hébergement distant : DÉSACTIVÉ par défaut ; aucun fournisseur n'existe dans le registre. */
  hosting?: { settings: HostingSettings; registry?: Readonly<Record<string, HostingProvider>> };
}

const publishSchema = z.object({ businessId: z.string().uuid(), buildId: z.string().uuid(), channel: z.enum(["zip", "hosted"]).default("zip") });

/** Résumé d'un refus pour le journal et l'interface. */
const summarize = (refusals: Refusal[]) => refusals.map((r) => r.message).join(" ");

/**
 * Agent Demo Publisher.
 *  `publish_demo` : prépare l'EXPORT d'une démonstration, uniquement si TOUTES les conditions sont réunies (Builder terminé, validation humaine,
 *  autorisation de partage explicite et distincte, aucune erreur bloquante, version partageable disponible). Tout refus est consigné dans
 *  l'historique et demande un humain ; rien n'est publié « à moitié ».
 *  `purge_demo` : fait expirer les publications arrivées à échéance.
 * L'agent ne possède aucune clé, n'accorde jamais une autorisation de partage, ne désactive rien, n'achète rien, ne crée aucun projet d'hébergement
 * ni aucun domaine, et ne met AUCUNE suite en file (pas de message au prospect : décision humaine, étape ultérieure).
 */
export class DemoPublisherAgent implements AgentHandler {
  private readonly repo: PublisherRepository;
  constructor(private readonly deps: DemoPublisherDeps) {
    this.repo = new PublisherRepository(deps.db);
  }

  async run(job: Job, ctx: AgentContext): Promise<AgentOutcome> {
    if (job.step === "purge_demo") {
      const n = await this.repo.expireDue();
      ctx.log("publisher.expired", { count: n });
      return { kind: "done", next: [] };
    }
    const parsed = publishSchema.safeParse({ ...job.payload, businessId: job.leadId ?? job.payload["businessId"] });
    if (!parsed.success) throw new PermanentError(`Charge utile invalide pour publish_demo : ${parsed.error.message}`);
    const { businessId, buildId, channel } = parsed.data;
    const loaded = await this.repo.loadBuild(buildId);
    if (!loaded || loaded.business.id !== businessId) throw new PermanentError("Version introuvable pour ce prospect.");

    const now = ctx.now();
    const scope = SCOPE_OF[channel];
    const share = await this.repo.activeShare(buildId, scope);
    const hosting = resolveHosting(this.deps.hosting?.settings ?? { enabled: false, providerId: null }, this.deps.hosting?.registry ?? HOSTING_PROVIDERS);
    const gates = evaluateGates({
      channel, now, prospectStatus: loaded.business.status,
      build: {
        verdict: loaded.build.verdict, reviewStatus: loaded.build.reviewStatus, reviewedBy: loaded.build.reviewedBy, isLatest: loaded.isLatest,
        validationErrors: loaded.build.validationErrors, shareVerdict: loaded.build.shareVerdict, hasShareFiles: loaded.build.files.some((f) => f.mode === "share" && f.path === "index.html"),
      },
      builderRunning: loaded.builderRunning, config: loaded.config,
      share: share ? { id: share.id, status: share.status, expiresAt: share.expiresAt } : null, hosting: { enabled: hosting.enabled, providerConfigured: hosting.provider !== null },
    });
    if (!gates.ok) return this.refuse(loaded, share, channel, gates.refusals);

    const expiresAt = publicationExpiry(now, share!.expiresAt, loaded.config.expiresAt, this.deps.exportTtlDays ?? 14);
    let pkg: BuiltPackage;
    try {
      pkg = await buildPackage(loaded.build, expiresAt, this.deps.store);
    } catch (e) {
      if (e instanceof PackageError) {
        await this.repo.logEvent({ kind: "publication_refused", businessId, buildId, shareId: share!.id, actor: "agent", detail: { channel, code: e.code, message: e.message } });
        // un paquet altéré, contenant un secret ou incomplet ne se corrige pas par une nouvelle tentative
        throw new PermanentError(`Export refusé (${e.code}) : ${e.message}`);
      }
      throw e;
    }

    let url: string | null = null;
    if (channel === "hosted") {
      const site = await hosting.provider!.publish({ zip: pkg.zip, sha256: pkg.sha256, expiresAt });
      url = assertHostedUrl(site.url);
    }
    const saved = await this.repo.createPublication({
      businessId, buildId, shareId: share!.id, channel, sha256: pkg.sha256, bytes: pkg.zip.length, fileCount: pkg.entries.length, url, jobId: job.id, expiresAt,
    });
    ctx.log("publisher.publication_ready", { publicationId: saved.id, created: saved.created, channel });
    return { kind: "done", next: [] }; // aucune suite automatique : la présentation au prospect est une décision humaine
  }

  private async refuse(loaded: LoadedBuild, share: ShareRow | null, channel: Channel, refusals: Refusal[]): Promise<AgentOutcome> {
    await this.repo.logEvent({
      kind: "publication_refused", businessId: loaded.business.id, buildId: loaded.build.id, shareId: share?.id ?? null, actor: "agent",
      detail: { channel, codes: refusals.map((r) => r.code), reasons: refusals.map((r) => r.message) },
    });
    throw new NeedsHumanError(`Publication refusée : ${summarize(refusals)}`);
  }
}
