import type { SqlClient } from "@/db/sql";
import type { AuditReport } from "./audit-engine";
import type { AuditSubject, Classification, PriorityLevel } from "./types";

/** Accès aux données de l'auditeur. N'utilise que les privilèges du rôle `app_prospecting` (aucun accès aux paiements). */

export interface StoredAudit {
  id: string;
  classification: Classification;
  commercialPriority: PriorityLevel;
  businessId: string;
}

export interface BusinessRecord {
  subject: AuditSubject;
  status: string;
}

export class AuditorRepository {
  constructor(private readonly db: SqlClient) {}

  async loadBusiness(businessId: string): Promise<BusinessRecord | null> {
    const res = await this.db.query<{
      id: string; name: string; website_url: string | null; facebook_url: string | null; phone_e164: string | null; sector: string;
      sector_confidence: string; status: string; has_contact: boolean;
    }>(
      `select b.id, b.name, b.website_url, b.facebook_url, b.phone_e164, b.sector, b.sector_confidence, b.status,
              (b.phone_e164 is not null or exists (
                 select 1 from agency.contacts c
                  where c.business_id = b.id and c.opted_out_at is null and c.channel in ('phone', 'whatsapp', 'email', 'website_form')
              )) as has_contact
         from agency.businesses b where b.id = $1`,
      [businessId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      status: r.status,
      subject: {
        businessId: r.id, name: r.name, websiteUrl: r.website_url, facebookUrl: r.facebook_url, phoneE164: r.phone_e164, sector: r.sector,
        sectorConfidence: Number(r.sector_confidence), hasContactChannel: r.has_contact,
      },
    };
  }

  async findAuditByJob(jobId: string): Promise<StoredAudit | null> {
    const res = await this.db.query<{ id: string; classification: Classification; commercial_priority: PriorityLevel; business_id: string }>(
      "select id, classification, commercial_priority, business_id from agency.audits where job_id = $1",
      [jobId],
    );
    const r = res.rows[0];
    return r ? { id: r.id, classification: r.classification, commercialPriority: r.commercial_priority, businessId: r.business_id } : null;
  }

  /** Un audit récent du même site avec la même grille : inutile de le refaire (et de recontacter le site). */
  async findFreshAudit(businessId: string, url: string | null, rubricVersion: string, maxAgeHours: number): Promise<StoredAudit | null> {
    if (maxAgeHours <= 0) return null;
    const res = await this.db.query<{ id: string; classification: Classification; commercial_priority: PriorityLevel; business_id: string }>(
      `select id, classification, commercial_priority, business_id from agency.audits
        where business_id = $1 and url is not distinct from $2::text and rubric_version = $3 and classification is not null
          and not (classification = 'UNREACHABLE' and commercial_priority = 'low')          -- une analyse impossible se retente
          and fetched_at > now() - make_interval(hours => $4::int)
        order by fetched_at desc limit 1`,
      [businessId, url, rubricVersion, maxAgeHours],
    );
    const r = res.rows[0];
    return r ? { id: r.id, classification: r.classification, commercialPriority: r.commercial_priority, businessId: r.business_id } : null;
  }

  /**
   * Enregistre l'audit, la priorité commerciale et le passage du prospect à « analysé », dans UNE transaction.
   * Idempotent : si la tâche a déjà produit un audit (reprise après panne), rien n'est dupliqué et l'audit existant est renvoyé.
   */
  async saveAudit(report: AuditReport, businessId: string, jobId: string): Promise<{ id: string; created: boolean }> {
    return this.db.transaction(async (tx) => {
      const mobile = report.categories.mobile;
      const noSite = report.classification === "NO_WEBSITE";
      const ins = await tx.query<{ id: string }>(
        `insert into agency.audits
           (business_id, job_id, url, http_status, https, mobile_friendly, perf_score, seo_score, tech, problems, obsolescence_score, rubric_version,
            classification, commercial_priority, overall_score, category_scores, screenshots, confidence, duration_ms)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12, $13, $14, $15, $16::jsonb, $17::jsonb, $18, $19)
         on conflict (job_id) where job_id is not null do nothing
         returning id`,
        [
          businessId, jobId, noSite ? null : report.url, report.detection.httpStatus, report.detection.https,
          mobile.evaluated && mobile.score !== null ? mobile.score >= 70 : null, report.categories.performance.score, report.categories.seo.score,
          JSON.stringify(report.technical), JSON.stringify(report.findings), report.overall.score === null ? null : 100 - report.overall.score, report.rubricVersion,
          report.classification, report.priority.level, report.overall.score,
          JSON.stringify(Object.fromEntries(Object.entries(report.categories).map(([k, c]) => [k, { score: c.score, evaluated: c.evaluated, coverage: c.coverage, confidence: c.confidence, weight: c.weight, checks: c.checks }]))),
          JSON.stringify(report.screenshots), report.confidence, report.durationMs,
        ],
      );
      let id = ins.rows[0]?.id;
      if (!id) {
        // l'audit de cette tâche existe déjà : une exécution précédente a réussi avant de pouvoir terminer la tâche
        const existing = await tx.query<{ id: string }>("select id from agency.audits where job_id = $1", [jobId]);
        return { id: existing.rows[0]!.id, created: false };
      }

      await tx.query("insert into agency.scores (business_id, total, components, formula_version) values ($1, $2, $3::jsonb, $4)", [
        businessId, report.priority.score,
        JSON.stringify({ auditId: id, classification: report.classification, priority: report.priority.level, reasons: report.priority.reasons }),
        report.priorityFormulaVersion,
      ]);
      // detected → analyzed (transition autorisée à un agent) ; un prospect déjà plus avancé n'est pas touché
      await tx.query("update agency.businesses set status = 'analyzed' where id = $1 and status = 'detected'", [businessId]);
      await tx.query("select agency.log_event('auditor.audit_completed', $1::uuid, $2::jsonb)", [
        businessId,
        JSON.stringify({ auditId: id, classification: report.classification, priority: report.priority.level, overall: report.overall.score, durationMs: report.durationMs }),
      ]);
      return { id: (id as string), created: true };
    });
  }

  async logEvent(type: string, businessId: string | null, data: Record<string, unknown>): Promise<void> {
    await this.db.query("select agency.log_event($1, $2::uuid, $3::jsonb)", [type, businessId, JSON.stringify(data)]);
  }
}
