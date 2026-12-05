import { describe, expect, it } from "vitest";
import {
  ZONE_IDS, ZONE_LABEL, channelForCountry, channelOfZone, countriesOf, findCountryInText, findZoneInText, modeOfSelection, selectionCovers, splitByChannel, zoneOfCountry,
} from "@/workspace/zones";

describe("zones : le pays enregistré détermine la zone", () => {
  it("classe les pays dans leur zone", () => {
    expect(zoneOfCountry("GN")).toBe("africa");
    expect(zoneOfCountry("fr")).toBe("europe"); // insensible à la casse
    expect(zoneOfCountry("US")).toBe("north_america");
    expect(zoneOfCountry("BR")).toBe("south_america");
    expect(zoneOfCountry("JP")).toBe("asia");
    expect(zoneOfCountry("TR")).toBe("asia"); // transcontinental : Asie
    expect(zoneOfCountry("AU")).toBe("oceania");
  });

  it("un pays absent ou inconnu n'a AUCUNE zone (jamais deviné)", () => {
    expect(zoneOfCountry(null)).toBeNull();
    expect(zoneOfCountry("")).toBeNull();
    expect(zoneOfCountry("ZZ")).toBeNull();
    expect(channelForCountry(null).kind).toBe("unqualified");
    expect(channelForCountry("ZZ").kind).toBe("unqualified");
  });

  it("aucun pays n'appartient à deux zones et les codes sont valides", () => {
    const seen = new Map<string, string>();
    for (const z of ZONE_IDS) for (const c of countriesOf(z)) {
      expect(c.code).toMatch(/^[A-Z]{2}$/);
      expect(seen.get(c.code), `${c.code} dans ${z} et ${seen.get(c.code)}`).toBeUndefined();
      seen.set(c.code, z);
    }
    expect(countriesOf("africa")).toHaveLength(54);
  });
});

describe("canal : Afrique = WhatsApp manuel, autres zones = e-mail", () => {
  it("applique la règle sans ambiguïté", () => {
    expect(channelOfZone("africa")).toBe("whatsapp_manual");
    for (const z of ZONE_IDS.filter((z) => z !== "africa")) expect(channelOfZone(z), z).toBe("email");
    expect(channelForCountry("SN")).toEqual({ kind: "channel", zone: "africa", channel: "whatsapp_manual" });
    expect(channelForCountry("DE")).toEqual({ kind: "channel", zone: "europe", channel: "email" });
  });

  it("une campagne multi-zones est scindée selon le pays de CHAQUE entreprise, pas selon la langue ou le nom", () => {
    const items = [
      { name: "Hôtel de Paris à Dakar", countryCode: "SN" }, // nom français, pays africain : WhatsApp
      { name: "Boulangerie Conakry", countryCode: "FR" }, // nom africain, pays français : e-mail
      { name: "Sans pays", countryCode: null },
      { name: "Tokyo Bar", countryCode: "JP" },
    ];
    const r = splitByChannel(items);
    expect(r.whatsapp_manual.map((x) => x.name)).toEqual(["Hôtel de Paris à Dakar"]);
    expect(r.email.map((x) => x.name)).toEqual(["Boulangerie Conakry", "Tokyo Bar"]);
    expect(r.unqualified.map((x) => x.name)).toEqual(["Sans pays"]);
  });

  it("annonce le mode de la sélection", () => {
    expect(modeOfSelection("africa").channels).toEqual(["whatsapp_manual"]);
    expect(modeOfSelection("africa").label).toBe("Mode Afrique");
    expect(modeOfSelection("europe").channels).toEqual(["email"]);
    expect(modeOfSelection("all").channels).toEqual(["whatsapp_manual", "email"]);
  });

  it("la sélection couvre les pays de sa zone seulement", () => {
    expect(selectionCovers("africa", "GN")).toBe(true);
    expect(selectionCovers("africa", "FR")).toBe(false);
    expect(selectionCovers("all", "FR")).toBe(true);
    expect(selectionCovers("all", null)).toBe(false);
    expect(ZONE_LABEL.all).toBe("Toutes les zones");
  });
});

describe("lecture des zones et pays dans une demande", () => {
  it("reconnaît les zones (accents et casse indifférents)", () => {
    expect(findZoneInText("Recherche 100 entreprises en Europe")).toBe("europe");
    expect(findZoneInText("des hôtels en AFRIQUE")).toBe("africa");
    expect(findZoneInText("amérique du nord")).toBe("north_america");
    expect(findZoneInText("Amérique du Sud")).toBe("south_america");
    expect(findZoneInText("en Océanie")).toBe("oceania");
    expect(findZoneInText("dans toutes les zones")).toBe("all");
    expect(findZoneInText("des restaurants à Conakry")).toBeNull();
  });

  it("reconnaît un pays par son nom français, le plus long d'abord", () => {
    expect(findCountryInText("hôtels en France")?.code).toBe("FR");
    expect(findCountryInText("restaurants au Sénégal")?.code).toBe("SN");
    expect(findCountryInText("pharmacies en Guinée-Bissau")?.code).toBe("GW"); // pas « Guinée »
    expect(findCountryInText("en Guinée équatoriale")?.code).toBe("GQ");
    expect(findCountryInText("rien ici")).toBeNull();
  });
});
