import { describe, expect, it } from "vitest";
import { WA_STATUSES, WA_STATUS_LABEL, deriveWaStatus, isExcluded } from "@/workspace/contact-status";
import { MAX_PREFILL_CHARS, buildWhatsAppLink, findPlaceholders, toInternationalPhone } from "@/workspace/whatsapp";

describe("lien WhatsApp : ouvre la conversation, n'envoie jamais", () => {
  it("normalise le numéro au format international et préremplit le message", () => {
    const r = buildWhatsAppLink("+224 622 12 34 56", "Bonjour Salon Exemple, j'ai vu votre site.");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.phone).toBe("+224622123456");
      expect(r.digits).toBe("224622123456");
      expect(r.url).toBe(`https://wa.me/224622123456?text=${encodeURIComponent("Bonjour Salon Exemple, j'ai vu votre site.")}`);
      expect(r.url).not.toContain("+"); // wa.me exige des chiffres seulement
    }
  });

  it("accepte un numéro local guinéen et le préfixe 00", () => {
    expect(toInternationalPhone("622123456")).toBe("+224622123456");
    expect(toInternationalPhone("00224622123456")).toBe("+224622123456");
  });

  it("refuse sans inventer : numéro absent, invalide ou message vide", () => {
    expect(buildWhatsAppLink(null, "x")).toMatchObject({ ok: false, reason: expect.stringMatching(/Aucun numéro/) });
    expect(buildWhatsAppLink("   ", "x").ok).toBe(false);
    expect(buildWhatsAppLink("abc", "x")).toMatchObject({ ok: false, reason: expect.stringMatching(/valide/) });
    expect(buildWhatsAppLink("12", "x").ok).toBe(false);
    expect(buildWhatsAppLink("+224622123456", "   ")).toMatchObject({ ok: false, reason: expect.stringMatching(/vide/) });
  });

  it("encode correctement les caractères spéciaux et borne les très longs messages", () => {
    const r = buildWhatsAppLink("+224622123456", "Prix : 1 000 € & plus ? #promo\nLigne 2");
    expect(r.ok && r.url.includes("%26") && r.url.includes("%0A") && r.url.includes("%23")).toBe(true);
    const long = buildWhatsAppLink("+224622123456", "a".repeat(MAX_PREFILL_CHARS + 500));
    expect(long.ok && long.truncated).toBe(true);
    expect(long.ok && decodeURIComponent(long.url.split("text=")[1]!).length).toBe(MAX_PREFILL_CHARS);
  });
});

describe("messages à trous : jamais envoyés tels quels", () => {
  it("repère les champs à compléter laissés par Outreach", () => {
    expect(findPlaceholders("Bonjour, ici {{VOTRE_NOM}} ({{NOM_DE_L_AGENCE}}), {{VOTRE_NOM}} encore")).toEqual(["{{VOTRE_NOM}}", "{{NOM_DE_L_AGENCE}}"]);
    expect(findPlaceholders("Bonjour Awa, voici notre proposition.")).toEqual([]);
    expect(findPlaceholders(null)).toEqual([]);
  });
});

describe("statuts de contact : dérivés, jamais présumés", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const base = { outreachStatus: null, hasWhatsAppMessage: false, openedAt: null, sentAt: null, now } as const;
  const days = (n: number) => new Date(now.getTime() - n * 86_400_000);

  it("expose les sept statuts demandés", () => {
    expect(WA_STATUSES).toHaveLength(7);
    expect(Object.values(WA_STATUS_LABEL)).toEqual(["Message à préparer", "Message préparé", "WhatsApp ouvert", "Contacté manuellement", "Réponse reçue", "Sans réponse", "À relancer"]);
  });

  it("sans message : à préparer ; avec message : préparé", () => {
    expect(deriveWaStatus(base)).toBe("to_prepare");
    expect(deriveWaStatus({ ...base, outreachStatus: "new" })).toBe("to_prepare");
    expect(deriveWaStatus({ ...base, hasWhatsAppMessage: true })).toBe("prepared");
    expect(deriveWaStatus({ ...base, outreachStatus: "validated" })).toBe("prepared");
  });

  it("l'ouverture de WhatsApp n'est PAS un envoi : « WhatsApp ouvert », jamais « contacté »", () => {
    expect(deriveWaStatus({ ...base, hasWhatsAppMessage: true, openedAt: days(1) })).toBe("whatsapp_opened");
  });

  it("« contacté » vient uniquement de la déclaration humaine ; sans réponse après 7 jours", () => {
    expect(deriveWaStatus({ ...base, outreachStatus: "sent_manually", sentAt: days(2) })).toBe("contacted_manually");
    expect(deriveWaStatus({ ...base, outreachStatus: "sent_manually", sentAt: days(7) })).toBe("contacted_manually"); // 7 jours pile : pas encore
    expect(deriveWaStatus({ ...base, outreachStatus: "sent_manually", sentAt: days(8) })).toBe("no_reply");
    expect(deriveWaStatus({ ...base, outreachStatus: "sent_manually", sentAt: null })).toBe("contacted_manually");
  });

  it("réponse et relance l'emportent sur le reste", () => {
    expect(deriveWaStatus({ ...base, outreachStatus: "reply_received", openedAt: days(1), hasWhatsAppMessage: true })).toBe("reply_received");
    expect(deriveWaStatus({ ...base, outreachStatus: "interested" })).toBe("reply_received");
    expect(deriveWaStatus({ ...base, outreachStatus: "to_follow_up", sentAt: days(20) })).toBe("to_follow_up");
  });

  it("les prospects en refus ou opposition sont exclus de la prospection", () => {
    expect(isExcluded("refused")).toBe(true);
    expect(isExcluded("do_not_contact")).toBe(true);
    expect(isExcluded("sent_manually")).toBe(false);
    expect(isExcluded(null)).toBe(false);
  });
});
