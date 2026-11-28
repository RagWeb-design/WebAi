import type { SqlClient } from "@/db/sql";
import { hashInput } from "@/core/jobs";
import type { Dossier } from "./dossier";
import { DOSSIER_SCHEMA_VERSION } from "./dossier";
import type { AuditSummary, ResearchSubject } from "./types";

/**
 * Accès aux données de la recherche commerciale. N'utilise que les privilèges du rôle `app_prospecting`
 * (lecture de la fiche prospect, écriture des dossiers) : aucun accès aux paiements, à la production, ni à la suppression.
 */

export interface StoredDossier {
  id: string;
  businessId: string;
  status: "complete" | "incomplete";
  completeness: number;
  createdAt: string;
}

export interface BusinessRecord {
  subject: ResearchSubject;
  status: string;
}

export class ResearchRepository {
  constructor(private readonly db: SqlClient) {}

  async loadBusiness(businessId: string): Promise<BusinessRecord | null> {
    const res = await this.db.query<{
      id: string; name: string; city: string | null; country_code: string; sector: string; sector_confidence: string; website_url: string | null; source: string;
      phone_e164: string | null; address: string | null; facebook_url: string | null; status: string;
    }>(
      `select id, name, city, country_code, sector, sector_confidence, website_url, source, phone_e164, address, facebook_url, status
         from agency.businesses where id = $1`,
      [businessId],
    );
    const b = res.rows[0];
    if (!b) return null;
    // coordonnées professionnelles publiées (hors personnes ayant refusé d'être contactées) ; jamais de donnée issue d'une source restreinte
    const contacts = await this.db.query<{ channel: string; value: string }>(
      `select channel, value from agency.contacts where business_id = $1 and is_public_professional and opted_out_at is null order by channel, value limit 20`,
      [businessId],
    );
    const facts = await this.db.query<{ key: string; value: string; source_kind: string; source_url: string | null }>(
      `select key, value, source_kind, source_url from agency.facts where business_id = $1 and source_kind <> 'google_places' order by key limit 50`,
      [businessId],
    );
    return {
      status: b.status,
      subject: {
        businessId: b.id, name: b.name, city: b.city, countryCode: b.country_code, sector: b.sector, sectorConfidence: Number(b.sector_confidence), websiteUrl: b.website_url,
        prospectSource: b.source, phoneE164: b.phone_e164, address: b.address, facebookUrl: b.facebook_url,
        contacts: contacts.rows, priorFacts: facts.rows.map((f) => ({ key: f.key, value: f.value, sourceKind: f.source_kind, sourceUrl: f.source_url })),
        audit: await this.latestAudit(businessId),
      },
    };
  }

  private async latestAudit(businessId: string): Promise<AuditSummary | null> {
    const a = (
      await this.db.query<{ id: string; classification: string; commercial_priority: string; overall_score: number | null; url: string | null; category_scores: Record<string, { score: number | null; evaluated: boolean }>; problems: { id: string; severity: string; title: string }[] }>(
        `select id, classification, commercial_priority, overall_score, url, category_scores, problems
           from agency.audits where business_id = $1 and classification is not null order by fetched_at desc, id limit 1`,
        [businessId],
      )
    ).rows[0];
    if (!a) return null;
    return {
      auditId: a.id, classification: a.classification, commercialPriority: a.commercial_priority, overallScore: a.overall_score, url: a.url,
      categoryScores: a.category_scores ?? {}, findings: (a.problems ?? []).slice(0, 20).map((p) => ({ id: p.id, severity: p.severity, title: p.title })),
    };
  }

  /** Empreinte de ce qui détermine le résultat : même entrée = même dossier, inutile de recontacter le site. */
  static inputHash(subject: ResearchSubject, providers: readonly string[]): string {
    return hashInput({
      v: DOSSIER_SCHEMA_VERSION, url: subject.websiteUrl, name: subject.name, city: subject.city, source: subject.prospectSource, phone: subject.phoneE164, address: subject.address,
      sector: subject.sector, providers: [...providers].sort(),
    });
  }

  async findDossierByJob(jobId: string): Promise<StoredDossier | null> {
    return this.one("where d.job_id = $1", [jobId]);
  }

  async findFreshDossier(businessId: string, inputHash: string, maxAgeHours: number): Promise<StoredDossier | null> {
    if (maxAgeHours <= 0) return null;
    return this.one("where d.business_id = $1 and d.input_hash = $2 and d.created_at > now() - make_interval(hours => $3::int)", [businessId, inputHash, maxAgeHours]);
  }

  async latestDossierId(businessId: string): Promise<string | null> {
    const r = await this.db.query<{ id: string }>("select id from agency.research_dossiers where business_id = $1 order by created_at desc, id limit 1", [businessId]);
    return r.rows[0]?.id ?? null;
  }

  private async one(where: string, params: unknown[]): Promise<StoredDossier | null> {
    const r = (
      await this.db.query<{ id: string; business_id: string; status: "complete" | "incomplete"; completeness: number; created_at: Date | string }>(
        `select d.id, d.business_id, d.status, d.completeness, d.created_at from agency.research_dossiers d ${where} order by d.created_at desc, d.id limit 1`,
        params,
      )
    ).rows[0];
    return r ? { id: r.id, businessId: r.business_id, status: r.status, completeness: r.completeness, createdAt: new Date(r.created_at).toISOString() } : null;
  }

  /**
   * Enregistre le dossier (sources, faits, preuves) dans UNE transaction. La contrainte différée de la base refuse tout fait
   * CONFIRMED sans preuve : en cas de refus, rien n'est enregistré.
   * Idempotent : si la tâche a déjà produit un dossier (reprise après panne), rien n'est dupliqué et il est renvoyé.
   */
  async saveDossier(dossier: Dossier, businessId: string, jobId: string | null, inputHash: string): Promise<{ id: string; created: boolean }> {
    return this.db.transaction(async (tx) => {
      const counts = {
        confirmed: dossier.facts.filter((f) => f.status === "CONFIRMED").length,
        inferred: dossier.facts.filter((f) => f.status === "INFERRED").length,
        unknown: dossier.facts.filter((f) => f.status === "UNKNOWN").length,
        conflicts: dossier.conflicts.length,
        sources: dossier.sources.length,
      };
      const ins = await tx.query<{ id: string }>(
        `insert into agency.research_dossiers
           (business_id, job_id, input_hash, schema_version, status, completeness, completeness_formula, dossier, fact_counts, restricted_excluded, duration_ms)
         values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::text[], $11)
         on conflict (job_id) where job_id is not null do nothing
         returning id`,
        [businessId, jobId, inputHash, dossier.schema_version, dossier.completeness.status, dossier.completeness.score, dossier.completeness.formula, JSON.stringify(dossier), JSON.stringify(counts), dossier.research.restricted_excluded, dossier.research.duration_ms],
      );
      const id = ins.rows[0]?.id;
      if (!id) {
        const existing = await tx.query<{ id: string }>("select id from agency.research_dossiers where job_id = $1", [jobId]);
        return { id: existing.rows[0]!.id, created: false };
      }

      const sourceIds = new Map<string, string>();
      for (const s of dossier.sources) {
        const r = await tx.query<{ id: string }>(
          `insert into agency.research_sources (dossier_id, business_id, provider, kind, url, title, fetched_at, http_status, content_sha256, bytes, status, note, reliability)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
          [id, businessId, s.provider, s.kind, s.url, s.title, s.fetchedAt, s.httpStatus, s.contentSha256, s.bytes, s.status, s.note, s.reliability],
        );
        sourceIds.set(s.ref, r.rows[0]!.id);
      }
      for (const f of dossier.facts) {
        const r = await tx.query<{ id: string }>(
          `insert into agency.research_facts (dossier_id, business_id, key, value, value_json, normalized_value, status, confidence, self_declared, basis, unknown_reason, conflict)
           values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10::jsonb, $11, $12) returning id`,
          [id, businessId, f.key, f.value, f.valueJson === null || f.valueJson === undefined ? null : JSON.stringify(f.valueJson), f.normalized, f.status, f.confidence, f.selfDeclared, JSON.stringify(f.basis), f.unknownReason, f.conflict],
        );
        for (const e of f.evidence) {
          await tx.query(
            `insert into agency.research_evidence (fact_id, source_id, evidence_type, snippet, observed_value, confidence, collected_at) values ($1, $2, $3, $4, $5, $6, $7)`,
            [r.rows[0]!.id, sourceIds.get(e.sourceRef)!, e.evidenceType, e.snippet, e.observedValue, e.confidence, e.collectedAt],
          );
        }
      }
      await tx.query("select agency.log_event('research.dossier_saved', $1::uuid, $2::jsonb)", [
        businessId, JSON.stringify({ dossierId: id, status: dossier.completeness.status, completeness: dossier.completeness.score, ...counts, durationMs: dossier.research.duration_ms, restrictedExcluded: dossier.research.restricted_excluded }),
      ]);
      return { id, created: true };
    });
  }

  async logEvent(type: string, businessId: string | null, data: Record<string, unknown>): Promise<void> {
    await this.db.query("select agency.log_event($1, $2::uuid, $3::jsonb)", [type, businessId, JSON.stringify(data)]);
  }
}
