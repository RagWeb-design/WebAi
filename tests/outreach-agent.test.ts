import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { installNetworkGuard } from "@/core/network-guard";
import { startFixtureServer, type FixtureServer } from "./helpers/builder";
import { rmDir, tmpDemoDir } from "./helpers/builder-db";
import { newTestDb, type TestDb } from "./helpers/db";
import { agentFor, drain, enqueueDraft, enqueueScan, forceStatus, humanFor, readerFor, seedProspect } from "./helpers/outreach";
import { validatedDemo } from "./helpers/publisher";
import { backdate } from "./helpers/publisher";

let db: TestDb;
beforeEach(async () => { db = await newTestDb(); });
afterEach(async () => { await db.close(); });

const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);
const prospectStatus = async (id: string) => (await db.query<{ status: string }>("select status from agency.outreach_prospects where business_id = $1", [id])).rows[0]?.status;
const msgs = (id: string) => readerFor(db).messages(id);
const sideEffects = () => count("select (select count(*) from agency.messages) + (select count(*) from agency.payments) + (select count(*) from agency.deals) + (select count(*) from agency.deployments) n");
const pick = async (id: string, channel: string, variant: string, kind = "first_approach") => (await msgs(id)).find((m) => m.channel === channel && m.variant === variant && m.kind === kind && m.status === "pending_validation")!;
const lastError = async () => (await db.query<{ last_error: string }>("select last_error from agency.jobs order by created_at desc limit 1")).rows[0]!.last_error;

async function sendFirst(id: string) {
  const m = await pick(id, "whatsapp", "short");
  const h = humanFor(db);
  expect(await h.validateMessage(m.id, "OK")).toEqual({ ok: true });
  expect(await h.markSent(m.id, "Envoyé depuis mon téléphone")).toEqual({ ok: true });
  return m;
}

describe("Outreach : préparation des messages par l'agent", () => {
  it("prépare des variantes par canal, toutes EN ATTENTE de validation humaine, sans aucune suite ni effet de bord ; l'audit consigne la préparation", async () => {
    const id = await seedProspect(db);
    await enqueueDraft(db, id);
    const r = await drain(db, agentFor(db));
    expect(r.map((x) => x.outcome)).toEqual(["done"]);
    const all = await msgs(id);
    expect(all.map((m) => `${m.channel}/${m.variant}`).sort()).toEqual(["custom/detailed", "email/detailed", "email/professional", "sms/short", "whatsapp/professional", "whatsapp/short"]);
    expect(all.every((m) => m.status === "pending_validation" && m.kind === "first_approach")).toBe(true);
    expect(new Set(all.map((m) => m.variantGroup)).size).toBe(1); // générés ensemble pour un même objectif
    expect(await prospectStatus(id)).toBe("awaiting_validation");
    for (const m of all) {
      expect(m.checks.ok).toBe(true);
      expect(m.grounding["auditId"]).toBeTruthy();
      expect((m.grounding["findings"] as { id: string }[]).length).toBeGreaterThan(0);
    }
    const audit = await readerFor(db).auditLog(id);
    expect(audit.map((a) => `${a.actorKind}:${a.action}`)).toEqual(["agent:drafts_prepared"]);
    expect(audit[0]!.detail).toMatchObject({ kind: "first_approach", created: 6, existing: 0 });
    // le destinataire est tracé (coordonnée publique) ; rien n'est envoyé
    expect(all.find((m) => m.channel === "whatsapp")!.recipientKind).toBe("contact");
    expect(all.find((m) => m.channel === "custom")!.recipientKind).toBe("none");
    expect(await count("select count(*) n from agency.jobs where status = 'queued'")).toBe(0);
    expect(await sideEffects()).toBe(0);
    expect(await count("select count(*) n from agency.outreach_communications")).toBe(0); // aucune communication sans acte humain
  });

  it("n'écrit pas aux canaux sans coordonnée utilisable (e-mail inconnu, numéro désinscrit) et le consigne", async () => {
    const id = await seedProspect(db, { withEmail: false, phone: null });
    await db.query("update agency.contacts set opted_out_at = now() where business_id = $1 and channel = 'whatsapp'", [id]);
    await enqueueDraft(db, id);
    await drain(db, agentFor(db));
    expect((await msgs(id)).map((m) => m.channel)).toEqual(["custom"]);
    const skipped = (await readerFor(db).auditLog(id))[0]!.detail["skipped"] as { channel: string; reason: string }[];
    expect(skipped.map((s) => `${s.channel}:${s.reason}`).sort()).toEqual(["email:no_recipient:none", "sms:no_recipient:none", "whatsapp:no_recipient:opted_out"]);
  });

  it("idempotence : même tâche rejouée après panne, même demande répétée : aucun doublon ; une régénération explicite remplace les brouillons en attente", async () => {
    const id = await seedProspect(db);
    await enqueueDraft(db, id, {}, "k1");
    await drain(db, agentFor(db));
    const jobId = (await db.query<{ id: string }>("select id from agency.jobs")).rows[0]!.id;
    await db.query("update agency.jobs set status = 'queued', lease_until = null, locked_by = null, attempts = 0 where id = $1", [jobId]); // panne avant la clôture
    expect((await drain(db, agentFor(db))).map((r) => r.outcome)).toEqual(["done"]);
    expect(await count("select count(*) n from agency.outreach_messages")).toBe(6);
    await enqueueDraft(db, id, {}, "autre-cle"); // nouvelle demande, mêmes entrées
    await drain(db, agentFor(db));
    expect(await count("select count(*) n from agency.outreach_messages")).toBe(6);
    expect((await readerFor(db).auditLog(id)).filter((a) => a.action === "drafts_prepared").map((a) => a.detail["created"])).toEqual([6, 0, 0]);
    await enqueueDraft(db, id, { force: "v2" }, "force-1"); // l'humain demande une nouvelle version
    await drain(db, agentFor(db));
    const all = await msgs(id);
    expect(all.filter((m) => m.status === "pending_validation")).toHaveLength(6);
    expect(all.filter((m) => m.status === "superseded")).toHaveLength(6);
  });

  it("un message envoyé n'est jamais remplacé par une régénération ; une première approche est refusée une fois le premier message envoyé", async () => {
    const id = await seedProspect(db);
    await enqueueDraft(db, id);
    await drain(db, agentFor(db));
    const sent = await sendFirst(id);
    await enqueueDraft(db, id, { force: "x" });
    const r = await drain(db, agentFor(db));
    expect(r[0]!.outcome).toBe("needs_human");
    expect(await lastError()).toMatch(/already_contacted|premier message a déjà été envoyé/);
    expect((await readerFor(db).message(sent.id))!.status).toBe("sent_manually");
  });

  it("charge utile invalide ou prospect inconnu : échec définitif, rien n'est écrit", async () => {
    await db.query("select agency.enqueue_job('draft_outreach', null, null, $1::jsonb, 'bad-1', $2)", [JSON.stringify({ intent: "envoyer_tout" }), "a".repeat(64)]);
    const r = await drain(db, agentFor(db));
    expect(r[0]!.outcome).toBe("failed");
    expect(await count("select count(*) n from agency.outreach_messages")).toBe(0);
    // prospect inconnu (appel direct de l'agent : la base interdit même d'en mettre la tâche en file)
    const job = { id: "j1", runId: null, leadId: "00000000-0000-4000-8000-000000000999", step: "draft_outreach", status: "running", attempts: 1, maxAttempts: 3, idempotencyKey: "k", inputHash: "h", payload: { intent: "first_approach" } } as never;
    await expect(agentFor(db).run(job, { now: () => new Date(), log: () => undefined })).rejects.toMatchObject({ errorClass: "permanent" });
  });

  it("identité de l'expéditeur absente : emplacements à compléter ; la validation est refusée tant qu'ils ne sont pas renseignés par un humain", async () => {
    const id = await seedProspect(db);
    await enqueueDraft(db, id);
    await drain(db, agentFor(db, { agencyName: null, senderName: null }));
    const m = await pick(id, "email", "professional");
    expect(m.body).toContain("{{VOTRE_NOM}}");
    expect(await humanFor(db, { agencyName: null, senderName: null }).validateMessage(m.id, null)).toMatchObject({ ok: false, reason: expect.stringMatching(/Emplacement/) });
    const fixed = m.body.replace(/\{\{VOTRE_NOM\}\}/g, "Awa").replace(/\{\{NOM_DE_L_AGENCE\}\}/g, "Atelier Web");
    expect(await humanFor(db).editMessage(m.id, { subject: m.subject, body: fixed }, "Identité renseignée")).toEqual({ ok: true });
    expect(await humanFor(db).validateMessage(m.id, null)).toEqual({ ok: true });
  });
});

describe("Outreach : refus de contact, liste de suppression, opposition", () => {
  const blockedCases: [string, (id: string) => Promise<void>, RegExp][] = [
    ["liste de suppression (téléphone)", async () => { await db.query("insert into agency.suppression_list (kind, value_hash, reason) values ('phone', agency.hash_value('+224611001122'), 'opt_out')"); }, /suppressed/],
    ["prospect exclu", async (id) => { await db.query("update agency.businesses set status = 'excluded' where id = $1", [id]); }, /excluded/],
    ["prospect ayant refusé", async (id) => { await readerFor(db).ensureProspect(id); await forceStatus(db, id, "refused"); }, /refused/],
    ["demande de ne plus être contacté", async (id) => { await readerFor(db).ensureProspect(id); await forceStatus(db, id, "do_not_contact"); }, /do_not_contact/],
    ["prospect déjà converti", async (id) => { await readerFor(db).ensureProspect(id); await forceStatus(db, id, "converted"); }, /converted/],
  ];
  it.each(blockedCases)("aucun brouillon pour : %s (motif consigné, rien d'enregistré)", async (_n, setup, re) => {
    const id = await seedProspect(db);
    await setup(id);
    await enqueueDraft(db, id);
    const r = await drain(db, agentFor(db));
    expect(r[0]!.outcome).toBe("needs_human");
    expect(await lastError()).toMatch(re);
    expect(await count("select count(*) n from agency.outreach_messages")).toBe(0);
    expect((await readerFor(db).auditLog(id)).map((a) => a.action)).toContain("draft_blocked");
  });

  it("refus enregistré par un humain : relances annulées, plus aucun message de prospection, seule une réponse de courtoisie (sans offre) est proposée", async () => {
    const id = await seedProspect(db);
    await enqueueDraft(db, id);
    await drain(db, agentFor(db));
    await sendFirst(id);
    expect((await readerFor(db).followups(id)).map((f) => f.status)).toEqual(["scheduled"]);
    expect(await humanFor(db).decide(id, "refused", "A répondu qu'il n'est pas intéressé")).toEqual({ ok: true });
    expect(await prospectStatus(id)).toBe("refused");
    expect((await readerFor(db).followups(id)).map((f) => f.status)).toEqual(["cancelled"]);
    // une relance, même demandée explicitement, est refusée ; le détecteur de relances n'en prépare aucune
    await enqueueDraft(db, id, { intent: "follow_up" });
    expect((await drain(db, agentFor(db)))[0]!.outcome).toBe("needs_human");
    await backdate(db, "update agency.outreach_followups set due_at = now() - interval '1 day', status = 'scheduled', cancel_reason = null");
    await enqueueScan(db);
    await drain(db, agentFor(db));
    expect((await msgs(id)).filter((m) => m.kind === "follow_up")).toEqual([]);
    // courtoisie : une seule réponse possible, validée puis envoyée par un humain
    await enqueueDraft(db, id, { intent: "refusal_reply" });
    expect((await drain(db, agentFor(db)))[0]!.outcome).toBe("done");
    const reply = (await msgs(id)).filter((m) => m.kind === "refusal_reply");
    expect(reply.length).toBe(4);
    expect(reply.every((m) => !/démonstration|tarif|offre|rendez-vous/i.test(m.body))).toBe(true);
    expect(await prospectStatus(id)).toBe("refused"); // l'agent ne touche pas à ce statut
    const w = reply.find((m) => m.channel === "whatsapp")!;
    expect(await humanFor(db).validateMessage(w.id, null)).toEqual({ ok: true });
    expect(await humanFor(db).markSent(w.id, null)).toEqual({ ok: true });
    await enqueueDraft(db, id, { intent: "refusal_reply", force: "bis" });
    expect((await drain(db, agentFor(db)))[0]!.outcome).toBe("needs_human"); // déjà répondu
  });

  it("« ne plus contacter » : exclusion DÉFINITIVE (valeurs hachées en liste de suppression, coordonnées désinscrites, prospect exclu) ; plus rien, pas même une réponse", async () => {
    const id = await seedProspect(db);
    await enqueueDraft(db, id);
    await drain(db, agentFor(db));
    await sendFirst(id);
    expect(await humanFor(db).decide(id, "do_not_contact", "Demande orale")).toEqual({ ok: true });
    expect(await prospectStatus(id)).toBe("do_not_contact");
    expect(await count("select count(*) n from agency.suppression_list where kind in ('phone', 'domain', 'place', 'email')")).toBeGreaterThanOrEqual(4);
    expect((await db.query<{ s: boolean }>("select agency.is_suppressed($1) s", [id])).rows[0]!.s).toBe(true);
    expect((await db.query<{ status: string }>("select status from agency.businesses where id = $1", [id])).rows[0]!.status).toBe("excluded");
    expect(await count("select count(*) n from agency.contacts where business_id = $1 and opted_out_at is null", [id])).toBe(0);
    expect((await msgs(id)).filter((m) => m.status !== "sent_manually").every((m) => m.status === "superseded")).toBe(true);
    for (const intent of ["first_approach", "follow_up", "refusal_reply", "info_reply"]) {
      await enqueueDraft(db, id, { intent, force: intent });
      expect((await drain(db, agentFor(db)))[0]!.outcome, intent).toBe("needs_human");
    }
    expect(await humanFor(db).decide(id, "interested", null)).toMatchObject({ ok: false }); // état final
    expect(await count("select count(*) n from agency.outreach_messages where status = 'pending_validation'")).toBe(0);
  });
});

describe("Outreach : relances validées par un humain", () => {
  it("premier envoi → relance programmée à J+3 → détectée à l'échéance → brouillons à valider → jamais envoyés sans humain → relance suivante à J+7", async () => {
    const id = await seedProspect(db);
    await enqueueDraft(db, id);
    await drain(db, agentFor(db));
    await sendFirst(id);
    expect(await prospectStatus(id)).toBe("sent_manually");
    // pas encore échue : rien n'est proposé
    await enqueueScan(db);
    await drain(db, agentFor(db));
    expect((await msgs(id)).filter((m) => m.kind === "follow_up")).toEqual([]);
    // échéance atteinte
    await backdate(db, "update agency.outreach_followups set due_at = now() - interval '1 hour'");
    await enqueueScan(db);
    const r = await drain(db, agentFor(db));
    expect(r[0]!.outcome).toBe("done");
    const f = (await msgs(id)).filter((m) => m.kind === "follow_up");
    expect(f.length).toBeGreaterThan(0);
    expect(f.every((m) => m.status === "pending_validation")).toBe(true);
    expect(f.every((m) => /suite à mon message du \d{2}\/\d{2}/.test(m.body))).toBe(true);
    expect((await readerFor(db).followups(id))[0]!.status).toBe("drafted");
    expect(await prospectStatus(id)).toBe("awaiting_validation");
    expect(await count("select count(*) n from agency.outreach_messages where status in ('validated', 'sent_manually') and kind = 'follow_up'")).toBe(0); // aucune relance validée ou envoyée sans humain
    // l'humain valide et envoie la relance n°1
    const w = f.find((m) => m.channel === "whatsapp" && m.variant === "short")!;
    expect(await humanFor(db).validateMessage(w.id, "Relance OK")).toEqual({ ok: true });
    expect(await humanFor(db).markSent(w.id, null)).toEqual({ ok: true });
    expect((await readerFor(db).followups(id)).map((x) => `${x.sequenceNo}:${x.status}`)).toEqual(["1:done", "2:scheduled"]);
    const audit = (await readerFor(db).auditLog(id)).map((a) => `${a.actorKind}:${a.action}`);
    expect(audit).toEqual(expect.arrayContaining(["agent:drafts_prepared", "human:message_validated", "human:message_marked_sent"]));
    expect(await count("select count(*) n from agency.outreach_audit where actor_kind = 'system' and action = 'followup_scan'")).toBe(2); // chaque passage de détection est consigné
  });

  it("une réponse du prospect arrête les relances ; l'agent prépare alors une réponse (pas une relance) ; la relance reste interdite", async () => {
    const id = await seedProspect(db);
    await enqueueDraft(db, id);
    await drain(db, agentFor(db));
    await sendFirst(id);
    expect(await humanFor(db).logReply(id, "whatsapp", "Bonjour, quels sont vos tarifs ?")).toEqual({ ok: true });
    expect(await prospectStatus(id)).toBe("reply_received");
    expect((await readerFor(db).followups(id)).map((x) => x.status)).toEqual(["cancelled"]);
    expect((await readerFor(db).communications(id)).map((c) => `${c.direction}:${c.channel}`)).toEqual(["outbound:whatsapp", "inbound:whatsapp"]);
    await enqueueDraft(db, id, { intent: "follow_up" });
    expect((await drain(db, agentFor(db)))[0]!.outcome).toBe("needs_human");
    expect(await lastError()).toMatch(/replied|répondu/);
    await enqueueDraft(db, id, { intent: "info_reply" });
    expect((await drain(db, agentFor(db)))[0]!.outcome).toBe("done");
    const info = (await msgs(id)).filter((m) => m.kind === "info_reply");
    expect(info.length).toBeGreaterThan(0);
    expect(info.every((m) => !/\d+ ?(GNF|FG|€)/.test(m.body))).toBe(true); // aucun prix inventé
    expect(await prospectStatus(id)).toBe("awaiting_validation");
  });

  it("une relance annulée par un humain disparaît (et son brouillon) ; les délais de la campagne sont configurables", async () => {
    const id = await seedProspect(db);
    await enqueueDraft(db, id);
    await drain(db, agentFor(db));
    await sendFirst(id);
    await backdate(db, "update agency.outreach_followups set due_at = now() - interval '1 hour'");
    await enqueueScan(db);
    await drain(db, agentFor(db));
    const f = (await readerFor(db).followups(id))[0]!;
    expect(await humanFor(db).cancelFollowup(f.id, "Le dirigeant est en voyage")).toEqual({ ok: true });
    expect((await readerFor(db).followups(id))[0]).toMatchObject({ status: "cancelled", cancelReason: "Le dirigeant est en voyage" });
    expect((await msgs(id)).filter((m) => m.kind === "follow_up").every((m) => m.status === "superseded")).toBe(true);
    expect(await humanFor(db).cancelFollowup(f.id, null)).toMatchObject({ ok: false });
    // délais personnalisés : 1 jour puis 2
    const camp = (await db.query<{ id: string }>("select id from agency.outreach_campaigns")).rows[0]!.id;
    expect(await humanFor(db).updateCampaign(camp, { delaysDays: [1, 2], maxFollowups: 2 })).toEqual({ ok: true });
    const other = await seedProspect(db, { name: "Autre prospect" });
    await enqueueDraft(db, other);
    await drain(db, agentFor(db));
    await sendFirst(other);
    const due = (await readerFor(db).followups(other))[0]!;
    const sentAt = new Date((await db.query<{ s: string }>("select max(sent_at) s from agency.outreach_messages where business_id = $1", [other])).rows[0]!.s).getTime();
    expect(new Date(due.dueAt).getTime() - sentAt).toBe(86_400_000);
  });
});

describe("Outreach : contrôle humain, traçabilité, aucun envoi", () => {
  it("de la préparation à l'envoi déclaré : chaque décision humaine est tracée (auteur, empreinte du texte validé), et l'historique des communications ne contient que des actes humains", async () => {
    const id = await seedProspect(db);
    await enqueueDraft(db, id);
    await drain(db, agentFor(db));
    const m = await pick(id, "email", "professional");
    const h = humanFor(db);
    const edited = m.body.replace("Puis-je vous la présenter lors d'un court échange ?", "Seriez-vous disponible pour un court échange ?");
    expect(await h.editMessage(m.id, { subject: m.subject, body: edited }, "Ton plus direct")).toEqual({ ok: true });
    expect(await h.validateMessage(m.id, "Validé")).toEqual({ ok: true });
    expect(await h.markSent(m.id, "Envoyé depuis ma boîte mail")).toEqual({ ok: true });
    const revs = await readerFor(db).revisions(m.id);
    expect(revs.map((r) => r.authorKind)).toEqual(["agent", "human"]);
    expect(revs[1]!.body).toBe(edited);
    const v = (await readerFor(db).validations(id))[0]!;
    expect(v).toMatchObject({ decision: "validated", decidedBy: db.adminId, messageId: m.id });
    const sent = (await readerFor(db).message(m.id))!;
    expect(sent).toMatchObject({ status: "sent_manually", editedByHuman: true, sentNote: "Envoyé depuis ma boîte mail" });
    const humanAudit = (await readerFor(db).auditLog(id)).filter((a) => a.actorKind === "human");
    expect(humanAudit.map((a) => a.action)).toEqual(["message_edited", "message_validated", "message_marked_sent"]);
    expect(humanAudit.every((a) => a.actorId === db.adminId)).toBe(true);
    expect((await readerFor(db).communications(id)).map((c) => c.direction)).toEqual(["outbound"]);
    // les autres variantes du même canal ont été remplacées par le choix humain
    expect((await msgs(id)).filter((x) => x.channel === "email" && x.id !== m.id).every((x) => x.status === "superseded")).toBe(true);
  });

  it("aucun envoi, aucune connexion, aucune requête réseau pendant tout le cycle (garde-fou réseau actif) ; aucun paiement, déploiement, message ou accord", async () => {
    const id = await seedProspect(db);
    const guard = installNetworkGuard();
    try {
      await enqueueDraft(db, id);
      await drain(db, agentFor(db));
      await sendFirst(id);
      await backdate(db, "update agency.outreach_followups set due_at = now() - interval '1 hour'");
      await enqueueScan(db);
      await drain(db, agentFor(db));
      await humanFor(db).logReply(id, "whatsapp", "Merci");
      await humanFor(db).decide(id, "interested", null);
    } finally {
      guard.restore();
    }
    expect(guard.blocked).toEqual([]);
    expect(await sideEffects()).toBe(0);
    expect(await count("select count(*) n from agency.outreach_channels where account_connected")).toBe(0);
    expect(await count("select count(*) n from agency.jobs where step not in ('draft_outreach')")).toBe(0);
  });

  it("la préparation de brouillons ne change jamais le statut commercial du prospect (pipeline) ni ses coordonnées", async () => {
    const id = await seedProspect(db, { status: "demo_created" });
    const before = (await db.query<Record<string, unknown>>("select status, phone_e164, website_url from agency.businesses where id = $1", [id])).rows[0];
    await enqueueDraft(db, id);
    await drain(db, agentFor(db));
    await sendFirst(id);
    expect((await db.query<Record<string, unknown>>("select status, phone_e164, website_url from agency.businesses where id = $1", [id])).rows[0]).toEqual(before);
    expect(await count("select count(*) n from agency.contacts where business_id = $1", [id])).toBe(2); // aucune coordonnée ajoutée
  });
});

describe("Outreach : sur les données réelles des agents précédents (entreprise fictive, dossier et démonstration du Builder)", () => {
  let fx: FixtureServer;
  let dir: string;
  beforeAll(async () => { fx = await startFixtureServer(); });
  afterAll(async () => fx.close());
  beforeEach(() => { dir = tmpDemoDir(); });
  afterEach(() => rmDir(dir));

  it("utilise le dossier confirmé et la démonstration validée ; n'écrit ni prix, ni hypothèse, ni lien ; la démonstration n'est mentionnée qu'après la validation humaine", async () => {
    const { businessId } = await validatedDemo(db, fx, dir, "restaurant");
    await db.query("update agency.businesses set status = 'demo_created' where id = $1", [businessId]);
    await db.query("insert into agency.contacts (business_id, channel, value) values ($1, 'whatsapp', '+224611001199')", [businessId]);
    await db.query(
      `insert into agency.audits (business_id, url, tech, problems, obsolescence_score, rubric_version, classification, commercial_priority, overall_score, category_scores, confidence)
       values ($1, 'https://x.exemple-fictif.test/', '{}'::jsonb, $2::jsonb, 40, 'test', 'NEEDS_IMPROVEMENT', 'medium', 55, '{}'::jsonb, 'medium')`,
      [businessId, JSON.stringify([{ id: "mobile.viewport", category: "mobile", severity: "critical", confidence: "high", title: "Site non adapté au téléphone", evidence: "La page n'indique pas de largeur d'affichage mobile.", recommendation: "r" }])]);
    await enqueueDraft(db, businessId);
    expect((await drain(db, agentFor(db)))[0]!.outcome).toBe("done");
    const all = await msgs(businessId);
    expect(all.length).toBeGreaterThan(0);
    for (const m of all) {
      expect(m.body).toMatch(/J'ai préparé une démonstration/); // validée par un humain
      expect(m.body).not.toMatch(/https?:|www\./);
      expect(m.body).not.toMatch(/\d+ ?(GNF|FG|€)/);
      expect(m.checks.ok).toBe(true);
      expect(m.grounding["dossierId"]).toBeTruthy();
      expect((m.grounding["demo"] as { mentioned: boolean }).mentioned).toBe(true);
    }
    const detailed = all.find((m) => m.channel === "custom" && m.variant === "detailed")!;
    expect((detailed.grounding["facts"] as { key: string }[]).every((f) => /^offer\./.test(f.key))).toBe(true);
  }, 120_000);
});
