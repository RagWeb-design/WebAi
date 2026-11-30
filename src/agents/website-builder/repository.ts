import type { Dossier } from "@/agents/business-research/dossier";
import { InvalidDossierError, validateDossier } from "@/agents/business-research/dossier";
import type { SqlClient } from "@/db/sql";
import type { AuditView, BuildResult } from "./engine";
import { BUILDER_VERSION } from "./config";

/**
 * Accès aux données du Website Builder. N'utilise que les privilèges du rôle `app_prospecting` : lecture des dossiers et audits,
 * écriture de la démonstration LOCALE (configuration `demo`, versions). Aucun accès aux paiements, à la production, ni aux
 * déploiements : une démonstration n'a ni URL publique ni hébergement.
 */

export interface BusinessRecord {
  id: string;
  name: string;
  status: string;
  source: string;
}
export interface LoadedDossier {
  id: string;
  businessId: string;
  dossier: Dossier;
}
export interface StoredBuild {
  id: string;
  version: number;
  verdict: string;
  previewKey: string;
  siteConfigId: string;
}

export class BuilderRepository {
  constructor(private readonly db: SqlClient) {}

  async loadBusiness(businessId: string): Promise<BusinessRecord | null> {
    const r = (await this.db.query<{ id: string; name: string; status: string; source: string }>("select id, name, status, source from agency.businesses where id = $1", [businessId])).rows[0];
    return r ?? null;
  }

  /** Dossier demandé par la tâche (ou, à défaut, le plus récent). Un dossier d'un autre prospect, ou invalide, est refusé. */
  async loadDossier(businessId: string, dossierId: string | null): Promise<LoadedDossier | null> {
    const r = (
      await this.db.query<{ id: string; business_id: string; dossier: unknown }>(
        dossierId
          ? "select id, business_id, dossier from agency.research_dossiers where id = $1"
          : "select id, business_id, dossier from agency.research_dossiers where business_id = $1 order by created_at desc, id limit 1",
        [dossierId ?? businessId],
      )
    ).rows[0];
    if (!r) return null;
    if (r.business_id !== businessId) throw new InvalidDossierError("Le dossier demandé n'appartient pas à ce prospect.");
    return { id: r.id, businessId, dossier: validateDossier(r.dossier) }; // un dossier altéré ou d'une version inconnue n'est jamais consommé
  }

  async latestAudit(businessId: string): Promise<AuditView | null> {
    const a = (
      await this.db.query<{ id: string; classification: string; overall_score: number | null; url: string | null; problems: { id: string; severity: string; title: string }[] }>(
        "select id, classification, overall_score, url, problems from agency.audits where business_id = $1 and classification is not null order by fetched_at desc, id limit 1",
        [businessId],
      )
    ).rows[0];
    return a ? { auditId: a.id, classification: a.classification, overallScore: a.overall_score, url: a.url, findings: (a.problems ?? []).slice(0, 20).map((p) => ({ id: p.id, severity: p.severity, title: p.title })) } : null;
  }

  async findBuildByJob(jobId: string): Promise<StoredBuild | null> {
    return this.one("where b.job_id = $1", [jobId]);
  }

  /** Même dossier, même configuration (empreinte) : la version existe déjà, inutile d'en créer une seconde. */
  async findBuildByContent(businessId: string, dossierId: string, contentHash: string): Promise<StoredBuild | null> {
    return this.one("where b.business_id = $1 and b.dossier_id = $2 and b.content_hash = $3", [businessId, dossierId, contentHash]);
  }

  private async one(where: string, params: unknown[]): Promise<StoredBuild | null> {
    const r = (
      await this.db.query<{ id: string; version: number; verdict: string; preview_key: string; site_config_id: string }>(
        `select b.id, b.version, b.verdict, b.preview_key, b.site_config_id from agency.site_builds b ${where} order by b.version desc limit 1`,
        params,
      )
    ).rows[0];
    return r ? { id: r.id, version: r.version, verdict: r.verdict, previewKey: r.preview_key, siteConfigId: r.site_config_id } : null;
  }

  /**
   * Enregistre la configuration de démonstration, la version (historique immuable) et le statut du prospect dans UNE transaction.
   * Idempotent : si la tâche a déjà produit une version (reprise après panne), rien n'est dupliqué.
   * La démonstration expire (règle de la base) et reste LOCALE : aucun déploiement n'est créé.
   */
  async saveBuild(r: BuildResult, ctx: { businessId: string; dossierId: string; jobId: string | null; ttlDays: number }): Promise<{ id: string; version: number; created: boolean }> {
    return this.db.transaction(async (tx) => {
      if (ctx.jobId) {
        const dup = (await tx.query<{ id: string; version: number }>("select id, version from agency.site_builds where job_id = $1", [ctx.jobId])).rows[0];
        if (dup) return { id: dup.id, version: dup.version, created: false };
      }
      const tv = (
        await tx.query<{ id: string }>(
          `select tv.id from agency.template_versions tv join agency.templates t on t.id = tv.template_id
            where t.slug = $1 and tv.version = $2 and tv.status = 'published'`,
          [r.config.meta.template.slug, r.config.meta.template.version],
        )
      ).rows[0];
      if (!tv) throw new Error(`Modèle non publié : ${r.config.meta.template.slug}@${r.config.meta.template.version}`);
      const status = r.verdict === "failed" ? "qa_failed" : "draft"; // « ready » est un acte humain (garde SQL)
      const qa = { verdict: r.verdict, summary: r.validation.summary, builderVersion: BUILDER_VERSION, previewKey: r.previewKey };
      const existing = (await tx.query<{ id: string }>("select id from agency.site_configs where business_id = $1 and kind = 'demo' and status <> 'purged' for update", [ctx.businessId])).rows[0];
      let configId: string;
      if (existing) {
        await tx.query(
          `update agency.site_configs set template_version_id = $2, theme = $3::jsonb, content = $4::jsonb, status = $5, qa_report = $6::jsonb,
                  expires_at = now() + make_interval(days => $7::int) where id = $1`,
          [existing.id, tv.id, JSON.stringify(r.config.theme), JSON.stringify(r.config), status, JSON.stringify(qa), ctx.ttlDays],
        );
        configId = existing.id;
      } else {
        configId = (
          await tx.query<{ id: string }>(
            `insert into agency.site_configs (business_id, kind, template_version_id, theme, content, status, qa_report, expires_at)
             values ($1, 'demo', $2, $3::jsonb, $4::jsonb, $5, $6::jsonb, now() + make_interval(days => $7::int)) returning id`,
            [ctx.businessId, tv.id, JSON.stringify(r.config.theme), JSON.stringify(r.config), status, JSON.stringify(qa), ctx.ttlDays],
          )
        ).rows[0]!.id;
      }
      const version = Number((await tx.query<{ v: string }>("select coalesce(max(version), 0) + 1 as v from agency.site_builds where business_id = $1", [ctx.businessId])).rows[0]!.v);
      const ins = await tx.query<{ id: string }>(
        `insert into agency.site_builds
           (business_id, site_config_id, dossier_id, job_id, version, builder_version, config_version, template_slug, template_version, content_hash, verdict, partial, completeness,
            preview_key, files, validation, screenshots, config, duration_ms)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16::jsonb, $17::jsonb, $18::jsonb, $19)
         on conflict (job_id) where job_id is not null do nothing
         returning id`,
        [
          ctx.businessId, configId, ctx.dossierId, ctx.jobId, version, BUILDER_VERSION, r.config.version, r.config.meta.template.slug, r.config.meta.template.version, r.contentHash, r.verdict, r.partial,
          Math.round(r.config.meta.completeness), r.previewKey, JSON.stringify(r.manifest), JSON.stringify(r.validation), JSON.stringify(r.screenshots), JSON.stringify(r.config), r.durationMs,
        ],
      );
      const id = ins.rows[0]?.id;
      if (!id) {
        const again = (await tx.query<{ id: string; version: number }>("select id, version from agency.site_builds where job_id = $1", [ctx.jobId])).rows[0]!;
        return { id: again.id, version: again.version, created: false };
      }
      // analysé → démonstration créée (transition autorisée à un agent) ; un prospect déjà plus avancé n'est pas touché
      await tx.query("update agency.businesses set status = 'demo_created' where id = $1 and status = 'analyzed'", [ctx.businessId]);
      await tx.query("select agency.log_event('builder.build_saved', $1::uuid, $2::jsonb)", [
        ctx.businessId, JSON.stringify({ buildId: id, version, verdict: r.verdict, template: r.config.meta.template.slug, partial: r.partial, previewKey: r.previewKey, durationMs: r.durationMs }),
      ]);
      return { id, version, created: true };
    });
  }

  async logEvent(type: string, businessId: string | null, data: Record<string, unknown>): Promise<void> {
    await this.db.query("select agency.log_event($1, $2::uuid, $3::jsonb)", [type, businessId, JSON.stringify(data)]);
  }
}

export type ReviewDecision = "validated" | "needs_fix";

/**
 * Avis HUMAIN sur une version de démonstration. À utiliser UNIQUEMENT avec le client du rôle `app_admin` et une identité d'humain
 * déclarée : la base refuse l'opération à tout autre rôle (déclencheurs `site_builds_guard` et `site_configs_ready_guard`).
 * « Validée » ne publie rien et ne partage rien : elle autorise seulement la suite humaine (présentation, partage externe).
 */
export class BuilderReviewRepository {
  constructor(private readonly db: SqlClient, private readonly adminUserId: string) {}

  async review(buildId: string, decision: ReviewDecision, note: string | null): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (!/^[0-9a-f-]{36}$/i.test(buildId)) return { ok: false, reason: "Identifiant invalide." };
    const cleanNote = note ? note.trim().slice(0, 1000) : null;
    return this.db.transaction(async (tx) => {
      const b = (await tx.query<{ id: string; business_id: string; site_config_id: string; version: number; verdict: string }>(
        "select id, business_id, site_config_id, version, verdict from agency.site_builds where id = $1 for update", [buildId],
      )).rows[0];
      if (!b) return { ok: false as const, reason: "Version introuvable." };
      const latest = Number((await tx.query<{ v: string }>("select max(version) v from agency.site_builds where business_id = $1", [b.business_id])).rows[0]!.v);
      if (b.version !== latest) return { ok: false as const, reason: "Seule la dernière version peut recevoir un avis." };
      if (decision === "validated" && b.verdict !== "passed" && b.verdict !== "passed_with_warnings") return { ok: false as const, reason: "Une version dont la validation automatique a échoué ou est partielle ne peut pas être validée : relancez la génération." };
      await tx.query("update agency.site_builds set review_status = $2, review_note = $3, reviewed_by = $4, reviewed_at = now() where id = $1", [buildId, decision, cleanNote, this.adminUserId]);
      await tx.query("update agency.site_configs set status = $2 where id = $1 and status <> 'purged'", [b.site_config_id, decision === "validated" ? "ready" : "draft"]);
      await tx.query("select agency.log_event($1, $2::uuid, $3::jsonb)", [`builder.review_${decision}`, b.business_id, JSON.stringify({ buildId, version: b.version, by: this.adminUserId })]);
      return { ok: true as const };
    });
  }
}
