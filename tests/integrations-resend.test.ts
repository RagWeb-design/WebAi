import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadIntegrationsConfig } from "@/integrations/config";
import { MemoryQuotaLedger, QuotaGuard } from "@/integrations/quota";
import { RESEND_DAY, quotaRules } from "@/integrations/rules";
import { ResendEmailSender, createResendSender } from "@/integrations/resend";
import { DisabledEmailSender, RecordingEmailSender, createEmailSender, type OutgoingEmail } from "@/workspace/email-sender";
import { fakeFetch, reply } from "./helpers/fake-http";

const KEY = "re_SECRET_KEY_0123456789";
const ENV = { EMAIL_PROVIDER: "resend", RESEND_API_KEY: KEY, EMAIL_SENDING_ENABLED: "true", EMAIL_FROM_ADDRESS: "agence@exemple-fictif.test", EMAIL_REPLY_TO: "contact@exemple-fictif.test", OUTREACH_POSTAL_ADDRESS: "1 rue Test" };
const mail = (over: Partial<OutgoingEmail> = {}): OutgoingEmail => ({ to: "dest@exemple-fictif.test", from: "agence@exemple-fictif.test", replyTo: "contact@exemple-fictif.test", subject: "Bonjour", text: "Merci de votre message.", unsubscribeUrl: "https://exemple-fictif.test/stop/abc", postalAddress: "1 rue Test", idempotencyKey: "k1", basis: "consent", ...over });

const realFetch = globalThis.fetch;
beforeEach(() => { globalThis.fetch = vi.fn(() => { throw new Error("AUCUN envoi réel pendant les tests"); }) as unknown as typeof fetch; });
afterEach(() => { globalThis.fetch = realFetch; });
const build = (env: Record<string, string> = ENV, httpHandler = () => reply(200, { id: "msg_1" })) => {
  const cfg = loadIntegrationsConfig(env);
  const ledger = new MemoryQuotaLedger();
  const http = fakeFetch(httpHandler);
  const guard = new QuotaGuard(ledger, quotaRules(cfg, 20));
  return { cfg, ledger, http, sender: new ResendEmailSender(cfg.resend, guard, http.fetch) };
};

describe("Resend : aucun envoi réel", () => {
  it("désactivé par défaut : le seul émetteur disponible refuse tout ; createResendSender renvoie null sans activation complète", async () => {
    expect(createEmailSender()).toBeInstanceOf(DisabledEmailSender);
    const cfg = loadIntegrationsConfig({ EMAIL_PROVIDER: "resend", RESEND_API_KEY: KEY });
    expect(createResendSender(cfg.resend, new QuotaGuard(new MemoryQuotaLedger(), []))).toBeNull();
    expect(createResendSender(loadIntegrationsConfig(ENV).resend, new QuotaGuard(new MemoryQuotaLedger(), []))).toBeInstanceOf(ResendEmailSender);
    const { sender, http } = build({ ...ENV, EMAIL_SENDING_ENABLED: "false" });
    expect(await sender.send(mail())).toMatchObject({ ok: false, reason: "disabled" });
    expect(http.calls).toHaveLength(0);
  });

  it("POLITIQUE : la prospection à froid est REFUSÉE (Resend l'interdit) ; seul un message avec consentement part", async () => {
    const { sender, http } = build();
    expect(sender.allowsColdOutreach).toBe(false);
    expect(await sender.send(mail({ basis: "prospecting" }))).toMatchObject({ ok: false, reason: "policy" });
    expect(await sender.send(mail({ basis: undefined }))).toMatchObject({ ok: false, reason: "policy" });
    expect(http.calls).toHaveLength(0);
    expect(await sender.send(mail())).toEqual({ ok: true, providerMessageId: "msg_1" });
  });

  it("requête : https, clé en en-tête seulement, clé d'idempotence, désinscription et adresse postale dans le message", async () => {
    const { sender, http } = build();
    await sender.send(mail({ idempotencyKey: "campagne-1/dest" }));
    const c = http.calls[0]!;
    expect(c.url).toBe("https://api.resend.com/emails");
    expect(c.headers["authorization"]).toBe(`Bearer ${KEY}`);
    expect(c.headers["idempotency-key"]).toBe("campagne-1/dest");
    const body = JSON.parse(c.body!);
    expect(body).toMatchObject({ from: "agence@exemple-fictif.test", to: ["dest@exemple-fictif.test"], reply_to: "contact@exemple-fictif.test" });
    expect(body.text).toMatch(/1 rue Test/);
    expect(body.text).toMatch(/Se désabonner : https:\/\/exemple-fictif.test\/stop\/abc/);
    expect(body.headers["List-Unsubscribe"]).toBe("<https://exemple-fictif.test/stop/abc>");
    expect(c.url + JSON.stringify(body)).not.toContain(KEY);
  });

  it("refuse un message incomplet (champ {{…}}, désinscription absente) sans appel ni consommation", async () => {
    const { sender, http, ledger } = build();
    expect(await sender.send(mail({ text: "Bonjour {{VOTRE_NOM}}" }))).toMatchObject({ ok: false, reason: "invalid" });
    expect(await sender.send(mail({ unsubscribeUrl: "" }))).toMatchObject({ ok: false, reason: "invalid" });
    expect(http.calls).toHaveLength(0);
    expect(ledger.entries).toHaveLength(0);
  });

  it("QUOTA : plafonds jour et mois bornés par l'offre gratuite ; atteint = arrêt propre, aucun appel", async () => {
    const { sender, http } = build({ ...ENV, RESEND_DAILY_CAP: "2", RESEND_MONTHLY_CAP: "99999" });
    expect((await sender.send(mail({ idempotencyKey: "a" }))).ok).toBe(true);
    expect((await sender.send(mail({ idempotencyKey: "b" }))).ok).toBe(true);
    const third = await sender.send(mail({ idempotencyKey: "c" }));
    expect(third).toMatchObject({ ok: false, reason: "quota" });
    expect(http.calls).toHaveLength(2);
    expect(loadIntegrationsConfig({ ...ENV, RESEND_DAILY_CAP: "5000" }).resend.dailyCap).toBe(100);
    expect(RESEND_DAY).toBe("resend.emails");
  });

  it("429 de Resend (quota ou débit) : pas de nouvelle tentative ; panne réseau : erreur propre", async () => {
    const q = build(ENV, () => reply(429, { name: "daily_quota_exceeded" }));
    expect(await q.sender.send(mail())).toMatchObject({ ok: false, reason: "quota" });
    expect(q.http.calls).toHaveLength(1);
    const down = new ResendEmailSender(loadIntegrationsConfig(ENV).resend, new QuotaGuard(new MemoryQuotaLedger(), quotaRules(loadIntegrationsConfig(ENV), 20)), async () => { throw new Error("réseau"); });
    expect(await down.send(mail())).toMatchObject({ ok: false, reason: "provider_error" });
  });

  it("le double de test reste en mémoire et déclare accepter la prospection ; l'émetteur par défaut la refuse", async () => {
    expect(new RecordingEmailSender().allowsColdOutreach).toBe(true);
    expect(new DisabledEmailSender().allowsColdOutreach).toBe(false);
  });
});
