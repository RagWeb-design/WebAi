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
    const env = { RESEND_API_KEY: secret, HUNTER_API_KEY: secret, GOOGLE_PLACES_API_KEY: secret, PROSPECTOR_PROVIDER: "google_places", ASSISTANT_LLM_PROVIDER: "groq", ASSISTANT_LLM_API_KEY: secret, ASSISTANT_LLM_ENABLED: "true", ASSISTANT_LLM_MODEL: "modele-test", HUNTER_ENABLED: "true", EMAIL_SENDING_ENABLED: "true" };
    expect(JSON.stringify(evaluateReadiness(env))).not.toContain(secret);
    expect(item(env, "email_key").status).toBe("manual");
    expect(item(env, "prospector_source").status).toBe("ok");
  });

  it("source Google Places sans clé : à renseigner ; adresses invalides refusées ; l'envoi reste désactivé même tout configuré", () => {
    expect(item({ PROSPECTOR_PROVIDER: "google_places" }, "prospector_source").status).toBe("todo");
    expect(item({ EMAIL_FROM_ADDRESS: "pas-un-mail" }, "email_from").status).toBe("todo");
    const full = { EMAIL_PROVIDER: "resend", RESEND_API_KEY: "k".repeat(20), EMAIL_FROM_ADDRESS: "a@exemple.test", EMAIL_REPLY_TO: "b@exemple.test", OUTREACH_POSTAL_ADDRESS: "1 rue Test" };
    expect(item(full, "email_from").status).toBe("ok");
    expect(item(full, "email_provider").status).toBe("manual");
    expect(item(full, "email_sending").status).toBe("off"); // interrupteur EMAIL_SENDING_ENABLED absent
    expect(item({ EMAIL_PROVIDER: "inconnu" }, "email_provider").status).toBe("todo");
  });
});

describe("architecture gratuite : états affichés", () => {
  const key = "k".repeat(20);
  it("OpenStreetMap : source réelle gratuite avec plafond et cache ; Google reste signalé comme payant", () => {
    const osm = item({ PROSPECTOR_PROVIDER: "openstreetmap", OVERPASS_DAILY_REQUEST_CAP: "30" }, "prospector_source");
    expect(osm).toMatchObject({ status: "ok", value: "OpenStreetMap / Overpass (gratuit)" });
    expect(osm.detail).toMatch(/30 requêtes par jour/);
    expect(item({ PROSPECTOR_PROVIDER: "google_places", GOOGLE_PLACES_API_KEY: key }, "prospector_source").value).toMatch(/PAYANT/);
    expect(item({}, "overpass_policy").status).toBe("manual");
  });
  it("modèle de langage : désactivé par défaut ; clé sans interrupteur = à renseigner ; tout présent = ok (aucun modèle codé en dur)", () => {
    expect(item({}, "assistant_llm")).toMatchObject({ status: "off" });
    const partial = item({ ASSISTANT_LLM_API_KEY: key }, "assistant_llm");
    expect(partial.status).toBe("todo");
    expect(partial.detail).toMatch(/ASSISTANT_LLM_ENABLED/);
    expect(partial.detail).toMatch(/ASSISTANT_LLM_MODEL/);
    expect(item({ ASSISTANT_LLM_PROVIDER: "groq", ASSISTANT_LLM_API_KEY: key, ASSISTANT_LLM_MODEL: "m", ASSISTANT_LLM_ENABLED: "true" }, "assistant_llm").status).toBe("ok");
  });
  it("Hunter : désactivé par défaut, plafond borné à 50 affiché", () => {
    expect(item({}, "hunter").status).toBe("off");
    const on = item({ HUNTER_API_KEY: key, HUNTER_ENABLED: "true", HUNTER_MONTHLY_CREDITS_CAP: "999" }, "hunter");
    expect(on).toMatchObject({ status: "ok" });
    expect(on.value).toMatch(/50 crédits\/mois/);
  });
  it("Resend : la politique sur la prospection à froid est affichée ; l'envoi reste désactivé sans interrupteur", () => {
    expect(item({}, "email_policy").detail).toMatch(/interdit la prospection à froid/);
    expect(item({}, "email_sending").status).toBe("off");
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
