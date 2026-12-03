import { contentHash as hashContent, QUOTE_GENERATOR_VERSION } from "./quotes";
import { summarize } from "./payments";
import type { SqlClient } from "@/db/sql";
import type { Entry, ProspectRecord } from "./qualification";
import type {
  BlockerRow, ClientSnapshot, Currency, DecisionRow, Discount, EventRow, OpportunityRow, PaymentMethod, PaymentRow, PriceItem, QuoteLine, QuoteVersion,
  Requirement, SalesSettings, SalesStatus, VerificationMethod,
} from "./types";

/**
 * Accès aux données commerciales.
 *  - SalesRepository (rôle `app_prospecting`, l'AGENT) : lire ; ouvrir une opportunité ; qualifier (« déduit » / « inconnu ») ; préparer un devis brouillon (lignes
 *    du catalogue au tarif exact) ; ouvrir des points bloquants ; préparer un dossier de transfert BROUILLON ; consigner l'historique.
 *    Il ne peut NI confirmer un paiement, NI accepter un devis, NI valider, NI envoyer, NI modifier la configuration tarifaire, NI toucher à un paiement.
 *  - SalesAdminRepository (rôle `app_admin` + identité d'un humain déclaré) : tous les actes humains, chacun consigné par la base.
 * Aucun transfert d'argent, aucun compte bancaire, aucun accès à la production.
 */

const iso = (v: unknown): string => new Date(v as string | number | Date).toISOString();
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const num = (v: unknown): number => Number(v);
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Row = Record<string, unknown>;

const mapOpp = (r: Row): OpportunityRow => ({
  id: r["id"] as string, businessId: r["business_id"] as string, status: r["status"] as SalesStatus, previousStatus: (r["previous_status"] as SalesStatus | null) ?? null,
  currency: (r["currency"] as string).trim(), depositBps: num(r["deposit_bps"]), acceptedQuoteVersionId: (r["accepted_quote_version_id"] as string | null) ?? null,
  lostReason: (r["lost_reason"] as string | null) ?? null, cancelReason: (r["cancel_reason"] as string | null) ?? null, statusChangedAt: iso(r["status_changed_at"]), createdAt: iso(r["created_at"]),
});
const mapReq = (r: Row): Requirement => ({
  id: r["id"] as string, field: r["field"] as Requirement["field"], value: r["value"] ?? null, status: r["status"] as Requirement["status"], sourceKind: r["source_kind"] as Requirement["sourceKind"],
  sourceRef: (r["source_ref"] as string | null) ?? null, note: (r["note"] as string | null) ?? null, current: r["current"] as boolean, actor: r["actor"] as string, createdAt: iso(r["created_at"]),
});
const mapLine = (r: Row): QuoteLine => ({
  position: num(r["position"]), kind: r["kind"] as QuoteLine["kind"], itemCode: (r["item_code"] as string | null) ?? null, label: r["label"] as string, description: (r["description"] as string | null) ?? null,
  quantity: num(r["quantity"]), unitAmount: num(r["unit_amount"]), billing: r["billing"] as QuoteLine["billing"], lineTotal: num(r["line_total"]), catalogItemId: (r["catalog_item_id"] as string | null) ?? null,
  discountCode: (r["discount_code"] as string | null) ?? null, discountBps: numOrNull(r["discount_bps"]), priceOverridden: r["price_overridden"] as boolean,
  overrideReason: (r["override_reason"] as string | null) ?? null, fromRequirement: (r["from_requirement"] as string | null) ?? null,
});
const VERSION_SQL = `select v.id, v.quote_id, q.number, q.opportunity_id, v.version, v.status, v.currency, v.deposit_bps, v.project_description, to_char(v.valid_until, 'YYYY-MM-DD') as valid_until,
  v.payment_terms, v.delivery_days, v.particular_conditions, v.client, v.requirements_snapshot, v.subtotal, v.discount_total, v.total, v.recurring_monthly, v.recurring_yearly,
  v.content_hash, v.source_hash, v.generator_version, v.created_by_kind, v.validated_at, v.sent_at, v.decided_at, v.created_at
  from agency.sales_quote_versions v join agency.sales_quotes q on q.id = v.quote_id`;
const mapVersion = (r: Row, lines: QuoteLine[]): QuoteVersion & { opportunityId: string } => ({
  id: r["id"] as string, quoteId: r["quote_id"] as string, number: r["number"] as string, opportunityId: r["opportunity_id"] as string, version: num(r["version"]), status: r["status"] as QuoteVersion["status"],
  currency: (r["currency"] as string).trim(), depositBps: num(r["deposit_bps"]), projectDescription: r["project_description"] as string, validUntil: r["valid_until"] as string,
  paymentTerms: r["payment_terms"] as string, deliveryDays: numOrNull(r["delivery_days"]), particularConditions: (r["particular_conditions"] as string | null) ?? null,
  client: r["client"] as ClientSnapshot, requirementsSnapshot: (r["requirements_snapshot"] as Record<string, unknown>) ?? {}, subtotal: num(r["subtotal"]), discountTotal: num(r["discount_total"]),
  total: num(r["total"]), recurringMonthly: num(r["recurring_monthly"]), recurringYearly: num(r["recurring_yearly"]), contentHash: ((r["content_hash"] as string | null)?.trim()) ?? null,
  sourceHash: r["source_hash"] as string, generatorVersion: r["generator_version"] as string, createdByKind: r["created_by_kind"] as "agent" | "human", validatedAt: isoOrNull(r["validated_at"]),
  sentAt: isoOrNull(r["sent_at"]), decidedAt: isoOrNull(r["decided_at"]), createdAt: iso(r["created_at"]), lines,
});
const mapPayment = (r: Row): PaymentRow => ({
  id: r["id"] as string, opportunityId: r["opportunity_id"] as string, quoteVersionId: r["quote_version_id"] as string, kind: r["kind"] as PaymentRow["kind"], methodCode: r["method_code"] as string,
  reference: r["reference"] as string, amount: num(r["amount"]), currency: (r["currency"] as string).trim(), payerName: (r["payer_name"] as string | null) ?? null,
  occurredOn: r["occurred_on"] ? iso(r["occurred_on"]).slice(0, 10) : null, expectedAmount: num(r["expected_amount"]), status: r["status"] as PaymentRow["status"],
  proofDocumentId: (r["proof_document_id"] as string | null) ?? null, declaredAt: iso(r["declared_at"]), confirmedAmount: numOrNull(r["confirmed_amount"]),
  verificationMethod: (r["verification_method"] as VerificationMethod | null) ?? null, confirmedAt: isoOrNull(r["confirmed_at"]), confirmationNote: (r["confirmation_note"] as string | null) ?? null,
  rejectedAt: isoOrNull(r["rejected_at"]), rejectionReason: (r["rejection_reason"] as string | null) ?? null,
});

export interface HandoffRow { id: string; opportunityId: string; quoteVersionId: string; status: "draft" | "validated" | "superseded" | "withdrawn"; contractVersion: string; dossier: unknown; dossierHash: string; preparedByKind: "agent" | "human"; validatedAt: string | null; createdAt: string }
export interface DocumentRow { id: string; kind: string; filename: string; mime: string; sizeBytes: number; sha256: string; createdAt: string }
export interface NoteRow { id: string; kind: string; body: string; quoteVersionId: string | null; requestedDiscountBps: number | null; requestedAmount: number | null; humanAuthor: boolean; createdAt: string }
export interface PipelineRow extends OpportunityRow { companyName: string; total: number | null; confirmedPaid: number; quoteNumber: string | null }

export class SalesRepository {
  constructor(protected readonly db: SqlClient) {}

  // ---------- configuration (lecture) ----------
  async currencies(): Promise<Currency[]> {
    return (await this.db.query<Row>("select code, name, symbol, minor_units, active from agency.sales_currencies order by code")).rows
      .map((r) => ({ code: (r["code"] as string).trim(), name: r["name"] as string, symbol: r["symbol"] as string, minorUnits: num(r["minor_units"]), active: r["active"] as boolean }));
  }
  async settings(): Promise<SalesSettings> {
    const r = (await this.db.query<Row>("select * from agency.sales_settings")).rows[0]!;
    return {
      defaultCurrency: (r["default_currency"] as string).trim(), minDepositBps: num(r["min_deposit_bps"]), defaultDepositBps: num(r["default_deposit_bps"]), quoteValidityDays: num(r["quote_validity_days"]),
      agentMaxDiscountBps: num(r["agent_max_discount_bps"]), defaultDeliveryDays: numOrNull(r["default_delivery_days"]), balanceTerms: r["balance_terms"] as string,
      particularConditions: (r["particular_conditions"] as string | null) ?? null, requireDistinctConfirmer: r["require_distinct_confirmer"] as boolean,
    };
  }
  async catalog(): Promise<PriceItem[]> {
    const items = (await this.db.query<Row>("select * from agency.sales_price_items order by kind, code")).rows;
    const prices = (await this.db.query<Row>("select item_id, currency, unit_amount from agency.sales_prices")).rows;
    return items.map((r) => ({
      id: r["id"] as string, code: r["code"] as string, label: r["label"] as string, kind: r["kind"] as PriceItem["kind"], billing: r["billing"] as PriceItem["billing"], unit: r["unit"] as string,
      projectTypes: r["project_types"] as PriceItem["projectTypes"], includedPages: numOrNull(r["included_pages"]), minQty: num(r["min_qty"]), maxQty: num(r["max_qty"]),
      description: (r["description"] as string | null) ?? null, active: r["active"] as boolean,
      prices: Object.fromEntries(prices.filter((p) => p["item_id"] === r["id"]).map((p) => [(p["currency"] as string).trim(), num(p["unit_amount"])])),
    }));
  }
  async discounts(): Promise<Discount[]> {
    return (await this.db.query<Row>("select * from agency.sales_discounts order by code")).rows.map((r) => ({
      code: r["code"] as string, label: r["label"] as string, percentBps: num(r["percent_bps"]), agentApplicable: r["agent_applicable"] as boolean, active: r["active"] as boolean, description: (r["description"] as string | null) ?? null,
    }));
  }
  async paymentMethods(): Promise<PaymentMethod[]> {
    return (await this.db.query<Row>("select * from agency.sales_payment_methods order by code")).rows.map((r) => ({
      code: r["code"] as string, label: r["label"] as string, kind: r["kind"] as PaymentMethod["kind"], instructions: (r["instructions"] as string | null) ?? null, active: r["active"] as boolean,
    }));
  }

  // ---------- prospects et opportunités ----------
  /** Prospects « intéressés » (statut d'approche) sans opportunité active, hors liste de suppression. */
  async interestedWithoutOpportunity(limit: number): Promise<{ businessId: string; name: string }[]> {
    return (await this.db.query<Row>(
      `select b.id, b.name from agency.outreach_prospects p join agency.businesses b on b.id = p.business_id
       where p.status = 'interested' and not agency.is_suppressed(b.id)
         and not exists (select 1 from agency.sales_opportunities o where o.business_id = b.id and o.status not in ('sale_done', 'lost', 'cancelled'))
       order by p.status_changed_at, b.id limit $1`, [limit])).rows.map((r) => ({ businessId: r["id"] as string, name: r["name"] as string }));
  }
  async outreachStatus(businessId: string): Promise<string | null> {
    return (await this.db.query<{ status: string }>("select status from agency.outreach_prospects where business_id = $1", [businessId])).rows[0]?.status ?? null;
  }
  async isSuppressed(businessId: string): Promise<boolean> {
    return (await this.db.query<{ s: boolean }>("select agency.is_suppressed($1::uuid) as s", [businessId])).rows[0]!.s;
  }
  async prospectRecord(businessId: string): Promise<ProspectRecord | null> {
    if (!UUID.test(businessId)) return null;
    const b = (await this.db.query<Row>("select name, sector, sector_confidence, phone_e164 from agency.businesses where id = $1", [businessId])).rows[0];
    if (!b) return null;
    const contacts = (await this.db.query<Row>("select channel, value, opted_out_at from agency.contacts where business_id = $1 order by created_at, id", [businessId])).rows;
    return {
      name: b["name"] as string, sector: (b["sector"] as string | null) ?? null, sectorConfidence: numOrNull(b["sector_confidence"]), phone: (b["phone_e164"] as string | null) ?? null,
      contacts: contacts.map((c) => ({ channel: c["channel"] as string, value: c["value"] as string, optedOut: c["opted_out_at"] !== null })),
    };
  }
  async activeOpportunity(businessId: string): Promise<OpportunityRow | null> {
    const r = (await this.db.query<Row>("select * from agency.sales_opportunities where business_id = $1 and status not in ('sale_done', 'lost', 'cancelled')", [businessId])).rows[0];
    return r ? mapOpp(r) : null;
  }
  async opportunity(id: string): Promise<OpportunityRow | null> {
    if (!UUID.test(id)) return null;
    const r = (await this.db.query<Row>("select * from agency.sales_opportunities where id = $1", [id])).rows[0];
    return r ? mapOpp(r) : null;
  }
  async opportunitiesForBusiness(businessId: string): Promise<OpportunityRow[]> {
    return (await this.db.query<Row>("select * from agency.sales_opportunities where business_id = $1 order by created_at desc", [businessId])).rows.map(mapOpp);
  }
  async pipeline(): Promise<PipelineRow[]> {
    return (await this.db.query<Row>(
      `select o.*, b.name as company_name,
              (select v.total from agency.sales_quote_versions v join agency.sales_quotes q on q.id = v.quote_id
                where q.opportunity_id = o.id and v.status not in ('superseded', 'withdrawn', 'refused') order by v.version desc limit 1) as total,
              agency.sales_confirmed_paid(o.id) as paid,
              (select q.number from agency.sales_quotes q where q.opportunity_id = o.id) as quote_number
       from agency.sales_opportunities o join agency.businesses b on b.id = o.business_id order by o.status_changed_at desc, o.id`)).rows
      .map((r) => ({ ...mapOpp(r), companyName: r["company_name"] as string, total: numOrNull(r["total"]), confirmedPaid: num(r["paid"]), quoteNumber: (r["quote_number"] as string | null) ?? null }));
  }

  /** Ouvre une opportunité pour un prospect « intéressé ». La base refuse tout autre cas (statut d'approche, liste de suppression, doublon actif). */
  async openOpportunity(businessId: string): Promise<OpportunityRow> {
    const s = await this.settings();
    const r = (await this.db.query<Row>(
      "insert into agency.sales_opportunities (business_id, currency, deposit_bps) values ($1, $2, $3) returning *", [businessId, s.defaultCurrency, s.defaultDepositBps])).rows[0]!;
    return mapOpp(r);
  }
  /** Statuts « agent » seulement (la base refuse les autres) ; la base vérifie aussi la transition. */
  async setStatus(id: string, to: SalesStatus, extra: { lostReason?: string; cancelReason?: string } = {}): Promise<void> {
    // seules les colonnes réellement modifiées figurent dans la requête (l'agent n'a le droit de modifier que le statut)
    const sets = ["status = $2"];
    const params: unknown[] = [id, to];
    if (extra.lostReason !== undefined) { params.push(extra.lostReason); sets.push(`lost_reason = $${params.length}`); }
    if (extra.cancelReason !== undefined) { params.push(extra.cancelReason); sets.push(`cancel_reason = $${params.length}`); }
    await this.db.query(`update agency.sales_opportunities set ${sets.join(", ")} where id = $1`, params);
  }

  // ---------- qualification ----------
  async requirements(oppId: string, opts: { history?: boolean } = {}): Promise<Requirement[]> {
    return (await this.db.query<Row>(
      `select * from agency.sales_requirements where opportunity_id = $1 ${opts.history ? "" : "and current"} order by field, created_at desc, id`, [oppId])).rows.map(mapReq);
  }
  async writeEntries(oppId: string, entries: readonly Entry[]): Promise<number> {
    let n = 0;
    for (const e of entries) {
      await this.db.query(
        `insert into agency.sales_requirements (opportunity_id, field, value, status, source_kind, source_ref, note) values ($1, $2, $3::jsonb, $4, $5, $6, $7)`,
        [oppId, e.field, e.value === null ? null : JSON.stringify(e.value), e.status, e.sourceKind, e.sourceRef, e.note]);
      n++;
    }
    return n;
  }

  // ---------- devis ----------
  async quoteFor(oppId: string): Promise<{ id: string; number: string; currency: string } | null> {
    const r = (await this.db.query<Row>("select id, number, currency from agency.sales_quotes where opportunity_id = $1", [oppId])).rows[0];
    return r ? { id: r["id"] as string, number: r["number"] as string, currency: (r["currency"] as string).trim() } : null;
  }
  async ensureQuote(oppId: string): Promise<{ id: string; number: string }> {
    const existing = await this.quoteFor(oppId);
    if (existing) return existing;
    const r = (await this.db.query<Row>("insert into agency.sales_quotes (opportunity_id, number, currency) values ($1, 'x', 'GNF') returning id, number", [oppId])).rows[0]!;
    return { id: r["id"] as string, number: r["number"] as string };
  }
  async version(id: string): Promise<(QuoteVersion & { opportunityId: string }) | null> {
    if (!UUID.test(id)) return null;
    const r = (await this.db.query<Row>(`${VERSION_SQL} where v.id = $1`, [id])).rows[0];
    if (!r) return null;
    const lines = (await this.db.query<Row>("select * from agency.sales_quote_lines where version_id = $1 order by position", [id])).rows.map(mapLine);
    return mapVersion(r, lines);
  }
  async versions(oppId: string): Promise<QuoteVersion[]> {
    const rows = (await this.db.query<Row>(`${VERSION_SQL} where q.opportunity_id = $1 order by v.version desc`, [oppId])).rows;
    const out: QuoteVersion[] = [];
    for (const r of rows) {
      const lines = (await this.db.query<Row>("select * from agency.sales_quote_lines where version_id = $1 order by position", [r["id"]])).rows.map(mapLine);
      out.push(mapVersion(r, lines));
    }
    return out;
  }
  async versionBySource(quoteId: string, sourceHash: string): Promise<string | null> {
    return (await this.db.query<{ id: string }>(
      "select id from agency.sales_quote_versions where quote_id = $1 and source_hash = $2 and status in ('draft', 'validated', 'sent_manually', 'accepted')", [quoteId, sourceHash])).rows[0]?.id ?? null;
  }
  /** Crée un brouillon complet (version + lignes) en une transaction. Les prix des lignes doivent égaler le catalogue (sinon la base refuse). */
  async createDraft(i: {
    quoteId: string; sourceHash: string;
    content: { projectDescription: string; validUntil: string; paymentTerms: string; deliveryDays: number | null; particularConditions: string | null; client: ClientSnapshot; requirementsSnapshot: Record<string, unknown> };
    lines: readonly QuoteLine[];
  }): Promise<string> {
    return this.db.transaction(async (tx) => {
      const c = i.content;
      const v = (await tx.query<{ id: string }>(
        `insert into agency.sales_quote_versions (quote_id, version, currency, deposit_bps, project_description, valid_until, payment_terms, delivery_days, particular_conditions, client,
           requirements_snapshot, source_hash, generator_version, created_by_kind)
         values ($1, 1, 'GNF', 5000, $2, $3::date, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, 'agent') returning id`,
        [i.quoteId, c.projectDescription, c.validUntil, c.paymentTerms, c.deliveryDays, c.particularConditions, JSON.stringify(c.client), JSON.stringify(c.requirementsSnapshot), i.sourceHash, QUOTE_GENERATOR_VERSION])).rows[0]!;
      for (const l of i.lines) await insertLine(tx, v.id, l);
      return v.id;
    });
  }

  // ---------- négociation, points bloquants, transfert ----------
  async notes(oppId: string): Promise<NoteRow[]> {
    return (await this.db.query<Row>("select * from agency.sales_negotiation_notes where opportunity_id = $1 order by created_at, id", [oppId])).rows.map((r) => ({
      id: r["id"] as string, kind: r["kind"] as string, body: r["body"] as string, quoteVersionId: (r["quote_version_id"] as string | null) ?? null, requestedDiscountBps: numOrNull(r["requested_discount_bps"]),
      requestedAmount: numOrNull(r["requested_amount"]), humanAuthor: r["recorded_by"] !== null, createdAt: iso(r["created_at"]),
    }));
  }
  async addAgentNote(oppId: string, body: string, versionId: string | null = null): Promise<void> {
    await this.db.query("insert into agency.sales_negotiation_notes (opportunity_id, quote_version_id, kind, body) values ($1, $2, 'agent_note', $3)", [oppId, versionId, body]);
  }
  async blockers(oppId: string): Promise<BlockerRow[]> {
    return (await this.db.query<Row>("select * from agency.sales_blockers where opportunity_id = $1 order by opened_at, id", [oppId])).rows.map((r) => ({
      id: r["id"] as string, label: r["label"] as string, detail: (r["detail"] as string | null) ?? null, status: r["status"] as BlockerRow["status"], openedByKind: r["opened_by_kind"] as BlockerRow["openedByKind"],
      sourceKey: (r["source_key"] as string | null) ?? null, openedAt: iso(r["opened_at"]), resolvedAt: isoOrNull(r["resolved_at"]), resolutionNote: (r["resolution_note"] as string | null) ?? null,
    }));
  }
  /** Ouvre un point bloquant (une seule fois par clé tant qu'il est ouvert : idempotent). */
  async openBlocker(oppId: string, label: string, detail: string | null, sourceKey: string | null): Promise<boolean> {
    const r = await this.db.query("insert into agency.sales_blockers (opportunity_id, label, detail, source_key) values ($1, $2, $3, $4) on conflict (opportunity_id, source_key) where source_key is not null and status = 'open' do nothing returning id", [oppId, label, detail, sourceKey]);
    return r.rows.length > 0;
  }
  async handoffs(oppId: string): Promise<HandoffRow[]> {
    return (await this.db.query<Row>("select * from agency.sales_handoffs where opportunity_id = $1 order by created_at desc, id", [oppId])).rows.map((r) => ({
      id: r["id"] as string, opportunityId: r["opportunity_id"] as string, quoteVersionId: r["quote_version_id"] as string, status: r["status"] as HandoffRow["status"], contractVersion: r["contract_version"] as string,
      dossier: r["dossier"], dossierHash: (r["dossier_hash"] as string).trim(), preparedByKind: r["prepared_by_kind"] as HandoffRow["preparedByKind"], validatedAt: isoOrNull(r["validated_at"]), createdAt: iso(r["created_at"]),
    }));
  }
  async handoffBySource(oppId: string, sourceHash: string): Promise<string | null> {
    return (await this.db.query<{ id: string }>("select id from agency.sales_handoffs where opportunity_id = $1 and source_hash = $2 and status <> 'withdrawn'", [oppId, sourceHash])).rows[0]?.id ?? null;
  }
  async saveHandoff(i: { opportunityId: string; versionId: string; contract: string; dossier: unknown; hash: string; sourceHash: string }): Promise<string> {
    return (await this.db.query<{ id: string }>(
      "insert into agency.sales_handoffs (opportunity_id, quote_version_id, contract_version, dossier, dossier_hash, source_hash, prepared_by_kind) values ($1, $2, $3, $4::jsonb, $5, $6, 'agent') returning id",
      [i.opportunityId, i.versionId, i.contract, JSON.stringify(i.dossier), i.hash, i.sourceHash])).rows[0]!.id;
  }

  // ---------- paiements, décisions, documents, historique (lecture) ----------
  async payments(oppId: string): Promise<PaymentRow[]> {
    return (await this.db.query<Row>("select * from agency.sales_payments where opportunity_id = $1 order by declared_at, id", [oppId])).rows.map(mapPayment);
  }
  async decisions(oppId: string): Promise<DecisionRow[]> {
    return (await this.db.query<Row>("select * from agency.sales_quote_decisions where opportunity_id = $1 order by created_at, id", [oppId])).rows.map((r) => ({
      id: r["id"] as string, versionId: r["version_id"] as string, decision: r["decision"] as DecisionRow["decision"], decidedByName: r["decided_by_name"] as string, channel: r["channel"] as string,
      evidence: r["evidence"] as string, contentHash: (r["content_hash"] as string).trim(), occurredAt: iso(r["occurred_at"]),
    }));
  }
  async documents(oppId: string): Promise<DocumentRow[]> {
    return (await this.db.query<Row>("select id, kind, filename, mime, size_bytes, sha256, created_at from agency.sales_documents where opportunity_id = $1 order by created_at, id", [oppId])).rows.map((r) => ({
      id: r["id"] as string, kind: r["kind"] as string, filename: r["filename"] as string, mime: r["mime"] as string, sizeBytes: num(r["size_bytes"]), sha256: (r["sha256"] as string).trim(), createdAt: iso(r["created_at"]),
    }));
  }
  /** Lecture d'une pièce jointe (téléchargement). Lecture seule : l'agent ne dépose aucun document. */
  async document(id: string): Promise<{ filename: string; mime: string; bytes: Buffer } | null> {
    if (!UUID.test(id)) return null;
    const r = (await this.db.query<Row>("select filename, mime, content from agency.sales_documents where id = $1", [id])).rows[0];
    return r ? { filename: r["filename"] as string, mime: r["mime"] as string, bytes: Buffer.from(r["content"] as Uint8Array) } : null;
  }
  async events(oppId: string): Promise<EventRow[]> {
    return (await this.db.query<Row>("select * from agency.sales_events where opportunity_id = $1 order by id", [oppId])).rows.map((r) => ({
      id: num(r["id"]), entity: r["entity"] as string, action: r["action"] as string, actorKind: r["actor_kind"] as EventRow["actorKind"], actor: r["actor"] as string, data: (r["data"] as Record<string, unknown>) ?? {}, createdAt: iso(r["created_at"]),
    }));
  }
  /** Consigne un événement (l'auteur est déduit de la connexion par la base, jamais fourni). */
  async log(oppId: string | null, entity: string, entityId: string | null, action: string, data: Record<string, unknown> = {}): Promise<void> {
    await this.db.query("select agency.sales_log($1::uuid, $2, $3::uuid, $4, $5::jsonb)", [oppId, entity, entityId, action, JSON.stringify(data)]);
  }
  async eventExists(entity: string, entityId: string, action: string): Promise<boolean> {
    return (await this.db.query("select 1 from agency.sales_events where entity = $1 and entity_id = $2 and action = $3 limit 1", [entity, entityId, action])).rows.length > 0;
  }
  /** Versions envoyées dont la date d'expiration approche ou est passée (suivi des échéances). */
  async quoteDeadlines(withinDays: number): Promise<{ opportunityId: string; versionId: string; number: string; validUntil: string; expired: boolean }[]> {
    return (await this.db.query<Row>(
      `select q.opportunity_id, v.id, q.number, to_char(v.valid_until, 'YYYY-MM-DD') as valid_until, v.valid_until < current_date as expired
       from agency.sales_quote_versions v join agency.sales_quotes q on q.id = v.quote_id
       where v.status in ('validated', 'sent_manually') and v.valid_until <= current_date + $1::int order by v.valid_until, v.id`, [withinDays])).rows
      .map((r) => ({ opportunityId: r["opportunity_id"] as string, versionId: r["id"] as string, number: r["number"] as string, validUntil: r["valid_until"] as string, expired: r["expired"] as boolean }));
  }

  /** Indicateurs du tableau de bord. Les montants sont par DEVISE (jamais additionnés entre devises) et les encaissements ne viennent que des paiements CONFIRMÉS. */
  async dashboard(): Promise<DashboardStats> {
    const count = async (sql: string) => num((await this.db.query<{ n: number }>(sql)).rows[0]!.n);
    const byCur = async (sql: string) => Object.fromEntries((await this.db.query<Row>(sql)).rows.map((r) => [(r["c"] as string).trim(), num(r["v"])])) as Record<string, number>;
    return {
      interestedProspects: await count("select count(*)::int n from agency.outreach_prospects where status = 'interested'"),
      interestedWithoutOpportunity: await count(`select count(*)::int n from agency.outreach_prospects p where p.status = 'interested' and not exists (select 1 from agency.sales_opportunities o where o.business_id = p.business_id and o.status not in ('sale_done', 'lost', 'cancelled'))`),
      opportunitiesInProgress: await count("select count(*)::int n from agency.sales_opportunities where status not in ('sale_done', 'lost', 'cancelled')"),
      proposalsPrepared: await count("select count(*)::int n from agency.sales_quote_versions where status = 'draft'"),
      quotesAwaiting: await count("select count(*)::int n from agency.sales_quote_versions where status in ('validated', 'sent_manually')"),
      quotesAccepted: await count("select count(*)::int n from agency.sales_quote_versions where status = 'accepted'"),
      salesWon: await count("select count(*)::int n from agency.sales_opportunities where accepted_quote_version_id is not null and status <> 'cancelled'"),
      salesLost: await count("select count(*)::int n from agency.sales_opportunities where status = 'lost'"),
      opportunityAmount: await byCur(`select o.currency as c, coalesce(sum(v.total), 0) as v from agency.sales_opportunities o
        join lateral (select total from agency.sales_quote_versions x join agency.sales_quotes q on q.id = x.quote_id where q.opportunity_id = o.id and x.status not in ('superseded', 'withdrawn', 'refused') order by x.version desc limit 1) v on true
        where o.status not in ('sale_done', 'lost', 'cancelled') group by o.currency`),
      depositsExpected: await byCur(`select o.currency as c, coalesce(sum(greatest(agency.sales_deposit_required(o.id) - agency.sales_confirmed_paid(o.id), 0)), 0) as v from agency.sales_opportunities o
        where o.status in ('deposit_expected', 'deposit_partial') group by o.currency`),
      depositsConfirmed: await byCur("select o.currency as c, coalesce(sum(p.confirmed_amount), 0) as v from agency.sales_payments p join agency.sales_opportunities o on o.id = p.opportunity_id where p.status = 'confirmed' and p.kind = 'deposit' group by o.currency"),
      balancesRemaining: await byCur(`select o.currency as c, coalesce(sum(agency.sales_accepted_total(o.id) - agency.sales_confirmed_paid(o.id)), 0) as v from agency.sales_opportunities o
        where o.accepted_quote_version_id is not null and o.status not in ('lost', 'cancelled', 'sale_done', 'accepted', 'deposit_expected', 'deposit_partial') group by o.currency`),
      revenueConfirmed: await byCur("select o.currency as c, coalesce(sum(p.confirmed_amount), 0) as v from agency.sales_payments p join agency.sales_opportunities o on o.id = p.opportunity_id where p.status = 'confirmed' group by o.currency"),
    };
  }
}

export interface DashboardStats {
  interestedProspects: number; interestedWithoutOpportunity: number; opportunitiesInProgress: number; proposalsPrepared: number; quotesAwaiting: number; quotesAccepted: number;
  salesWon: number; salesLost: number;
  opportunityAmount: Record<string, number>; depositsExpected: Record<string, number>; depositsConfirmed: Record<string, number>; balancesRemaining: Record<string, number>; revenueConfirmed: Record<string, number>;
}

async function insertLine(tx: SqlClient, versionId: string, l: QuoteLine): Promise<void> {
  await tx.query(
    `insert into agency.sales_quote_lines (version_id, position, kind, item_code, label, description, quantity, unit_amount, billing, line_total, catalog_item_id, discount_code, discount_bps, price_overridden, override_reason, from_requirement)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [versionId, l.position, l.kind, l.itemCode, l.label, l.description, l.quantity, l.unitAmount, l.billing, l.lineTotal, l.catalogItemId, l.discountCode, l.discountBps, l.priceOverridden, l.overrideReason, l.fromRequirement]);
}

/** Actes HUMAINS. Chaque méthode suppose une connexion `app_admin` avec l'identité d'un humain déclaré : sinon la base refuse. */
export class SalesAdminRepository extends SalesRepository {
  constructor(db: SqlClient, readonly adminId: string) { super(db); }

  // ----- configuration -----
  async upsertCurrency(c: { code: string; name: string; symbol: string; minorUnits: number; active: boolean }): Promise<void> {
    await this.db.query(
      "insert into agency.sales_currencies (code, name, symbol, minor_units, active) values ($1, $2, $3, $4, $5) on conflict (code) do update set name = $2, symbol = $3, active = $5", [c.code, c.name, c.symbol, c.minorUnits, c.active]);
  }
  async upsertPaymentMethod(m: { code: string; label: string; kind: PaymentMethod["kind"]; instructions: string | null; active: boolean }): Promise<void> {
    await this.db.query(
      "insert into agency.sales_payment_methods (code, label, kind, instructions, active) values ($1, $2, $3, $4, $5) on conflict (code) do update set label = $2, kind = $3, instructions = $4, active = $5", [m.code, m.label, m.kind, m.instructions, m.active]);
  }
  async updateSettings(s: Partial<SalesSettings>): Promise<void> {
    const cur = await this.settings();
    const n = { ...cur, ...s };
    await this.db.query(
      `update agency.sales_settings set default_currency = $1, min_deposit_bps = $2, default_deposit_bps = $3, quote_validity_days = $4, agent_max_discount_bps = $5, default_delivery_days = $6,
         balance_terms = $7, particular_conditions = $8, require_distinct_confirmer = $9`,
      [n.defaultCurrency, n.minDepositBps, n.defaultDepositBps, n.quoteValidityDays, n.agentMaxDiscountBps, n.defaultDeliveryDays, n.balanceTerms, n.particularConditions, n.requireDistinctConfirmer]);
  }
  async upsertPriceItem(i: Omit<PriceItem, "id" | "prices"> & { id?: string }): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `insert into agency.sales_price_items (code, label, kind, billing, unit, project_types, included_pages, min_qty, max_qty, description, active)
       values ($1, $2, $3, $4, $5, $6::text[], $7, $8, $9, $10, $11)
       on conflict (code) do update set label = $2, kind = $3, billing = $4, unit = $5, project_types = $6::text[], included_pages = $7, min_qty = $8, max_qty = $9, description = $10, active = $11
       returning id`, [i.code, i.label, i.kind, i.billing, i.unit, i.projectTypes, i.includedPages, i.minQty, i.maxQty, i.description, i.active]);
    return r.rows[0]!.id;
  }
  async setPrice(itemId: string, currency: string, unitAmount: number): Promise<void> {
    await this.db.query("insert into agency.sales_prices (item_id, currency, unit_amount) values ($1, $2, $3) on conflict (item_id, currency) do update set unit_amount = $3", [itemId, currency, unitAmount]);
  }
  async upsertDiscount(d: Omit<Discount, "description"> & { description?: string | null }): Promise<void> {
    await this.db.query(
      "insert into agency.sales_discounts (code, label, percent_bps, agent_applicable, active, description) values ($1, $2, $3, $4, $5, $6) on conflict (code) do update set label = $2, percent_bps = $3, agent_applicable = $4, active = $5, description = $6",
      [d.code, d.label, d.percentBps, d.agentApplicable, d.active, d.description ?? null]);
  }

  // ----- opportunité -----
  async openWith(businessId: string, o: { currency: string; depositBps: number }): Promise<OpportunityRow> {
    return mapOpp((await this.db.query<Row>("insert into agency.sales_opportunities (business_id, currency, deposit_bps) values ($1, $2, $3) returning *", [businessId, o.currency, o.depositBps])).rows[0]!);
  }
  async changeTerms(id: string, o: { currency?: string; depositBps?: number }): Promise<void> {
    await this.db.query("update agency.sales_opportunities set currency = coalesce($2, currency), deposit_bps = coalesce($3, deposit_bps) where id = $1", [id, o.currency ?? null, o.depositBps ?? null]);
  }
  /** Les actes de statut humains. La base vérifie la matrice ET les conditions (acceptation, paiements confirmés, transfert validé…). */
  async transition(id: string, to: SalesStatus, extra: { lostReason?: string; cancelReason?: string } = {}): Promise<void> {
    await this.setStatus(id, to, extra);
  }

  // ----- qualification confirmée par un humain -----
  async confirm(oppId: string, e: { field: Entry["field"]; value: unknown; sourceKind: "client_statement" | "human_entry"; sourceRef: string | null; note: string | null }): Promise<void> {
    await this.writeEntries(oppId, [{ field: e.field, status: "confirmed", value: e.value, sourceKind: e.sourceKind, sourceRef: e.sourceRef, note: e.note }]);
  }
  async markUnknown(oppId: string, field: Entry["field"]): Promise<void> {
    await this.writeEntries(oppId, [{ field, status: "unknown", value: null, sourceKind: "human_entry", sourceRef: null, note: "Information retirée par un humain." }]);
  }

  // ----- devis -----
  /** Nouvelle version (copie de la version `from` en brouillon). Le statut de l'opportunité doit être « proposition à préparer ». */
  async reviseVersion(fromVersionId: string): Promise<string> {
    const src = await this.version(fromVersionId);
    if (!src) throw new Error("Version introuvable.");
    return this.db.transaction(async (tx) => {
      const v = (await tx.query<{ id: string }>(
        `insert into agency.sales_quote_versions (quote_id, version, currency, deposit_bps, project_description, valid_until, payment_terms, delivery_days, particular_conditions, client, requirements_snapshot, source_hash, generator_version, created_by_kind)
         values ($1, 1, 'GNF', 5000, $2, $3::date, $4, $5, $6, $7::jsonb, $8::jsonb, $9, 'manual', 'human') returning id`,
        [src.quoteId, src.projectDescription, src.validUntil >= new Date().toISOString().slice(0, 10) ? src.validUntil : new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10), src.paymentTerms, src.deliveryDays,
         src.particularConditions, JSON.stringify(src.client), JSON.stringify(src.requirementsSnapshot), `revision-${src.version}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`])).rows[0]!;
      for (const l of src.lines) await insertLine(tx, v.id, l);
      return v.id;
    });
  }
  async editDraftTexts(versionId: string, t: { projectDescription?: string; paymentTerms?: string; validUntil?: string; deliveryDays?: number | null; particularConditions?: string | null }): Promise<void> {
    await this.db.query(
      `update agency.sales_quote_versions set project_description = coalesce($2, project_description), payment_terms = coalesce($3, payment_terms), valid_until = coalesce($4::date, valid_until),
         delivery_days = case when $5::boolean then $6 else delivery_days end, particular_conditions = case when $7::boolean then $8 else particular_conditions end where id = $1`,
      [versionId, t.projectDescription ?? null, t.paymentTerms ?? null, t.validUntil ?? null, t.deliveryDays !== undefined, t.deliveryDays ?? null, t.particularConditions !== undefined, t.particularConditions ?? null]);
  }
  async addLine(versionId: string, l: Omit<QuoteLine, "position" | "lineTotal"> & { position?: number }): Promise<void> {
    const pos = l.position ?? num((await this.db.query<{ n: number }>("select coalesce(max(position), 0) + 1 as n from agency.sales_quote_lines where version_id = $1", [versionId])).rows[0]!.n);
    await insertLine(this.db, versionId, { ...l, position: pos, lineTotal: l.kind === "item" ? l.quantity * l.unitAmount : l.unitAmount });
  }
  async removeLine(versionId: string, position: number): Promise<void> {
    await this.db.query("delete from agency.sales_quote_lines where version_id = $1 and position = $2", [versionId, position]);
  }
  /** Valide une version : l'empreinte est calculée sur le contenu EXACT lu en base ; la base recontrôle prix, remises et textes. */
  async validateVersion(versionId: string): Promise<string> {
    const v = await this.version(versionId);
    if (!v) throw new Error("Version introuvable.");
    const hash = hashContent({ ...v, validUntil: v.validUntil });
    await this.db.query("update agency.sales_quote_versions set status = 'validated', content_hash = $2, validated_by = $3 where id = $1", [versionId, hash, this.adminId]);
    return hash;
  }
  async withdrawVersion(versionId: string): Promise<void> {
    await this.db.query("update agency.sales_quote_versions set status = 'withdrawn' where id = $1", [versionId]);
  }
  /** « Envoyé manuellement » : déclaration d'un humain qui a envoyé le devis lui-même. La plateforme n'envoie jamais rien. */
  async markQuoteSent(versionId: string): Promise<void> {
    await this.db.query("update agency.sales_quote_versions set status = 'sent_manually', sent_by = $2 where id = $1", [versionId, this.adminId]);
  }
  async recordDecision(i: { versionId: string; decision: "accepted" | "refused"; decidedByName: string; channel: string; evidence: string; occurredAt?: string }): Promise<void> {
    const v = await this.version(i.versionId);
    if (!v) throw new Error("Version introuvable.");
    await this.db.query(
      `insert into agency.sales_quote_decisions (version_id, opportunity_id, decision, decided_by_name, channel, evidence, content_hash, occurred_at, recorded_by)
       values ($1, $2, $3, $4, $5, $6, $7, coalesce($8::timestamptz, now()), $9)`,
      [i.versionId, v.opportunityId, i.decision, i.decidedByName, i.channel, i.evidence, v.contentHash, i.occurredAt ?? null, this.adminId]);
  }

  // ----- négociation, points bloquants -----
  async addNote(oppId: string, n: { kind: string; body: string; versionId?: string | null; requestedDiscountBps?: number | null; requestedAmount?: number | null }): Promise<void> {
    await this.db.query(
      "insert into agency.sales_negotiation_notes (opportunity_id, quote_version_id, kind, body, requested_discount_bps, requested_amount) values ($1, $2, $3, $4, $5, $6)",
      [oppId, n.versionId ?? null, n.kind, n.body, n.requestedDiscountBps ?? null, n.requestedAmount ?? null]);
  }
  async addBlocker(oppId: string, label: string, detail: string | null): Promise<void> {
    await this.db.query("insert into agency.sales_blockers (opportunity_id, label, detail) values ($1, $2, $3)", [oppId, label, detail]);
  }
  async resolveBlocker(id: string, note: string): Promise<void> {
    await this.db.query("update agency.sales_blockers set status = 'resolved', resolved_by = $2, resolution_note = $3 where id = $1", [id, this.adminId, note]);
  }

  // ----- paiements : déclarer, joindre une preuve, confirmer, rejeter -----
  async addDocument(oppId: string, d: { kind: "payment_proof" | "quote_pdf" | "contract" | "other"; filename: string; mime: string; bytes: Buffer }): Promise<string> {
    const { createHash } = await import("node:crypto");
    return (await this.db.query<{ id: string }>(
      "insert into agency.sales_documents (opportunity_id, kind, filename, mime, size_bytes, sha256, content, uploaded_by) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id",
      [oppId, d.kind, d.filename, d.mime, d.bytes.length, createHash("sha256").update(d.bytes).digest("hex"), d.bytes, this.adminId])).rows[0]!.id;
  }
  async declarePayment(i: {
    opportunityId: string; versionId: string; kind: "deposit" | "balance"; methodCode: string; reference: string; amount: number; currency: string;
    payerName?: string | null; occurredOn?: string | null; proofDocumentId?: string | null;
  }): Promise<string> {
    return (await this.db.query<{ id: string }>(
      `insert into agency.sales_payments (opportunity_id, quote_version_id, kind, method_code, reference, amount, currency, payer_name, occurred_on, proof_document_id, declared_by, expected_amount)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10, $11, 0) returning id`,
      [i.opportunityId, i.versionId, i.kind, i.methodCode, i.reference.trim(), i.amount, i.currency, i.payerName ?? null, i.occurredOn ?? null, i.proofDocumentId ?? null, this.adminId])).rows[0]!.id;
  }
  async attachProof(paymentId: string, documentId: string): Promise<void> {
    await this.db.query("update agency.sales_payments set proof_document_id = $2 where id = $1", [paymentId, documentId]);
  }
  /** Confirmation HUMAINE d'un montant VÉRIFIÉ (relevé, reçu opérateur). C'est le seul chemin qui fait compter un paiement. */
  async confirmPayment(id: string, c: { confirmedAmount: number; verificationMethod: VerificationMethod; note?: string | null }): Promise<void> {
    await this.db.query("update agency.sales_payments set status = 'confirmed', confirmed_amount = $2, verification_method = $3, confirmation_note = $4, confirmed_by = $5 where id = $1",
      [id, c.confirmedAmount, c.verificationMethod, c.note ?? null, this.adminId]);
  }
  async rejectPayment(id: string, reason: string): Promise<void> {
    await this.db.query("update agency.sales_payments set status = 'rejected', rejection_reason = $2, rejected_by = $3 where id = $1", [id, reason, this.adminId]);
  }
  async paymentSummary(oppId: string) {
    const opp = await this.opportunity(oppId);
    if (!opp?.acceptedQuoteVersionId) return null;
    const v = await this.version(opp.acceptedQuoteVersionId);
    return v ? summarize(v.total, v.depositBps, await this.payments(oppId)) : null;
  }

  // ----- transfert -----
  async validateHandoff(id: string): Promise<void> {
    await this.db.query("update agency.sales_handoffs set status = 'validated', validated_by = $2 where id = $1", [id, this.adminId]);
  }
  async withdrawHandoff(id: string): Promise<void> {
    await this.db.query("update agency.sales_handoffs set status = 'withdrawn' where id = $1", [id]);
  }
}
