import { describe, expect, it } from "vitest";
import { DisabledEmailSender, RecordingEmailSender, createEmailSender, validateOutgoing, type OutgoingEmail } from "@/workspace/email-sender";
import { countTodo, evaluateReadiness, type ReadinessItem } from "@/workspace/readiness";

const item = (env: Record<string, string | undefined>, id: string): ReadinessItem => evaluateReadiness(env).flatMap((s) => s.items).find((i) => i.id === id)!;

describe("état de préparation : rien d'inventé", () => {
  it("environnement vide : identité, source réelle, fournisseur e-mail sont à renseigner ; aucune valeur affichée", () => {
    const s = evaluateReadiness({});
    expect(item({}, "sender_name")).toMatchObject({ status: "todo", value: undefined });
    expect(item({}, "agency_name")).toMatchObject({ status: "todo", value: undefined });
    expect(item({}, "prospector_source").status).toBe("test");
    expect(item({}, "email_provider").status).toBe("todo");
    expect(item({}, "email_sending")).toMatchObject({ status: "off", value: "Désactivé" });
    expect(countTodo(s)).toBeGreaterThan(5);
  });

  it("identité configurée : valeurs non secrètes affichées, statut ok", () => {
    const env = { OUTREACH_SENDER_NAME: "Awa", OUTREACH_AGENCY_NAME: "Agence Test" };
    expect(item(env, "sender_name")).toMatchObject({ status: "ok", value: "Awa" });
    expect(item(env, "agency_name")).toMatchObject({ status: "ok", value: "Agence Test" });
  });

  it("une clé secrète n'est JAMAIS renvoyée, seulement signalée présente", () => {
    const secret = "sk_live_TRES_SECRETE_123456789";
    const env = { EMAIL_API_KEY: secret, GOOGLE_PLACES_API_KEY: secret, PROSPECTOR_PROVIDER: "google_places", ASSISTANT_LLM_PROVIDER: "x", ASSISTANT_LLM_API_KEY: secret };
    expect(JSON.stringify(evaluateReadiness(env))).not.toContain(secret);
    expect(item(env, "email_key").status).toBe("manual");
    expect(item(env, "prospector_source").status).toBe("ok");
  });

  it("source Google Places sans clé : à renseigner ; adresses invalides refusées ; l'envoi reste désactivé même tout configuré", () => {
    expect(item({ PROSPECTOR_PROVIDER: "google_places" }, "prospector_source").status).toBe("todo");
    expect(item({ EMAIL_FROM_ADDRESS: "pas-un-mail" }, "email_from").status).toBe("todo");
    const full = { EMAIL_PROVIDER: "resend", EMAIL_API_KEY: "k".repeat(20), EMAIL_FROM_ADDRESS: "a@exemple.test", EMAIL_REPLY_TO: "b@exemple.test", OUTREACH_POSTAL_ADDRESS: "1 rue Test" };
    expect(item(full, "email_from").status).toBe("ok");
    expect(item(full, "email_provider").status).toBe("manual");
    expect(item(full, "email_sending").status).toBe("off");
    expect(item({ EMAIL_PROVIDER: "inconnu" }, "email_provider").status).toBe("todo");
  });
});

const mail = (over: Partial<OutgoingEmail> = {}): OutgoingEmail => ({ to: "dest@exemple-fictif.test", from: "moi@exemple-fictif.test", replyTo: "moi@exemple-fictif.test", subject: "Bonjour", text: "Message", unsubscribeUrl: "https://exemple-fictif.test/stop/abc", postalAddress: "1 rue Test", idempotencyKey: "k1", ...over });

describe("port d'envoi d'e-mails : aucun envoi réel", () => {
  it("l'émetteur par défaut refuse tout", async () => {
    const s = createEmailSender();
    expect(s).toBeInstanceOf(DisabledEmailSender);
    expect(s.canSend).toBe(false);
    expect(await s.send(mail())).toMatchObject({ ok: false, reason: "disabled" });
  });

  it("validation : désinscription, adresse postale, champs à compléter, adresses", () => {
    expect(validateOutgoing(mail())).toEqual([]);
    expect(validateOutgoing(mail({ unsubscribeUrl: "" }))).toContain("lien de désinscription (https) absent");
    expect(validateOutgoing(mail({ postalAddress: " " }))).toContain("adresse postale de l'agence absente");
    expect(validateOutgoing(mail({ text: "Bonjour {{VOTRE_NOM}}" }))).toContain("le message contient encore des champs à compléter");
    expect(validateOutgoing(mail({ to: "x" }))).toContain("adresse du destinataire invalide");
  });

  it("le double de test valide, mémorise et empêche les doublons, sans rien envoyer", async () => {
    const s = new RecordingEmailSender();
    expect(await s.send(mail({ unsubscribeUrl: "" }))).toMatchObject({ ok: false, reason: "invalid" });
    expect(await s.send(mail())).toMatchObject({ ok: true });
    expect(await s.send(mail())).toMatchObject({ ok: false, reason: "duplicate" });
    expect(s.sent).toHaveLength(1);
  });
});
