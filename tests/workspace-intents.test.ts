import { describe, expect, it } from "vitest";
import { interpret } from "@/workspace/intents";
import { classOf, needsConfirmation, planNeedsConfirmation } from "@/workspace/policy";

const kinds = (t: string, ctx = {}) => interpret(t, ctx).intents.map((i) => i.kind);

describe("interprétation des demandes de l'utilisateur (exemples du cahier des charges)", () => {
  it("« Trouve 50 restaurants à Conakry. »", () => {
    const r = interpret("Trouve 50 restaurants à Conakry.");
    expect(r.understood).toBe(true);
    expect(r.intents).toHaveLength(1);
    expect(r.intents[0]).toMatchObject({ kind: "find_prospects", params: { count: 50, sector: "restaurant", city: "Conakry" } });
  });

  it("« Analyse les nouveaux prospects. »", () => {
    expect(interpret("Analyse les nouveaux prospects.").intents[0]).toMatchObject({ kind: "analyze_prospects", params: { scope: "new" } });
  });

  it("« Prépare les messages WhatsApp des 20 meilleurs prospects. »", () => {
    expect(interpret("Prépare les messages WhatsApp des 20 meilleurs prospects.").intents[0]).toMatchObject({ kind: "prepare_whatsapp", params: { count: 20, scope: "best" } });
  });

  it("« Recherche 100 entreprises en Europe et prépare une campagne email. » : deux étapes, la seconde sur le résultat de la première", () => {
    const r = interpret("Recherche 100 entreprises en Europe et prépare une campagne email.");
    expect(r.intents.map((i) => i.kind)).toEqual(["find_prospects", "prepare_email_campaign"]);
    expect(r.intents[0]!.params).toMatchObject({ count: 100, sector: "any", zone: "europe" });
    expect(r.intents[1]!.params).toMatchObject({ scope: "previous", zone: "europe" });
  });

  it("« Montre-moi les résultats de mes campagnes. »", () => {
    expect(kinds("Montre-moi les résultats de mes campagnes.")).toEqual(["show_campaign_results"]);
  });

  it("« Crée un site Internet pour ce prospect. »", () => {
    expect(interpret("Crée un site Internet pour ce prospect.").intents[0]).toMatchObject({ kind: "create_site", params: { scope: "context" } });
  });

  it("« Affiche mes ventes du mois. »", () => {
    expect(interpret("Affiche mes ventes du mois.").intents[0]).toMatchObject({ kind: "show_sales", params: { period: "month" } });
  });

  it("« Trouve 30 hôtels en Europe, analyse leurs sites et prépare une campagne de prospection. » : trois étapes enchaînées", () => {
    const r = interpret("Trouve 30 hôtels en Europe, analyse leurs sites et prépare une campagne de prospection.");
    expect(r.intents.map((i) => i.kind)).toEqual(["find_prospects", "analyze_prospects", "prepare_campaign"]);
    expect(r.intents[0]!.params).toMatchObject({ count: 30, sector: "hotel", zone: "europe" });
    expect(r.intents[1]!.params.scope).toBe("previous");
    expect(r.intents[2]!.params).toMatchObject({ scope: "previous", zone: "europe" });
  });
});

describe("compréhension et prudence", () => {
  it("ne devine jamais : une demande incomprise est déclarée non comprise", () => {
    for (const t of ["blablabla", "Quel temps fait-il ?", "", "   "]) {
      const r = interpret(t);
      expect(r.understood, t).toBe(false);
      expect(r.intents).toEqual([]);
    }
  });

  it("une seule étape incomprise annule tout le plan (rien n'est exécuté à moitié)", () => {
    expect(interpret("Trouve 10 hôtels à Conakry et fais quelque chose de vague").understood).toBe(false);
  });

  it("reconnaît un pays et distingue pays, ville et zone", () => {
    expect(interpret("Trouve 20 restaurants en France").intents[0]!.params).toMatchObject({ country: { code: "FR" }, sector: "restaurant" });
    expect(interpret("Trouve 20 restaurants à Lyon").intents[0]!.params).toMatchObject({ city: "Lyon" });
    expect(interpret("Trouve 20 restaurants à Lyon").intents[0]!.params.zone).toBeUndefined();
  });

  it("utilise la zone sélectionnée dans l'interface quand la demande n'en cite pas", () => {
    expect(interpret("Trouve 10 pharmacies à Dakar", { zone: "africa" }).intents[0]!.params.zone).toBe("africa");
    expect(interpret("Trouve 10 pharmacies en Europe", { zone: "africa" }).intents[0]!.params.zone).toBe("europe"); // la demande prime
  });

  it("le pays choisi dans le panneau sert de défaut, mais la demande prime", () => {
    const fr = { code: "FR", name: "France" };
    expect(interpret("Trouve 10 restaurants à Lyon", { country: fr }).intents[0]!.params.country).toEqual(fr);
    expect(interpret("Trouve 10 restaurants au Sénégal", { country: fr }).intents[0]!.params.country?.code).toBe("SN");
    expect(interpret("Trouve 10 restaurants en Europe", { country: fr }).intents[0]!.params.country).toBeUndefined(); // une zone citée annule le défaut
  });

  it("signale un secteur que Prospector ne prend pas en charge au lieu de l'inventer", () => {
    const p = interpret("Trouve 30 agences de voyage à Conakry").intents[0]!.params;
    expect(p.sector).toBeUndefined();
    expect(p.unsupportedSector).toBe("agences de voyage");
  });

  it("distingue préparer et lancer une campagne : lancer est une action sensible", () => {
    expect(kinds("Prépare une campagne email pour mes prospects en Europe")).toEqual(["prepare_email_campaign"]);
    expect(kinds("Lance la campagne email")).toEqual(["send_email_campaign"]);
    expect(kinds("Envoie les e-mails de la campagne")).toEqual(["send_email_campaign"]);
  });

  it("comprend l'aide, les tâches, les agents et la liste des prospects", () => {
    expect(kinds("Que peux-tu faire ?")).toEqual(["help"]);
    expect(kinds("Montre les tâches en cours")).toEqual(["show_tasks"]);
    expect(kinds("Quel est le statut des agents ?")).toEqual(["show_agents"]);
    expect(kinds("Combien de prospects j'ai ?")).toEqual(["show_prospects"]);
  });
});

describe("autorisations : lecture, préparation, exécution, action sensible", () => {
  const free = { paidProvider: false };
  it("classe chaque action", () => {
    expect(classOf({ kind: "show_sales" }, free)).toBe("read");
    expect(classOf({ kind: "prepare_whatsapp" }, free)).toBe("prepare");
    expect(classOf({ kind: "analyze_prospects" }, free)).toBe("execute");
    expect(classOf({ kind: "send_email_campaign" }, free)).toBe("sensitive");
  });

  it("une recherche sur source payante est une dépense : sensible", () => {
    expect(classOf({ kind: "find_prospects" }, free)).toBe("execute");
    expect(classOf({ kind: "find_prospects" }, { paidProvider: true })).toBe("sensitive");
  });

  it("seules les actions sensibles exigent une confirmation, pas les petites opérations internes", () => {
    expect(needsConfirmation("read")).toBe(false);
    expect(needsConfirmation("prepare")).toBe(false);
    expect(needsConfirmation("execute")).toBe(false);
    expect(needsConfirmation("sensitive")).toBe(true);
    expect(planNeedsConfirmation([{ kind: "find_prospects" }, { kind: "analyze_prospects" }], free)).toBe(false);
    expect(planNeedsConfirmation([{ kind: "find_prospects" }, { kind: "send_email_campaign" }], free)).toBe(true);
    expect(planNeedsConfirmation([{ kind: "find_prospects" }], { paidProvider: true })).toBe(true);
  });
});
