import { randomUUID } from "node:crypto";
import { OutreachAgent } from "@/agents/outreach/agent";
import { OutreachAdminRepository, OutreachRepository } from "@/agents/outreach/repository";
import type { SenderIdentity } from "@/agents/outreach/types";
import { hashInput } from "@/core/jobs";
import { processNextJob, type JobReport } from "@/runners/worker";
import { FINDINGS } from "./outreach-ctx";
import { allowedSteps, prospecting } from "./builder-db";
import { insertBusiness, roleClient, type TestDb } from "./db";

export const SENDER: SenderIdentity = { agencyName: "Atelier Web Test", senderName: "Awa Test" };

export const agentFor = (db: TestDb, sender: SenderIdentity = SENDER) => new OutreachAgent({ db: prospecting(db), sender });
export const humanFor = (db: TestDb, sender: SenderIdentity = SENDER) => new OutreachAdminRepository(roleClient(db, "app_admin", { adminUserId: db.adminId }), db.adminId, sender);
export const readerFor = (db: TestDb) => new OutreachRepository(prospecting(db));

/** Prospect FICTIF complet : fiche, coordonnées publiques, audit avec constats. */
export async function seedProspect(db: TestDb, over: { name?: string; phone?: string | null; withEmail?: boolean; withAudit?: boolean; status?: string } = {}): Promise<string> {
  const name = over.name ?? "Chez Soleil";
  const id = await insertBusiness(db, {
    name, normalized_name: name.toLowerCase(), city: "Conakry", sector: "restaurant", sector_confidence: 0.8, source: "manual", website_url: "https://chez-soleil.exemple-fictif.test/", website_domain: "chez-soleil.exemple-fictif.test",
    ...(over.phone === null ? {} : { phone_e164: over.phone ?? "+224611001122" }),
  });
  // le statut commercial avance étape par étape (la base interdit les sauts)
  const path = ["analyzed", "demo_created"];
  if (over.status && over.status !== "detected") for (const st of path.slice(0, path.indexOf(over.status) + 1)) await db.query("update agency.businesses set status = $2 where id = $1", [id, st]);
  await db.query("insert into agency.contacts (business_id, channel, value) values ($1, 'whatsapp', '+224611001122')", [id]);
  if (over.withEmail !== false) await db.query("insert into agency.contacts (business_id, channel, value) values ($1, 'email', $2)", [id, `contact-${randomUUID().slice(0, 6)}@exemple-fictif.test`]);
  if (over.withAudit !== false) {
    await db.query(
      `insert into agency.audits (business_id, url, tech, problems, obsolescence_score, rubric_version, classification, commercial_priority, overall_score, category_scores, confidence)
       values ($1, 'https://chez-soleil.exemple-fictif.test/', '{}'::jsonb, $2::jsonb, 48, 'test', 'NEEDS_IMPROVEMENT', 'medium', 52, '{}'::jsonb, 'medium')`, [id, JSON.stringify(FINDINGS)]);
  }
  return id;
}

let n = 0;
export async function enqueueDraft(db: TestDb, businessId: string, payload: Record<string, unknown> = {}, key?: string): Promise<void> {
  const p = { businessId, intent: "first_approach", ...payload };
  const k = key ?? `draft-${++n}-${hashInput(p).slice(0, 8)}`;
  await db.query("select agency.enqueue_job('draft_outreach', $1, null, $2::jsonb, $3, $4)", [businessId, JSON.stringify(p), k, hashInput({ k })]);
}
export async function enqueueScan(db: TestDb, key = `scan-${++n}`): Promise<void> {
  await db.query("select agency.enqueue_job('draft_outreach', null, null, $1::jsonb, $2, $3)", [JSON.stringify({ scan: true }), key, hashInput({ key })]);
}

export async function drain(db: TestDb, agent: OutreachAgent, max = 10): Promise<JobReport[]> {
  const out: JobReport[] = [];
  for (let i = 0; i < max; i++) {
    const r = await processNextJob({ db: prospecting(db), handlers: { draft_outreach: agent }, allowedSteps, workerId: "outreach-test" });
    if (!r) break;
    out.push(r);
  }
  return out;
}

export const campaignId = async (db: TestDb) => (await db.query<{ id: string }>("select id from agency.outreach_campaigns order by created_at limit 1")).rows[0]!.id;

/** Insertion directe d'un brouillon (tests SQL) : sert à éprouver les gardes de la base sans passer par l'agent. */
export async function insertMessage(db: TestDb, businessId: string, over: Record<string, unknown> = {}, as: "owner" | "agent" | "human" = "agent") {
  const row: Record<string, unknown> = {
    business_id: businessId, campaign_id: await campaignId(db), channel: "whatsapp", kind: "first_approach", variant: "short", variant_group: randomUUID(), recipient_kind: "none",
    body: "Bonjour, message de test. Si vous ne souhaitez pas être recontacté, dites-le-moi simplement : je ne vous écrirai plus.", body_hash: "0".repeat(64),
    grounding: JSON.stringify({ prospectName: "Chez Soleil", city: "Conakry", findings: [], facts: [], excluded: [], demo: null, auditId: null, dossierId: null, policyClaims: [], priorMessageIds: [] }),
    checks: JSON.stringify({ ok: true, blocking: [], warnings: [], placeholders: [], chars: 10 }), generator_version: "test", source_hash: randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""), ...over,
  };
  const keys = Object.keys(row);
  const sql = `insert into agency.outreach_messages (${keys.join(", ")}) values (${keys.map((k, i) => `$${i + 1}${k === "grounding" || k === "checks" ? "::jsonb" : ""}`).join(", ")}) returning id`;
  const client = as === "owner" ? db : as === "agent" ? prospecting(db) : roleClient(db, "app_admin", { adminUserId: db.adminId });
  return (await client.query<{ id: string }>(sql, Object.values(row))).rows[0]!.id;
}

/** Pose un statut d'approche SANS passer par la matrice (jeu d'essai uniquement) : désactive les déclencheurs le temps d'une mise à jour, en tant que propriétaire. */
export async function forceStatus(db: TestDb, businessId: string, status: string): Promise<void> {
  await db.exec("set session_replication_role = replica");
  try {
    await db.query("update agency.outreach_prospects set status = $2 where business_id = $1", [businessId, status]);
  } finally {
    await db.exec("set session_replication_role = origin");
  }
}
