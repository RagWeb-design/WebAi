import { describe, expect, it } from "vitest";
import { classifySector, SECTOR_CONFIDENCE_THRESHOLD } from "@/agents/prospector/classify";
import { findDuplicate, type Comparable } from "@/agents/prospector/dedupe";
import { classifyWebPresence, distanceMeters, nameSimilarity, normalizeName, normalizePhone } from "@/agents/prospector/normalize";

describe("normalizeName", () => {
  it("retire accents, ponctuation et formes juridiques", () => {
    expect(normalizeName("Ets. Éxemple  BTP SARL")).toBe("exemple btp");
    expect(normalizeName("Café  d'Exemple!")).toBe("cafe d exemple");
  });
  it("mesure la proximité de deux noms", () => {
    expect(nameSimilarity("restaurant le palmier", "resto le palmier")).toBeGreaterThanOrEqual(0.5);
    expect(nameSimilarity("garage auto plus", "pharmacie centrale")).toBe(0);
    expect(nameSimilarity("", "x")).toBe(0);
  });
});

describe("normalizePhone (Guinée, +224)", () => {
  it.each([
    ["622 12 34 56", "+224622123456"],
    ["622.12.34.56", "+224622123456"],
    ["224622123456", "+224622123456"],
    ["00224622123456", "+224622123456"],
    ["+224 622 12 34 56", "+224622123456"],
    ["+33 6 12 34 56 78", "+33612345678"],
  ])("normalise %s", (raw, expected) => {
    expect(normalizePhone(raw)).toBe(expected);
  });
  it.each(["", "123", "abcdefghi", "62212345", "+0123456", undefined])("refuse %s plutôt qu'inventer", (raw) => {
    expect(normalizePhone(raw as string | undefined)).toBeNull();
  });
});

describe("classifyWebPresence", () => {
  it("reconnaît un vrai site et en tire le domaine", () => {
    expect(classifyWebPresence("https://www.garage-exemple.example/contact")).toMatchObject({
      websiteDomain: "garage-exemple.example",
      facebookUrl: null,
      insecure: false,
    });
  });
  it("signale un site en http", () => {
    expect(classifyWebPresence("http://clinique-exemple.example").insecure).toBe(true);
  });
  it("traite une page Facebook comme l'absence de site", () => {
    const r = classifyWebPresence("https://www.facebook.com/pharmacie.exemple");
    expect(r.websiteUrl).toBeNull();
    expect(r.websiteDomain).toBeNull();
    expect(r.facebookUrl).toContain("facebook.com/pharmacie.exemple");
  });
  it("ne retient pas les autres réseaux ou liens de messagerie comme site", () => {
    for (const u of ["https://instagram.com/x", "https://wa.me/224600000000", "https://linktr.ee/x"]) {
      expect(classifyWebPresence(u)).toMatchObject({ websiteUrl: null, facebookUrl: null });
    }
  });
  it("tolère un domaine sans schéma et rejette les valeurs invalides", () => {
    expect(classifyWebPresence("exemple.example").websiteDomain).toBe("exemple.example");
    expect(classifyWebPresence("pas un site").websiteUrl).toBeNull();
    expect(classifyWebPresence("ftp://exemple.example").websiteUrl).toBeNull();
    expect(classifyWebPresence(undefined).websiteUrl).toBeNull();
  });
});

describe("classifySector", () => {
  it("fait confiance à un type connu confirmé par le nom", () => {
    expect(classifySector(["restaurant"], "restaurant le palmier")).toEqual({ sector: "restaurant", confidence: 0.95 });
  });
  it("accepte un type connu sans confirmation", () => {
    expect(classifySector(["car_repair"], "chez moussa")).toEqual({ sector: "auto", confidence: 0.85 });
  });
  it("baisse la confiance quand le nom contredit le type", () => {
    const g = classifySector(["restaurant"], "garage central");
    expect(g.confidence).toBeLessThan(SECTOR_CONFIDENCE_THRESHOLD);
  });
  it("utilise le nom seul avec une confiance moyenne", () => {
    expect(classifySector([], "clinique de la paix")).toEqual({ sector: "health", confidence: 0.6 });
  });
  it("répond « inconnu » plutôt que de deviner", () => {
    expect(classifySector(["point_of_interest"], "chez moussa")).toEqual({ sector: "unknown", confidence: 0 });
  });
});

describe("findDuplicate", () => {
  const base = (over: Partial<Comparable> = {}): Comparable => ({
    source: "fixture", sourceId: "a", normalizedName: "restaurant le palmier", city: "Conakry",
    phone: "+224600000101", websiteDomain: null, lat: 9.5, lng: -13.7, ...over,
  });
  const existing = [base()];

  it("repère le même identifiant de source", () => {
    expect(findDuplicate(base({ normalizedName: "autre" }), existing)?.reason).toBe("same_source_id");
  });
  it("repère le même nom dans la même ville, mais pas dans une autre ville (chaîne)", () => {
    const other = base({ sourceId: "b", phone: null, lat: null, lng: null });
    expect(findDuplicate(other, existing)?.reason).toBe("same_name_and_city");
    expect(findDuplicate({ ...other, city: "Kindia" }, existing)).toBeNull();
  });
  it("repère un téléphone partagé seulement si les noms sont proches", () => {
    const close = base({ sourceId: "c", normalizedName: "resto le palmier", city: "Conakry", lat: null, lng: null });
    expect(findDuplicate(close, existing)?.reason).toBe("same_phone");
    const far = base({ sourceId: "d", normalizedName: "pharmacie centrale", lat: null, lng: null });
    expect(findDuplicate(far, existing)).toBeNull();
    // même nom et même téléphone dans deux villes : deux succursales
    const branch = base({ sourceId: "g", city: "Kindia", lat: null, lng: null });
    expect(findDuplicate(branch, existing)).toBeNull();
  });
  it("repère le même domaine seulement si les noms sont proches", () => {
    const e = [base({ phone: null, websiteDomain: "palmier.example", lat: null, lng: null })];
    const dup = base({ sourceId: "e", phone: null, normalizedName: "le palmier restaurant", websiteDomain: "palmier.example", lat: null, lng: null });
    expect(findDuplicate(dup, e)?.reason).toBe("same_domain");
    expect(findDuplicate({ ...dup, city: "Kindia" }, e)).toBeNull(); // autre ville : succursale
    expect(findDuplicate({ ...dup, normalizedName: "garage central" }, e)).toBeNull();
  });
  it("repère un même lieu à moins de 50 m avec un nom proche", () => {
    const e = [base({ phone: null })];
    const near = base({ sourceId: "f", phone: null, normalizedName: "le palmier restaurant", city: "Autre", lat: 9.50002, lng: -13.70002 });
    expect(findDuplicate(near, e)?.reason).toBe("same_location");
    expect(findDuplicate({ ...near, lat: 9.51, lng: -13.7 }, e)).toBeNull();
  });
  it("ne signale rien quand rien ne correspond", () => {
    expect(findDuplicate(base({ sourceId: "z", normalizedName: "ecole horizon", phone: "+224600000999", city: "Kindia", lat: 10, lng: -12 }), existing)).toBeNull();
  });
});

describe("distanceMeters", () => {
  it("donne environ 111 km pour un degré de latitude", () => {
    expect(distanceMeters(9, -13, 10, -13)).toBeGreaterThan(110_000);
    expect(distanceMeters(9, -13, 10, -13)).toBeLessThan(112_000);
    expect(distanceMeters(9, -13, 9, -13)).toBe(0);
  });
});
