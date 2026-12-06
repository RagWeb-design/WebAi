import { describe, expect, it } from "vitest";
import { interpret } from "@/workspace/intents";

describe("règles : nombres en lettres et formulations de lieu (gratuit, sans modèle)", () => {
  const find = (t: string) => interpret(t, { zone: "all" }).intents[0]!;
  it("nombres en lettres : « une douzaine », « dix », « vingtaine »", () => {
    expect(find("Trouve une douzaine de restaurants à Conakry").params).toMatchObject({ count: 12, city: "Conakry", sector: "restaurant" });
    expect(find("Cherche cinq hôtels à Labé").params.count).toBe(5);
    expect(find("Prépare des messages WhatsApp pour mes dix meilleurs prospects").params).toMatchObject({ count: 10, scope: "best" });
    expect(find("Trouve une vingtaine de garages à Kindia").params.count).toBe(20);
  });
  it("un chiffre écrit en chiffres l'emporte ; aucun nombre : aucun nombre inventé", () => {
    expect(find("Trouve 7 restaurants à Conakry").params.count).toBe(7);
    expect(find("Trouve des restaurants à Conakry").params.count).toBeUndefined();
  });
  it("villes introduites par « autour d'… », « près de … », « du côté de … », « vers … »", () => {
    expect(find("Cherche-moi des hôtels autour d'Abidjan").params.city).toBe("Abidjan");
    expect(find("Trouve des pharmacies près de Kindia").params.city).toBe("Kindia");
    expect(find("Trouve des restos du côté de Labé").params.city).toBe("Labé");
    expect(find("Trouve des garages vers Boké").params.city).toBe("Boké");
    expect(find("Trouve 5 restaurants à Conakry").params.city).toBe("Conakry"); // forme existante inchangée
  });
  it("une demande sans lieu reste incomplète (aucun lieu inventé) ; une demande non reconnue reste non comprise", () => {
    expect(find("Trouve 5 restaurants").params.city).toBeUndefined();
    expect(interpret("Quel temps fait-il demain ?").understood).toBe(false);
  });
});
