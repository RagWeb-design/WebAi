import { hashInput, idempotencyKey } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import type { Comparable } from "./dedupe";
import type { RunCounters } from "./types";

export interface ExistingBusiness extends Comparable {
  id: string;
}

export interface NewBusiness {
  campaignId: string;
  runId: string;
  source: string;
  sourceId: string;
  name: string;
  normalizedName: string;
  category: string;
  sector: string;
  sectorConfidence: number;
  address: string | null;
  city: string | null;
  countryCode: string;
  lat: number | null;
  lng: number | null;
  phone: string | null;
  websiteUrl: string | null;
  websiteDomain: string | null;
  facebookUrl: string | null;
}

export const AUDIT_STEP_VERSION = "1";

/** Accès aux données du Prospector. N'utilise que les privilèges du rôle `app_prospecting`. */
export class ProspectorRepository {
  constructor(private readonly db: SqlClient) {}

  async getOrCreateCampaign(sector: string, city: string, countryCode: string, maxResults: number): Promise<{ id: string }> {
    const name = `${sector}-${city}`.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const found = await this.db.query<{ id: string }>("select id from agency.campaigns where name = $1", [name]);
    if (found.rows[0]) return found.rows[0];
    const res = await this.db.query<{ id: string }>(
      `insert into agency.campaigns (name, sector, city, country_code, max_results_per_run)
       values ($1, $2, $3, $4, $5)
       on conflict (name) do update set name = excluded.name
       returning id`,
      [name, sector, city, countryCode, maxResults],
    );
    return res.rows[0]!;
  }

  async createRun(campaignId: string, trigger: "manual" | "scheduled"): Promise<string> {
    const res = await this.db.query<{ id: string }>(
      "insert into agency.runs (campaign_id, trigger) values ($1, $2) returning id",
      [campaignId, trigger],
    );
    return res.rows[0]!.id;
  }

  async finishRun(runId: string, status: "succeeded" | "failed", counters: RunCounters): Promise<void> {
    await this.db.query("update agency.runs set status = $2, counters = $3::jsonb, finished_at = now() where id = $1", [
      runId,
      status,
      JSON.stringify(counters),
    ]);
  }

  /** Prospects déjà enregistrés qui pourraient correspondre au candidat (filtre large, décision dans findDuplicate). */
  async findCandidates(c: Comparable): Promise<ExistingBusiness[]> {
    const res = await this.db.query<{
      id: string; source: string; source_id: string; normalized_name: string; city: string | null;
      phone_e164: string | null; website_domain: string | null; lat: number | null; lng: number | null;
    }>(
      `select id, source, source_id, normalized_name, city, phone_e164, website_domain, lat, lng
         from agency.businesses
        where (source = $1 and source_id = $2)
           or (normalized_name = $3 and lower(city) = lower($4::text))
           or ($5::text is not null and phone_e164 = $5::text)
           or ($6::text is not null and website_domain = $6::text)
           or ($7::float8 is not null and lat between $7::float8 - 0.0006 and $7::float8 + 0.0006
                                       and lng between $8::float8 - 0.0006 and $8::float8 + 0.0006)`,
      [c.source, c.sourceId, c.normalizedName, c.city, c.phone, c.websiteDomain, c.lat, c.lng],
    );
    return res.rows.map((r) => ({
      id: r.id, source: r.source, sourceId: r.source_id, normalizedName: r.normalized_name, city: r.city,
      phone: r.phone_e164, websiteDomain: r.website_domain, lat: r.lat, lng: r.lng,
    }));
  }

  /** Vrai si le lieu, le téléphone ou le domaine figure sur la liste d'exclusion. */
  async isSuppressed(args: { sourceId: string; phone: string | null; websiteDomain: string | null }): Promise<boolean> {
    const res = await this.db.query<{ suppressed: boolean }>(
      `select exists (
         select 1 from agency.suppression_list s
          where (s.kind = 'place'  and s.value_hash = agency.hash_value($1::text))
             or (s.kind = 'phone'  and $2::text is not null and s.value_hash = agency.hash_value($2::text))
             or (s.kind = 'domain' and $3::text is not null and s.value_hash = agency.hash_value($3::text))
       ) as suppressed`,
      [args.sourceId, args.phone, args.websiteDomain],
    );
    return res.rows[0]!.suppressed;
  }

  /**
   * Enregistre un prospect, ses coordonnées publiques, ses faits sourcés et la tâche d'audit suivante,
   * dans UNE transaction : un prospect n'existe jamais sans sa tâche suivante, ni l'inverse.
   * Renvoie null si l'identifiant de source existe déjà (course entre deux exécutions).
   */
  async createBusiness(b: NewBusiness, factSource: "google_places" | "fixture" | "manual", opts: { enqueueAudit?: boolean } = {}): Promise<string | null> {
    return this.db.transaction(async (tx) => {
      const ins = await tx.query<{ id: string }>(
        `insert into agency.businesses
           (campaign_id, source, source_id, name, normalized_name, category, sector, sector_confidence,
            address, city, country_code, lat, lng, phone_e164, website_url, website_domain, facebook_url)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         on conflict (source, source_id) do nothing
         returning id`,
        [
          b.campaignId, b.source, b.sourceId, b.name, b.normalizedName, b.category, b.sector, b.sectorConfidence,
          b.address, b.city, b.countryCode, b.lat, b.lng, b.phone, b.websiteUrl, b.websiteDomain, b.facebookUrl,
        ],
      );
      const id = ins.rows[0]?.id;
      if (!id) return null;

      const verified = factSource !== "manual";
      const facts: [string, string][] = [["category", b.category]];
      if (b.address) facts.push(["address", b.address]);
      if (b.phone) facts.push(["phone", b.phone]);
      if (b.websiteUrl) facts.push(["website", b.websiteUrl]);
      for (const [key, value] of facts) {
        await tx.query(
          `insert into agency.facts (business_id, key, value, source_kind, confidence, verified)
           values ($1, $2, $3, $4, 0.90, $5)`,
          [id, key, value, factSource, verified],
        );
      }
      if (b.phone) {
        await tx.query("insert into agency.contacts (business_id, channel, value) values ($1, 'phone', $2)", [id, b.phone]);
      }

      const input = { businessId: id, sourceId: b.sourceId };
      if (opts.enqueueAudit !== false) { // par défaut : la tâche d'audit suit chaque nouveau prospect (inchangé) ; l'import CSV peut la différer
        await tx.query("select agency.enqueue_job('audit', $1, $2, $3::jsonb, $4, $5)", [
          id,
          b.runId,
          JSON.stringify({ businessId: id }),
          idempotencyKey({ leadId: id, step: "audit", input, version: AUDIT_STEP_VERSION }),
          hashInput(input),
        ]);
      }
      await tx.query("select agency.log_event('prospector.business_created', $1, $2::jsonb)", [
        id,
        JSON.stringify({ runId: b.runId, sector: b.sector, hasWebsite: b.websiteUrl !== null }),
      ]);
      return id;
    });
  }

  /** Adresse e-mail fournie par l'agence (import) : jamais ajoutée si elle figure sur la liste d'exclusion. Renvoie vrai si elle a été enregistrée. */
  async addEmailContact(businessId: string, email: string): Promise<boolean> {
    const blocked = Number((await this.db.query<{ n: number }>("select count(*)::int n from agency.suppression_list where kind = 'email' and value_hash = agency.hash_value($1)", [email])).rows[0]!.n);
    if (blocked > 0) return false;
    const r = await this.db.query("insert into agency.contacts (business_id, channel, value, is_public_professional) values ($1, 'email', $2, true) on conflict (business_id, channel, value) do nothing returning id", [businessId, email]);
    return r.rows.length > 0;
  }

  async logEvent(type: string, businessId: string | null, data: Record<string, unknown>): Promise<void> {
    await this.db.query("select agency.log_event($1, $2::uuid, $3::jsonb)", [type, businessId, JSON.stringify(data)]);
  }
}
