import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { canOutreachTransition, isOutreachStatus } from "@/agents/outreach/rules";
import { MAX_CHARS } from "@/agents/outreach/templates";
import { CHANNELS, OUTREACH_STATUSES } from "@/agents/outreach/types";
import { errorOf, newTestDb, roleClient, type TestDb } from "./helpers/db";
import { prospecting } from "./helpers/builder-db";
import { campaignId, forceStatus, humanFor, insertMessage, readerFor, seedProspect } from "./helpers/outreach";

let db: TestDb;
beforeEach(async () => { db = await newTestDb(); });
afterEach(async () => { await db.close(); });

const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);
const admin = () => roleClient(db, "app_admin", { adminUserId: db.adminId });
const status = async (id: string) => (await db.query<{ status: string }>("select status from agency.outreach_prospects where business_id = $1", [id])).rows[0]?.status;
const msgStatus = async (id: string) => (await db.query<{ status: string }>("select status from agency.outreach_messages where id = $1", [id])).rows[0]!.status;
const ensure = async (id: string) => { await readerFor(db).ensureProspect(id); };
const setHuman = (id: string, to: string) => admin().query("update agency.outreach_prospects set status = $2 where business_id = $1", [id, to]);

describe("migration 12 : statuts d'approche (miroir exact du code)", () => {
  it("la matrice complète des transitions est identique en SQL et en TypeScript (11 × 11, humain et agent)", async () => {
    let n = 0;
    for (const from of OUTREACH_STATUSES) for (const to of OUTREACH_STATUSES) for (const human of [false, true]) {
      const sql = (await db.query<{ ok: boolean }>("select agency.outreach_transition_allowed($1, $2, $3) as ok", [from, to, human])).rows[0]!.ok;
      expect(sql, `${from} → ${to} (${human ? "humain" : "agent"})`).toBe(canOutreachTransition(from, to, human ? "human" : "agent").ok);
      n++;
    }
    expect(n).toBe(242);
    expect(isOutreachStatus("converted")).toBe(true);
  });

  it("l'agent ne peut jamais poser un statut humain ; un prospect « ne plus contacter » ou converti ne change plus", async () => {
    const id = await seedProspect(db);
    await ensure(id);
    for (const to of ["validated", "sent_manually", "reply_received", "interested", "refused", "do_not_contact", "converted"]) {
      expect(await errorOf(() => prospecting(db).query("update agency.outreach_prospects set status = $2 where business_id = $1", [id, to])), to).toBeTruthy();
    }
    expect(await status(id)).toBe("new");
    await prospecting(db).query("update agency.outreach_prospects set status = 'awaiting_validation' where business_id = $1", [id]);
    await setHuman(id, "do_not_contact");
    expect(await errorOf(() => admin().query("update agency.outreach_prospects set status = 'interested' where business_id = $1", [id]))).toMatch(/Transition d'approche interdite/);
    expect(await status(id)).toBe("do_not_contact");
  });

  it("un prospect entre en approche au statut « new » seulement", async () => {
    const id = await seedProspect(db);
    expect(await errorOf(() => prospecting(db).query("insert into agency.outreach_prospects (business_id, campaign_id, status) select $1::uuid, id, 'validated' from agency.outreach_campaigns", [id]))).toBeTruthy();
    expect(await errorOf(() => db.query("insert into agency.outreach_prospects (business_id, campaign_id, status) select $1, id, 'interested' from agency.outreach_campaigns", [id]))).toMatch(/« new »|check/i);
  });
});

describe("migration 12 : canaux, campagnes", () => {
  it("quatre canaux ; aucun compte externe connecté (impossible par contrainte) ; limites identiques au code", async () => {
    const rows = (await db.query<{ channel: string; max_chars: number; requires_subject: boolean; account_connected: boolean }>("select channel, max_chars, requires_subject, account_connected from agency.outreach_channels order by channel")).rows;
    expect(rows.map((r) => r.channel).sort()).toEqual([...CHANNELS].sort());
    for (const r of rows) {
      expect(r.account_connected).toBe(false);
      expect(r.max_chars).toBe(MAX_CHARS[r.channel as keyof typeof MAX_CHARS]);
    }
    expect(rows.find((r) => r.channel === "email")!.requires_subject).toBe(true);
    expect(await errorOf(() => db.query("update agency.outreach_channels set account_connected = true where channel = 'whatsapp'"))).toMatch(/check/i);
    expect(await errorOf(() => prospecting(db).query("update agency.outreach_channels set enabled = false"))).toBeTruthy(); // l'agent ne règle pas les canaux
  });
  it("campagne par défaut : délais de relance configurables et bornés", async () => {
    const c = (await db.query<{ followup_delays_days: number[]; max_followups: number }>("select followup_delays_days, max_followups from agency.outreach_campaigns")).rows[0]!;
    expect(c.followup_delays_days).toEqual([3, 7, 14]);
    expect(c.max_followups).toBe(3);
    const id = await campaignId(db);
    expect(await errorOf(() => db.query("update agency.outreach_campaigns set followup_delays_days = '{0}' where id = $1", [id]))).toMatch(/check/i);
    expect(await errorOf(() => db.query("update agency.outreach_campaigns set followup_delays_days = '{100}' where id = $1", [id]))).toMatch(/check/i);
    expect(await errorOf(() => db.query("update agency.outreach_campaigns set followup_delays_days = '{1,2,3,4,5,6}' where id = $1", [id]))).toMatch(/check/i);
    expect(await errorOf(() => prospecting(db).query("update agency.outreach_campaigns set max_followups = 5 where id = $1", [id]))).toBeTruthy();
    expect(await humanFor(db).updateCampaign(id, { delaysDays: [2, 5], maxFollowups: 2 })).toEqual({ ok: true });
    expect((await db.query<{ followup_delays_days: number[] }>("select followup_delays_days from agency.outreach_campaigns")).rows[0]!.followup_delays_days).toEqual([2, 5]);
    expect(await humanFor(db).updateCampaign(id, { delaysDays: [0], maxFollowups: 2 })).toMatchObject({ ok: false });
  });
});

describe("migration 12 : garde des messages — qui peut-on contacter ?", () => {
  it("un brouillon naît « en attente », écrit par l'agent, avec des règles satisfaites ; empreinte calculée par la base", async () => {
    const id = await seedProspect(db);
    const m = await insertMessage(db, id);
    const row = (await db.query<{ status: string; body_hash: string; edited_by_human: boolean }>("select status, body_hash, edited_by_human from agency.outreach_messages where id = $1", [m])).rows[0]!;
    expect(row).toMatchObject({ status: "pending_validation", edited_by_human: false });
    expect(row.body_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.body_hash).not.toBe("0".repeat(64)); // jamais l'empreinte fournie : celle du texte réel
    expect(await errorOf(() => insertMessage(db, id, { status: "validated" }))).toBeTruthy();
    expect(await errorOf(() => insertMessage(db, id, { checks: JSON.stringify({ ok: false, blocking: [{ code: "x" }], warnings: [], placeholders: [], chars: 1 }) }))).toMatch(/règles de validation/);
    expect(await errorOf(() => insertMessage(db, id, { channel: "email", subject: null }))).toMatch(/check/i);
    expect(await errorOf(() => insertMessage(db, id, { channel: "whatsapp", subject: "Objet" }))).toMatch(/check/i);
    expect(await errorOf(() => insertMessage(db, id, { channel: "sms", body: "x".repeat(400) }))).toMatch(/trop long/);
  });

  it("liste de suppression (téléphone, e-mail, lieu, domaine) : plus aucun message, même en insertion directe", async () => {
    for (const kind of ["phone", "domain", "place"] as const) {
      const id = await seedProspect(db, { name: `Prospect ${kind}` });
      const v = kind === "phone" ? "+224611001122" : kind === "domain" ? "chez-soleil.exemple-fictif.test" : (await db.query<{ source_id: string }>("select source_id from agency.businesses where id = $1", [id])).rows[0]!.source_id;
      await db.query("insert into agency.suppression_list (kind, value_hash, reason) values ($1, agency.hash_value($2), 'opt_out') on conflict do nothing", [kind, v]);
      expect(await errorOf(() => insertMessage(db, id)), kind).toMatch(/suppressed/);
      expect(await readerFor(db).blockedReason(id, "first_approach"), kind).toBe("suppressed");
    }
    const mail = await seedProspect(db, { name: "Par e-mail" });
    const addr = (await db.query<{ value: string }>("select value from agency.contacts where business_id = $1 and channel = 'email'", [mail])).rows[0]!.value;
    await db.query("insert into agency.suppression_list (kind, value_hash, reason) values ('email', agency.hash_value($1), 'opt_out')", [addr]);
    expect(await errorOf(() => insertMessage(db, mail))).toMatch(/suppressed/);
  });

  it("prospect exclu, en opposition (« ne plus contacter »), converti ou ayant refusé : aucun message de prospection", async () => {
    const excluded = await seedProspect(db, { name: "Exclu" });
    await db.query("update agency.businesses set status = 'excluded' where id = $1", [excluded]);
    expect(await errorOf(() => insertMessage(db, excluded))).toMatch(/excluded/);
    for (const [to, motif] of [["do_not_contact", "do_not_contact"], ["converted", "converted"], ["refused", "refused"]] as const) {
      const id = await seedProspect(db, { name: `Prospect ${to}` });
      await ensure(id);
      await forceStatus(db, id, to);
      expect(await errorOf(() => insertMessage(db, id, { kind: "first_approach" })), to).toMatch(new RegExp(motif));
      expect(await errorOf(() => insertMessage(db, id, { kind: "follow_up" })), to).toMatch(new RegExp(motif));
    }
  });

  it("réponse à un refus : permise UNE fois, uniquement pour un prospect qui a refusé, jamais après opposition ou suppression", async () => {
    const id = await seedProspect(db);
    expect(await errorOf(() => insertMessage(db, id, { kind: "refusal_reply" }))).toMatch(/no_refusal_to_answer/);
    await ensure(id);
    await forceStatus(db, id, "refused");
    const m = await insertMessage(db, id, { kind: "refusal_reply", body: "Merci, je respecte votre décision." });
    await humanFor(db).validateMessage(m, null);
    expect(await msgStatus(m)).toBe("validated");
    expect((await humanFor(db).markSent(m, "Envoyé par WhatsApp")).ok).toBe(true);
    expect(await errorOf(() => insertMessage(db, id, { kind: "refusal_reply", body: "Encore merci." }))).toMatch(/refusal_reply_already_sent/);
    // opposition : plus rien, pas même une réponse
    const other = await seedProspect(db, { name: "Opposition" });
    await ensure(other);
    await forceStatus(db, other, "do_not_contact");
    expect(await errorOf(() => insertMessage(db, other, { kind: "refusal_reply" }))).toMatch(/do_not_contact/);
  });

  it("coordonnée désinscrite : jamais ciblée", async () => {
    const id = await seedProspect(db);
    const contact = (await db.query<{ id: string }>("select id from agency.contacts where business_id = $1 and channel = 'whatsapp'", [id])).rows[0]!.id;
    await db.query("update agency.contacts set opted_out_at = now() where id = $1", [contact]);
    expect(await errorOf(() => insertMessage(db, id, { recipient_kind: "contact", recipient_contact_id: contact }))).toMatch(/désinscrite/);
  });

  it("relance : seulement après un premier message RÉELLEMENT envoyé, dans la limite des relances de la campagne", async () => {
    const id = await seedProspect(db);
    expect(await errorOf(() => insertMessage(db, id, { kind: "follow_up" }))).toMatch(/no_prior_contact/);
    const first = await insertMessage(db, id);
    expect(await errorOf(() => insertMessage(db, id, { kind: "follow_up" }))).toMatch(/no_prior_contact/); // en attente ≠ envoyé
    const h = humanFor(db);
    await h.validateMessage(first, null);
    expect(await errorOf(() => insertMessage(db, id, { kind: "follow_up" }))).toMatch(/no_prior_contact/); // validé ≠ envoyé
    await h.markSent(first, null);
    for (let i = 1; i <= 3; i++) {
      const f = await insertMessage(db, id, { kind: "follow_up", body: `Relance ${["une", "deux", "trois"][i - 1]}. Si vous ne souhaitez pas être recontacté, dites-le-moi simplement : je ne vous écrirai plus.` });
      expect((await h.validateMessage(f, null)).ok, `relance ${i}`).toBe(true);
      expect((await h.markSent(f, null)).ok).toBe(true);
    }
    expect(await errorOf(() => insertMessage(db, id, { kind: "follow_up" }))).toMatch(/max_followups_reached/);
  });
});

describe("migration 12 : validation humaine, empreinte, historiques automatiques", () => {
  it("valider, rejeter, éditer et déclarer « envoyé » sont des actes humains : ni l'agent, ni un client sans humain déclaré, ni production", async () => {
    const id = await seedProspect(db);
    const m = await insertMessage(db, id);
    expect(await errorOf(() => prospecting(db).query("update agency.outreach_messages set status = 'validated', validated_by = $2 where id = $1", [m, db.adminId]))).toBeTruthy();
    expect(await errorOf(() => prospecting(db).query("update agency.outreach_messages set status = 'rejected', rejected_by = $2 where id = $1", [m, db.adminId]))).toBeTruthy();
    expect(await errorOf(() => prospecting(db).query("update agency.outreach_messages set body = 'texte modifié par l''agent' where id = $1", [m]))).toBeTruthy();
    expect(await errorOf(() => prospecting(db).query("update agency.outreach_messages set status = 'sent_manually' where id = $1", [m]))).toBeTruthy();
    await roleClient(db, "app_admin").query("update agency.outreach_messages set status = 'validated', validated_by = $2 where id = $1", [m, db.adminId]); // sans humain déclaré : la sécurité par ligne masque le message, rien n'est modifié
    expect(await errorOf(() => roleClient(db, "app_production").query("select * from agency.outreach_messages"))).toMatch(/permission denied/i);
    expect(await msgStatus(m)).toBe("pending_validation");
    // même en propriétaire, le déclencheur exige l'humain connecté
    expect(await errorOf(() => db.query("update agency.outreach_messages set status = 'validated', validated_by = $2 where id = $1", [m, db.adminId]))).toMatch(/acte humain/);
  });

  it("la validation est liée au texte exact : toute modification la retire ; un message validé ne peut être envoyé que tel quel", async () => {
    const id = await seedProspect(db);
    const m = await insertMessage(db, id);
    const h = humanFor(db);
    expect(await h.validateMessage(m, "OK")).toEqual({ ok: true });
    const validated = (await db.query<{ body_hash: string; validated_body_hash: string }>("select body_hash, validated_body_hash from agency.outreach_messages where id = $1", [m])).rows[0]!;
    expect(validated.validated_body_hash).toBe(validated.body_hash);
    expect(await h.editMessage(m, { subject: null, body: "Bonjour, texte corrigé. Si vous ne souhaitez pas être recontacté, dites-le-moi simplement : je ne vous écrirai plus." }, "Reformulé")).toEqual({ ok: true });
    const after = (await db.query<{ status: string; validated_by: string | null; validated_body_hash: string | null; body_hash: string; edited_by_human: boolean }>("select status, validated_by, validated_body_hash, body_hash, edited_by_human from agency.outreach_messages where id = $1", [m])).rows[0]!;
    expect(after).toMatchObject({ status: "pending_validation", validated_by: null, validated_body_hash: null, edited_by_human: true });
    expect(after.body_hash).not.toBe(validated.body_hash);
    expect(await h.markSent(m, null)).toMatchObject({ ok: false }); // plus validé
    // contournement direct : même en propriétaire, la base refuse l'envoi d'un message dont le texte a changé sans nouvelle validation
    expect(await errorOf(() => db.query("update agency.outreach_messages set status = 'sent_manually', sent_by = $2 where id = $1", [m, db.adminId]))).toBeTruthy();
    expect(await errorOf(() => admin().query("update agency.outreach_messages set body_hash = repeat('a', 64) where id = $1", [m]))).toMatch(/empreinte|insufficient|acte|immuable/i);
  });

  it("un emplacement « {{…}} » non renseigné ou un texte hors règles ne peut pas être validé (application ET base)", async () => {
    const id = await seedProspect(db);
    const withSlot = await insertMessage(db, id, { channel: "whatsapp", body: "Bonjour, {{VOTRE_NOM}} ici. Si vous ne souhaitez pas être recontacté, dites-le-moi simplement : je ne vous écrirai plus." });
    const r = await humanFor(db).validateMessage(withSlot, null);
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/Emplacement/) });
    // en insertion directe côté base
    expect(await errorOf(() => admin().query("update agency.outreach_messages set status = 'validated', validated_by = $2 where id = $1", [withSlot, db.adminId]))).toMatch(/emplacement non renseigné/);
    // complété par un humain : validable
    expect(await humanFor(db).editMessage(withSlot, { subject: null, body: "Bonjour, Awa ici. Si vous ne souhaitez pas être recontacté, dites-le-moi simplement : je ne vous écrirai plus." }, null)).toEqual({ ok: true });
    expect(await humanFor(db).validateMessage(withSlot, null)).toEqual({ ok: true });
    // texte trompeur introduit par un humain : modifiable, mais jamais validable
    const m2 = await insertMessage(db, id, { variant: "professional" });
    await humanFor(db).editMessage(m2, { subject: null, body: "Résultats garantis ! Dernière chance. Si vous ne souhaitez pas être recontacté, dites-le-moi simplement : je ne vous écrirai plus." }, null);
    expect(await humanFor(db).validateMessage(m2, null)).toMatchObject({ ok: false, reason: expect.stringMatching(/garantit|Ton agressif/) });
    const checks = (await db.query<{ checks: { ok: boolean } }>("select checks from agency.outreach_messages where id = $1", [m2])).rows[0]!.checks;
    expect(checks.ok).toBe(false);
  });

  it("historiques automatiques et en ajout seul : révisions (agent puis humain), décisions de validation (avec empreinte), communication sortante", async () => {
    const id = await seedProspect(db);
    const m = await insertMessage(db, id);
    const h = humanFor(db);
    expect(await h.editMessage(m, { subject: null, body: "Bonjour, version révisée. Si vous ne souhaitez pas être recontacté, dites-le-moi simplement : je ne vous écrirai plus." }, null)).toEqual({ ok: true });
    expect(await h.validateMessage(m, "Validé après relecture")).toEqual({ ok: true });
    expect(await h.markSent(m, "Envoyé depuis mon téléphone")).toEqual({ ok: true });
    const revs = await readerFor(db).revisions(m);
    expect(revs.map((r) => `${r.revision}:${r.authorKind}`)).toEqual(["1:agent", "2:human"]);
    expect(revs[1]!.authorId).toBe(db.adminId);
    const vals = await readerFor(db).validations(id);
    expect(vals).toHaveLength(1);
    expect(vals[0]).toMatchObject({ decision: "validated", decidedBy: db.adminId, note: "Validé après relecture" });
    expect(vals[0]!.bodyHash).toMatch(/^[0-9a-f]{64}$/);
    const comms = await readerFor(db).communications(id);
    expect(comms).toHaveLength(1);
    expect(comms[0]).toMatchObject({ direction: "outbound", channel: "whatsapp", messageId: m });
    const touch: Record<string, string> = { outreach_message_revisions: "body = body", outreach_validations: "note = 'x'", outreach_communications: "summary = 'x'", outreach_audit: "action = 'x'" };
    for (const t of Object.keys(touch)) {
      expect(await errorOf(() => db.query(`update agency.${t} set ${touch[t]}`)), t).toMatch(/ajout seul/);
      expect(await errorOf(() => admin().query(`delete from agency.${t}`)), t).toMatch(/permission denied/i);
      expect(await errorOf(() => prospecting(db).query(`delete from agency.${t}`)), t).toMatch(/permission denied/i);
    }
    // un message envoyé ne change plus
    expect(await errorOf(() => db.query("update agency.outreach_messages set review_note = 'x' where id = $1", [m]))).toMatch(/ne change plus/);
    expect(await h.editMessage(m, { subject: null, body: "autre" }, null)).toMatchObject({ ok: false });
  });

  it("valider une variante remplace les autres variantes du même canal ; rejeter consigne le motif et libère le prospect", async () => {
    const id = await seedProspect(db);
    await ensure(id);
    const a = await insertMessage(db, id, { variant: "short" });
    const b = await insertMessage(db, id, { variant: "professional" });
    const email = await insertMessage(db, id, { channel: "email", subject: "Objet", variant: "professional" });
    expect(await humanFor(db).validateMessage(a, null)).toEqual({ ok: true });
    expect(await msgStatus(b)).toBe("superseded");
    expect(await msgStatus(email)).toBe("pending_validation"); // un autre canal n'est pas touché
    expect(await humanFor(db).rejectMessage(email, "Objet à revoir")).toEqual({ ok: true });
    const rev = (await db.query<{ review_note: string; rejected_by: string }>("select review_note, rejected_by from agency.outreach_messages where id = $1", [email])).rows[0]!;
    expect(rev).toMatchObject({ review_note: "Objet à revoir", rejected_by: db.adminId });
    expect((await readerFor(db).validations(id)).map((v) => v.decision)).toEqual(["validated", "rejected"]);
  });
});

describe("migration 12 : relances programmées, annulées d'elles-mêmes", () => {
  const send = async (id: string, over: Record<string, unknown> = {}) => {
    const m = await insertMessage(db, id, over);
    const h = humanFor(db);
    expect((await h.validateMessage(m, null)).ok).toBe(true);
    expect((await h.markSent(m, null)).ok).toBe(true);
    return m;
  };

  it("après le premier message envoyé : relance n°1 à J+3 ; après la relance n°1 : n°2 à J+7 ; jamais au-delà du maximum", async () => {
    const id = await seedProspect(db);
    await ensure(id);
    const first = await send(id);
    let f = await readerFor(db).followups(id);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ sequenceNo: 1, status: "scheduled" });
    const sentAt = new Date((await db.query<{ s: string }>("select sent_at s from agency.outreach_messages where id = $1", [first])).rows[0]!.s).getTime();
    expect(new Date(f[0]!.dueAt).getTime() - sentAt).toBe(3 * 86_400_000);
    await send(id, { kind: "follow_up", body: "Relance. Si vous ne souhaitez pas être recontacté, dites-le-moi simplement : je ne vous écrirai plus." });
    f = await readerFor(db).followups(id);
    expect(f.map((x) => x.sequenceNo)).toEqual([1, 2]);
    expect(new Date(f[1]!.dueAt).getTime() - Date.now()).toBeGreaterThan(6 * 86_400_000);
    await send(id, { kind: "follow_up", variant: "professional", body: "Relance deux. Si vous ne souhaitez pas être recontacté, dites-le-moi simplement : je ne vous écrirai plus." });
    await send(id, { kind: "follow_up", variant: "detailed", body: "Relance trois. Si vous ne souhaitez pas être recontacté, dites-le-moi simplement : je ne vous écrirai plus." });
    expect((await readerFor(db).followups(id)).map((x) => x.sequenceNo)).toEqual([1, 2, 3]); // pas de quatrième
  });

  it("une réponse, un refus, une opposition ou une conversion annule les relances et retire les brouillons de relance en attente", async () => {
    for (const outcome of ["reply_received", "refused", "do_not_contact", "converted", "interested"] as const) {
      const id = await seedProspect(db, { name: `Prospect ${outcome}` });
      await ensure(id);
      await send(id);
      await forceStatus(db, id, "to_follow_up");
      const draft = await insertMessage(db, id, { kind: "follow_up", body: "Relance. Si vous ne souhaitez pas être recontacté, dites-le-moi simplement : je ne vous écrirai plus." });
      await db.query("update agency.outreach_followups set status = 'drafted', message_id = $2 where business_id = $1", [id, draft]);
      await setHuman(id, outcome);
      const f = await readerFor(db).followups(id);
      expect(f.every((x) => x.status === "cancelled"), outcome).toBe(true);
      expect(f[0]!.cancelReason).toContain(outcome);
      expect(await msgStatus(draft), outcome).toBe("superseded");
    }
  });

  it("refus : les brouillons de prospection en attente sont retirés (la réponse de courtoisie, non) ; opposition : tout est retiré", async () => {
    const id = await seedProspect(db);
    await ensure(id);
    const pending = await insertMessage(db, id);
    await setHuman(id, "refused");
    expect(await msgStatus(pending)).toBe("superseded");
    const courtesy = await insertMessage(db, id, { kind: "refusal_reply", body: "Merci, je respecte votre décision." });
    await setHuman(id, "do_not_contact");
    expect(await msgStatus(courtesy)).toBe("superseded");
  });

  it("un message validé avant un refus ne peut pas être déclaré envoyé ensuite", async () => {
    const id = await seedProspect(db);
    await ensure(id);
    const m = await insertMessage(db, id);
    await humanFor(db).validateMessage(m, null);
    await humanFor(db).decide(id, "refused", "A répondu non");
    expect(await msgStatus(m)).toBe("superseded");
    expect(await humanFor(db).markSent(m, null)).toMatchObject({ ok: false });
    expect(await errorOf(() => admin().query("update agency.outreach_messages set status = 'sent_manually', sent_by = $2 where id = $1", [m, db.adminId]))).toBeTruthy();
  });
});

describe("migration 12 : privilèges", () => {
  it("l'agent lit tout, écrit des brouillons et des statuts d'agent ; il ne crée ni relance, ni validation, ni communication, ni audit humain", async () => {
    const id = await seedProspect(db);
    const m = await insertMessage(db, id);
    const agent = prospecting(db);
    expect(await errorOf(() => agent.query("insert into agency.outreach_followups (business_id, campaign_id, sequence_no, due_at) select $1, id, 1, now() from agency.outreach_campaigns", [id]))).toBeTruthy();
    expect(await errorOf(() => agent.query("insert into agency.outreach_validations (message_id, decision, decided_by, body_hash, checks) values ($1, 'validated', $2, repeat('a', 64), '{}')", [m, db.adminId]))).toBeTruthy();
    expect(await errorOf(() => agent.query("insert into agency.outreach_communications (business_id, direction, channel, summary) values ($1, 'inbound', 'whatsapp', 'faux')", [id]))).toBeTruthy();
    expect(await errorOf(() => agent.query("insert into agency.outreach_audit (business_id, actor_kind, actor_id, action) values ($1, 'human', $2, 'faux')", [id, db.adminId]))).toBeTruthy();
    expect(await errorOf(() => agent.query("insert into agency.outreach_audit (business_id, actor_kind, action) values ($1, 'agent', 'ok')", [id]))).toBeNull();
    expect(await errorOf(() => agent.query("update agency.outreach_campaigns set status = 'paused'"))).toBeTruthy();
    for (const t of ["outreach_channels", "outreach_campaigns", "outreach_prospects", "outreach_followups", "outreach_messages", "outreach_message_revisions", "outreach_validations", "outreach_communications", "outreach_audit"]) {
      expect(await errorOf(() => agent.query(`select count(*) from agency.${t}`)), t).toBeNull();
      expect(await errorOf(() => roleClient(db, "app_production").query(`select count(*) from agency.${t}`)), t).toMatch(/permission denied/i);
    }
  });

  it("aucune écriture de l'Outreach dans l'ancienne table des messages, les paiements, les accords ni les déploiements", async () => {
    const id = await seedProspect(db);
    const m = await insertMessage(db, id);
    await humanFor(db).validateMessage(m, null);
    await humanFor(db).markSent(m, null);
    expect(await count("select (select count(*) from agency.messages) + (select count(*) from agency.payments) + (select count(*) from agency.deals) + (select count(*) from agency.deployments) n")).toBe(0);
  });

  it("supprimer un prospect supprime son approche, ses messages et ses historiques (aucune donnée orpheline)", async () => {
    const id = await seedProspect(db);
    await ensure(id);
    const m = await insertMessage(db, id);
    await humanFor(db).validateMessage(m, null);
    await humanFor(db).markSent(m, null);
    await db.query("delete from agency.businesses where id = $1", [id]);
    expect(await count("select (select count(*) from agency.outreach_prospects) + (select count(*) from agency.outreach_messages) + (select count(*) from agency.outreach_followups) + (select count(*) from agency.outreach_message_revisions) + (select count(*) from agency.outreach_validations) + (select count(*) from agency.outreach_communications) + (select count(*) from agency.outreach_audit) n")).toBe(0);
  });
});
