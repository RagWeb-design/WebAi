import type { AgentId } from "@/core/agent";
import { SalesRepository } from "@/agents/sales-manager/repository";
import { contentHash } from "@/agents/sales-manager/quotes";
import type { SqlClient } from "@/db/sql";
import { iso } from "./repository";
import type { ApprovalDecision, ApprovalType } from "./types";

type Row = Record<string, unknown>;
const S = (v: unknown): string => String(v ?? "").trim();

export interface ApprovalItem {
  key: string;
  type: ApprovalType | "payment" | "delivery" | "share";
  /** Décidable depuis le centre (sinon : lien vers le module qui porte l'acte). */
  actionable: boolean;
  objectId: string;
  version: string | null;
  agentId: AgentId;
  businessId: string | null;
  businessName: string | null;
  projectId: string | null;
  title: string;
  description: string;
  risks: string[];
  createdAt: string;
  link: string;
  /** Dernière décision consignée POUR CETTE VERSION (une décision d'une autre version ne compte plus). */
  decision: { decision: ApprovalDecision; reason: string | null; at: string } | null;
  /** Une décision existe mais pour une version antérieure : elle est invalidée, l'objet est de nouveau à décider. */
  staleDecision: boolean;
  amount?: { currency: string; value: number };
}

/**
 * File des décisions humaines : DÉRIVÉE des tables des modules (une seule source de vérité), jamais recopiée. Un objet disparaît de la file quand son module
 * l'a traité ; une modification de l'objet change sa version : la décision antérieure est signalée « invalidée ».
 */
export async function approvalQueue(db: SqlClient, opts: { includeAmounts: boolean }): Promise<ApprovalItem[]> {
  const items: ApprovalItem[] = [];
  const q = async (sql: string): Promise<Row[]> => (await db.query<Row>(sql)).rows;

  for (const r of await q(`select sb.id, sb.business_id, b.name, sb.version, sb.verdict, sb.partial, sb.completeness, sb.content_hash, sb.created_at from agency.site_builds sb join agency.businesses b on b.id = sb.business_id
      where sb.review_status = 'pending' and sb.version = (select max(version) from agency.site_builds x where x.business_id = sb.business_id) order by sb.created_at`)) {
    const risks: string[] = [];
    if (r["verdict"] === "passed_with_warnings") risks.push("La validation automatique a émis des avertissements.");
    if (r["verdict"] === "failed" || r["verdict"] === "partial") risks.push("Validation automatique non réussie : ne peut pas être validée, la génération doit être relancée.");
    if (r["partial"] === true || Number(r["completeness"]) < 100) risks.push(`Construite sur un dossier à ${Number(r["completeness"])} % de complétude.`);
    items.push(item({ type: "build_review", actionable: r["verdict"] === "passed" || r["verdict"] === "passed_with_warnings", id: S(r["id"]), version: S(r["content_hash"]), agentId: "website-builder", r, title: `Démonstration v${Number(r["version"])}`, description: "Revue humaine de la démonstration avant toute présentation ou partage.", risks, link: `/builder` }));
  }
  for (const r of await q(`select m.id, m.business_id, b.name, m.channel, m.kind, m.variant, m.body_hash, m.created_at, case when jsonb_typeof(m.checks -> 'warnings') = 'array' then jsonb_array_length(m.checks -> 'warnings') else 0 end warnings
      from agency.outreach_messages m join agency.businesses b on b.id = m.business_id where m.status = 'pending_validation' order by m.created_at`)) {
    const risks = Number(r["warnings"]) > 0 ? [`${Number(r["warnings"])} avertissement(s) de conformité à examiner.`] : [];
    risks.push("Aucun envoi automatique : un humain envoie lui-même le message validé.");
    items.push(item({ type: "outreach_message", actionable: true, id: S(r["id"]), version: S(r["body_hash"]), agentId: "outreach", r, title: `Message ${S(r["channel"])} (${S(r["kind"])}, ${S(r["variant"])})`, description: "Texte préparé par l'agent Outreach, à valider ou rejeter.", risks, link: `/outreach` }));
  }
  const sales = new SalesRepository(db);
  for (const r of await q(`select v.id, o.business_id, b.name, v.version, v.total, v.currency, v.created_at, q.number from agency.sales_quote_versions v join agency.sales_quotes q on q.id = v.quote_id join agency.sales_opportunities o on o.id = q.opportunity_id
      join agency.businesses b on b.id = o.business_id where v.status = 'draft' and v.total > 0 order by v.created_at`)) {
    const full = await sales.version(S(r["id"]));
    if (!full) continue;
    const it = item({ type: "quote_version", actionable: true, id: S(r["id"]), version: contentHash({ ...full, validUntil: full.validUntil }), agentId: "sales-manager", r, title: `Devis ${S(r["number"])} v${Number(r["version"])}`, description: "Version de devis à valider avant tout envoi par un humain.", risks: ["Le contenu validé est figé par empreinte ; toute modification ultérieure invalide la validation."], link: `/sales` });
    if (opts.includeAmounts) it.amount = { currency: S(r["currency"]), value: Number(r["total"]) };
    items.push(it);
  }
  for (const r of await q(`select h.id, o.business_id, b.name, h.dossier_hash, h.created_at from agency.sales_handoffs h join agency.sales_opportunities o on o.id = h.opportunity_id join agency.businesses b on b.id = o.business_id where h.status = 'draft' order by h.created_at`)) {
    items.push(item({ type: "handoff", actionable: true, id: S(r["id"]), version: S(r["dossier_hash"]), agentId: "sales-manager", r, title: "Dossier de transfert vers l'onboarding", description: "Le projet n'est ouvert qu'après validation humaine de ce dossier.", risks: ["Vérifiez que l'acompte est confirmé : le transfert est refusé sinon."], link: `/sales` }));
  }
  for (const r of await q(`select s.id, s.project_id, p.business_id, p.company_name name, s.version, s.content_hash, s.created_at from agency.onb_spec_versions s join agency.onb_projects p on p.id = s.project_id where s.status = 'draft' and p.status not in ('cancelled', 'delivered') order by s.created_at`)) {
    items.push(item({ type: "spec_version", actionable: true, id: S(r["id"]), version: S(r["content_hash"]), agentId: "client-onboarding", r, title: `Cahier des charges v${Number(r["version"])}`, description: "Le développement ne commence qu'après validation du cahier des charges.", risks: [], link: `/onboarding/${S(r["project_id"])}`, projectId: S(r["project_id"]) }));
  }
  for (const r of await q(`select pay.id, o.business_id, b.name, pay.kind, pay.amount, pay.currency, pay.declared_at created_at from agency.sales_payments pay join agency.sales_opportunities o on o.id = pay.opportunity_id join agency.businesses b on b.id = o.business_id where pay.status = 'declared' order by pay.declared_at`)) {
    const it = item({ type: "payment", actionable: false, id: S(r["id"]), version: null, agentId: "sales-manager", r, title: `Paiement déclaré (${S(r["kind"]) === "deposit" ? "acompte" : "solde"})`, description: "À vérifier sur le relevé puis à confirmer DANS Ventes : le centre de contrôle ne confirme aucun paiement.", risks: ["Aucun chiffre financier n'est compté avant la confirmation par un humain."], link: `/sales` });
    if (opts.includeAmounts) it.amount = { currency: S(r["currency"]), value: Number(r["amount"]) };
    items.push(it);
  }
  for (const r of await q(`select p.id, p.business_id, p.company_name name, p.reference, p.status, p.status_changed_at created_at from agency.onb_projects p where p.status in ('launch_ready', 'launched') order by p.status_changed_at`)) {
    items.push(item({ type: "delivery", actionable: false, id: S(r["id"]), version: null, agentId: "client-onboarding", r, title: `Livraison ${S(r["reference"])}`, description: "Procès-verbal et signatures de livraison dans le module Onboarding.", risks: ["La livraison est refusée tant que le solde n'est pas confirmé."], link: `/onboarding/${S(r["id"])}`, projectId: S(r["id"]) }));
  }
  for (const r of await q(`select sb.id, sb.business_id, b.name, sb.version, sb.reviewed_at created_at from agency.site_builds sb join agency.businesses b on b.id = sb.business_id where sb.review_status = 'validated'
      and sb.version = (select max(version) from agency.site_builds x where x.business_id = sb.business_id) and not exists (select 1 from agency.demo_shares s where s.site_build_id = sb.id) order by sb.reviewed_at limit 25`)) {
    items.push(item({ type: "share", actionable: false, id: S(r["id"]), version: null, agentId: "demo-publisher", r, title: `Partage de la démonstration v${Number(r["version"])}`, description: "Démonstration validée : l'autorisation de partage se donne dans le module Publisher.", risks: ["Un partage donne accès à un tiers : il reste une décision humaine explicite."], link: `/publisher` }));
  }

  // décisions consignées (dernière par objet)
  const ledger = await q("select distinct on (object_type, object_id) object_type, object_id, object_version, decision, reason, created_at from agency.cmd_approval_decisions order by object_type, object_id, created_at desc, id desc");
  const last = new Map(ledger.map((l) => [`${S(l["object_type"])}:${S(l["object_id"])}`, l]));
  for (const it of items) {
    const l = last.get(`${it.type}:${it.objectId}`);
    if (!l || !it.actionable) continue;
    const d = { decision: l["decision"] as ApprovalDecision, reason: (l["reason"] as string | null) ?? null, at: iso(l["created_at"]) ?? "" };
    if (S(l["object_version"]) === it.version) it.decision = d; else it.staleDecision = true;
  }
  return items;
}
function item(o: { type: ApprovalItem["type"]; actionable: boolean; id: string; version: string | null; agentId: AgentId; r: Row; title: string; description: string; risks: string[]; link: string; projectId?: string }): ApprovalItem {
  return { key: `${o.type}:${o.id}`, type: o.type, actionable: o.actionable, objectId: o.id, version: o.version, agentId: o.agentId, businessId: (o.r["business_id"] as string | null) ?? null, businessName: (o.r["name"] as string | null) ?? null,
    projectId: o.projectId ?? null, title: o.title, description: o.description, risks: o.risks, createdAt: iso(o.r["created_at"]) ?? "", link: o.link, decision: null, staleDecision: false };
}

/** Version et statut ACTUELS d'un objet décidable (pour refuser une décision sur une version périmée, et pour juger la validité d'une approbation passée). */
export async function currentVersion(db: SqlClient, type: ApprovalType, id: string): Promise<{ token: string; status: string; approvedToken: string | null; businessId: string | null } | null> {
  const one = async (sql: string): Promise<Row | undefined> => (await db.query<Row>(sql, [id])).rows[0];
  switch (type) {
    case "build_review": {
      const r = await one("select sb.content_hash, sb.review_status, sb.business_id, (sb.version = (select max(version) from agency.site_builds x where x.business_id = sb.business_id)) latest from agency.site_builds sb where sb.id = $1");
      return r ? { token: S(r["content_hash"]), status: r["latest"] === true ? S(r["review_status"]) : "superseded", approvedToken: S(r["content_hash"]), businessId: S(r["business_id"]) } : null;
    }
    case "outreach_message": {
      const r = await one("select body_hash, validated_body_hash, status, business_id from agency.outreach_messages where id = $1");
      return r ? { token: S(r["body_hash"]), status: S(r["status"]), approvedToken: r["validated_body_hash"] ? S(r["validated_body_hash"]) : null, businessId: S(r["business_id"]) } : null;
    }
    case "quote_version": {
      const v = await new SalesRepository(db).version(id);
      if (!v) return null;
      const r = await one("select v.status, v.content_hash, o.business_id from agency.sales_quote_versions v join agency.sales_quotes q on q.id = v.quote_id join agency.sales_opportunities o on o.id = q.opportunity_id where v.id = $1");
      return { token: contentHash({ ...v, validUntil: v.validUntil }), status: S(r?.["status"]), approvedToken: r?.["content_hash"] ? S(r["content_hash"]) : null, businessId: r ? S(r["business_id"]) : null };
    }
    case "handoff": {
      const r = await one("select h.status, h.dossier_hash, o.business_id from agency.sales_handoffs h join agency.sales_opportunities o on o.id = h.opportunity_id where h.id = $1");
      return r ? { token: S(r["dossier_hash"]), status: S(r["status"]), approvedToken: S(r["dossier_hash"]), businessId: S(r["business_id"]) } : null;
    }
    case "spec_version": {
      const r = await one("select s.status, s.content_hash, p.business_id from agency.onb_spec_versions s join agency.onb_projects p on p.id = s.project_id where s.id = $1");
      return r ? { token: S(r["content_hash"]), status: S(r["status"]), approvedToken: S(r["content_hash"]), businessId: S(r["business_id"]) } : null;
    }
  }
}

export interface DecisionRecord {
  id: string; type: ApprovalType; objectId: string; version: string; decision: ApprovalDecision; reason: string | null; decidedBy: string; decidedByName: string | null; role: string;
  executed: boolean; resultNote: string | null; at: string; stillValid: boolean | null; invalidReason: string | null;
}
/** Historique des décisions, avec la validité ACTUELLE de chaque approbation : valide seulement si l'objet est toujours validé ET porte encore la version approuvée. */
export async function approvalHistory(db: SqlClient, limit = 100, objectId?: string): Promise<DecisionRecord[]> {
  const { rows } = await db.query<Row>(
    `select d.*, m.display_name from agency.cmd_approval_decisions d left join agency.cmd_members m on m.user_id = d.decided_by
      where ($2::uuid is null or d.object_id = $2::uuid) order by d.created_at desc, d.id desc limit $1`, [limit, objectId ?? null]);
  const out: DecisionRecord[] = [];
  for (const r of rows) {
    const type = r["object_type"] as ApprovalType, decision = r["decision"] as ApprovalDecision;
    let stillValid: boolean | null = null, invalidReason: string | null = null;
    if (decision === "approved") {
      const cur = await currentVersion(db, type, S(r["object_id"]));
      if (!cur) { stillValid = false; invalidReason = "Objet introuvable."; }
      else {
        const validatedStatuses = ["validated", "sent_manually", "accepted"];
        if (!validatedStatuses.includes(cur.status)) { stillValid = false; invalidReason = cur.status === "superseded" ? "Une version plus récente existe." : `L'objet n'est plus validé (statut : ${cur.status}).`; }
        else if ((cur.approvedToken ?? cur.token) !== S(r["object_version"])) { stillValid = false; invalidReason = "L'objet a été modifié depuis cette approbation."; }
        else stillValid = true;
      }
    }
    out.push({ id: S(r["id"]), type, objectId: S(r["object_id"]), version: S(r["object_version"]), decision, reason: (r["reason"] as string | null) ?? null, decidedBy: S(r["decided_by"]), decidedByName: (r["display_name"] as string | null) ?? null, role: S(r["actor_role"]),
      executed: r["executed"] === true, resultNote: (r["result_note"] as string | null) ?? null, at: iso(r["created_at"]) ?? "", stillValid, invalidReason });
  }
  return out;
}
