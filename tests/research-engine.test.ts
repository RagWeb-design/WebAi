import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMPLETENESS_FIELDS } from "@/agents/business-research/completeness";
import { BUILDER_OUTPUT_VERSION, DOSSIER_SCHEMA_VERSION, InvalidDossierError, SECTION_IDS, builderOutputSchema, validateDossier } from "@/agents/business-research/dossier";
import { researchBusiness } from "@/agents/business-research/engine";
import { fetcherFor, startFixtureServer, subjectOf, type FixtureServer } from "./helpers/research";

let fx: FixtureServer;
beforeAll(async () => { fx = await startFixtureServer(); });
afterAll(async () => { await fx.close(); });

const run = (subject = subjectOf(), over: { providers?: string[]; maxPages?: number } = {}) =>
  researchBusiness(subject, { fetcher: fetcherFor(fx), options: { providers: ["internal", "website"], ...over }, now: () => new Date("2026-12-01T10:00:00Z") });
const site = (h: string) => `https://${h}.fixture.test/`;
const fact = (d: Awaited<ReturnType<typeof run>>["dossier"], key: string) => d.facts.filter((f) => f.key === key);

describe("Business Research : dossier d'une entreprise bien documentée", () => {
  it("produit un dossier valide, complet, avec les 12 sections", async () => {
    const { dossier: d } = await run(subjectOf({ websiteUrl: site("vitrine"), prospectSource: "fixture", phoneE164: "+224611001122" }));
    expect(d.schema_version).toBe(DOSSIER_SCHEMA_VERSION);
    expect(() => validateDossier(JSON.parse(JSON.stringify(d)))).not.toThrow();
    expect(d.completeness.status).toBe("complete");
    expect(d.completeness.score).toBeGreaterThanOrEqual(65);
    expect(Object.keys(d.profile)).toEqual([...SECTION_IDS]);
    expect(d.profile.products_services.items.some((i) => i.value.includes("Poulet yassa"))).toBe(true);
    expect(d.profile.digital_presence.items.some((i) => i.label === "WhatsApp")).toBe(true);
    expect(d.profile.observed_strengths.items.length).toBeGreaterThan(0);
    expect(d.profile.commercial_opportunities.items.map((i) => i.label)).not.toContain("Pas de site propre connu");
    expect(d.profile.site_recommendations.items.map((i) => i.label)).toContain("Appel à l'action principal");
  });

  it("chaque fait confirmé a au moins une preuve citant une source existante et un extrait", async () => {
    const { dossier: d } = await run(subjectOf({ websiteUrl: site("vitrine") }));
    const refs = new Set(d.sources.map((s) => s.ref));
    const confirmed = d.facts.filter((f) => f.status === "CONFIRMED");
    expect(confirmed.length).toBeGreaterThan(20);
    for (const f of confirmed) {
      expect(f.evidence.length, f.key).toBeGreaterThan(0);
      for (const e of f.evidence) {
        expect(refs.has(e.sourceRef)).toBe(true);
        expect(e.snippet.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("les informations inconnues n'ont ni valeur ni preuve et portent une raison", async () => {
    const { dossier: d } = await run(subjectOf({ websiteUrl: site("vitrine") }));
    const unknown = d.facts.filter((f) => f.status === "UNKNOWN");
    expect(unknown.length).toBeGreaterThan(0);
    for (const f of unknown) {
      expect(f.value).toBeNull();
      expect(f.evidence).toEqual([]);
      expect(f.unknownReason).toBeTruthy();
      expect(f.confidence).toBe(0);
    }
    expect(unknown.map((f) => f.key)).toContain("market.competition");
  });

  it("une hypothèse cite ses fondements, reste sous 0,75 et ne remplace jamais un fait confirmé", async () => {
    const { dossier: d } = await run(subjectOf({ websiteUrl: site("vitrine") }));
    const inferred = d.facts.filter((f) => f.status === "INFERRED");
    for (const f of inferred) {
      expect(f.basis.length).toBeGreaterThan(0);
      expect(f.confidence).toBeLessThanOrEqual(0.75);
      if (!["offer.service", "offer.product", "contact.phone"].includes(f.key)) {
        const sameKeyConfirmed = d.facts.filter((c) => c.key === f.key && c.status === "CONFIRMED");
        if (["identity.sector", "brand.tone", "brand.positioning", "brand.style"].includes(f.key)) expect(sameKeyConfirmed.length).toBe(0);
      }
    }
    // le secteur est confirmé par les données structurées : jamais d'hypothèse concurrente
    expect(fact(d, "identity.sector").map((f) => f.status)).toEqual(["CONFIRMED"]);
  });

  it("la sortie du Builder est versionnée, conforme et cohérente avec les faits", async () => {
    const { dossier: d } = await run(subjectOf({ websiteUrl: site("vitrine") }));
    const b = d.builder_output;
    expect(b.version).toBe(BUILDER_OUTPUT_VERSION);
    expect(() => builderOutputSchema.parse(JSON.parse(JSON.stringify(b)))).not.toThrow();
    for (const k of ["business_profile", "brand_identity", "target_audience", "products", "services", "business_description", "contact_information", "visual_direction", "website_content", "recommended_pages", "calls_to_action", "verified_facts", "inferred_facts", "missing_information", "source_references"]) {
      expect(b, k).toHaveProperty(k);
    }
    expect(b.business_profile).toMatchObject({ name: "Chez Soleil", sector: "restaurant", city: "Conakry", legal_name: "Chez Soleil SARL" });
    expect(b.services.map((s) => s.name)).toContain("Livraison à domicile dans tout Conakry");
    expect(b.products.find((p) => p.name === "Poulet yassa")?.price).toEqual({ amount: 85000, currency: "GNF" });
    expect(b.calls_to_action[0]).toMatchObject({ type: "whatsapp", primary: true, target: "+224611001122" });
    expect(b.recommended_pages.map((p) => p.slug)).toEqual(expect.arrayContaining(["", "carte", "contact"]));
    expect(b.visual_direction.colors).toContain("#c2410c");
    expect(b.website_content.testimonials[0]?.attribution).toBe("Mariama D.");
    expect(b.readiness.ready).toBe(true);
    // tout fait « vérifié » est un fait confirmé du dossier ; toute hypothèse en est une
    for (const v of b.verified_facts) expect(d.facts.find((f) => f.id === v.fact_id)?.status).toBe("CONFIRMED");
    for (const v of b.inferred_facts) expect(d.facts.find((f) => f.id === v.fact_id)?.status).toBe("INFERRED");
    // les sources référencées existent, avec URL et date
    expect(b.source_references.length).toBe(d.sources.length);
  });

  it("le contenu rédigé par l'agence est marqué, jamais présenté comme observé", async () => {
    const { dossier: d } = await run(subjectOf({ websiteUrl: site("pauvre"), name: "Atelier Anonyme", sector: "unknown", sectorConfidence: 0 }));
    const b = d.builder_output;
    expect(b.business_description.origin === null || b.business_description.origin === "generated").toBe(true);
    expect(b.website_content.notice).toMatch(/origin = observed/);
    expect(b.visual_direction.origin).toBe("suggested");
  });
});

describe("Business Research : informations manquantes, contradictoires, invalides", () => {
  it("site pauvre : dossier incomplet, bloquants listés, aucune invention", async () => {
    const { dossier: d } = await run(subjectOf({ websiteUrl: site("pauvre"), name: "Atelier Anonyme", sector: "unknown", sectorConfidence: 0, prospectSource: "fixture" }));
    expect(d.completeness.status).toBe("incomplete");
    expect(d.completeness.score).toBeLessThan(40);
    expect(d.builder_output.readiness.ready).toBe(false);
    expect(d.builder_output.readiness.blocking.join(" ")).toMatch(/Services ou produits/);
    expect(fact(d, "offer.service").every((f) => f.status === "UNKNOWN")).toBe(true);
    expect(d.profile.missing_information.items.length).toBeGreaterThan(5);
    expect(d.builder_output.products).toEqual([]);
    expect(d.builder_output.verified_facts.map((v) => v.key).sort()).toEqual(expect.arrayContaining(["contact.phone"]));
  });

  it("sources contradictoires : les deux valeurs conservées avec leurs sources, conflit signalé, confiance réduite", async () => {
    const { dossier: d } = await run(subjectOf({ websiteUrl: site("contradictoire"), name: "Garage Horizon", sector: "auto" }));
    expect(d.conflicts.map((c) => c.key)).toEqual(expect.arrayContaining(["identity.founding_year", "identity.location.address"]));
    const years = d.conflicts.find((c) => c.key === "identity.founding_year")!;
    expect(years.values.map((v) => v.value).sort()).toEqual(["2008", "2012"]);
    expect(years.values.every((v) => v.sources.length === 1)).toBe(true);
    const f = fact(d, "identity.founding_year");
    expect(f.every((x) => x.conflict && x.confidence < 0.85)).toBe(true);
    expect(d.profile.missing_information.items.some((i) => i.label === "Contradiction à lever")).toBe(true);
    expect(d.builder_output.contact_information.conflicts.length).toBeGreaterThan(0);
    expect(d.builder_output.readiness.notes.join(" ")).toMatch(/contradiction/);
  });

  it("site en erreur ou interdit : dossier tout de même produit, limites expliquées, pas d'échec réseau « passager » pour un refus", async () => {
    for (const h of ["erreur404", "robots", "pdf"]) {
      const r = await run(subjectOf({ websiteUrl: site(h), name: "Entreprise Test" }));
      expect(r.dossier.completeness.status).toBe("incomplete");
      expect(r.dossier.research.limitations.length).toBeGreaterThan(0);
      expect(r.transientFailure, h).toBe(false);
      expect(r.dossier.facts.some((f) => f.status === "CONFIRMED" && f.evidence.some((e) => e.evidenceType !== "internal_record"))).toBe(false);
    }
  });

  it("erreur 5xx passagère ou domaine introuvable : classés selon leur nature", async () => {
    const e500 = await run(subjectOf({ websiteUrl: site("erreur500") }));
    expect(e500.transientFailure).toBe(true);
    const down = await researchBusiness(subjectOf({ websiteUrl: "https://inconnu.fixture-absent.test/" }), {
      fetcher: { fetch: async (u) => ({ ok: false, kind: "dns_not_found", message: "Domaine introuvable.", url: u, chain: [] }), checkDestination: async () => ({ ok: true }), userAgent: "t" },
      options: { providers: ["internal", "website"] },
    });
    expect(down.transientFailure).toBe(false);
    const timeout = await researchBusiness(subjectOf({ websiteUrl: "https://lent.fixture-absent.test/" }), {
      fetcher: { fetch: async (u) => ({ ok: false, kind: "timeout", message: "Délai dépassé.", url: u, chain: [] }), checkDestination: async () => ({ ok: true }), userAgent: "t" },
      options: { providers: ["internal", "website"] },
    });
    expect(timeout.transientFailure).toBe(true);
  });

  it("sans site : recherche possible avec la fiche interne seule, hypothèse de secteur citée", async () => {
    const { dossier: d } = await run(subjectOf({ websiteUrl: null, prospectSource: "openstreetmap", phoneE164: "+224622334455", address: "Rue 12", sector: "restaurant", sectorConfidence: 0.8 }));
    expect(d.sources.map((s) => s.provider)).toEqual(["internal"]);
    const sector = fact(d, "identity.sector")[0]!;
    expect(sector).toMatchObject({ status: "INFERRED", value: "restaurant" });
    expect(sector.basis).toEqual(["source:s1"]);
    expect(d.completeness.status).toBe("incomplete");
    expect(d.profile.commercial_opportunities.items.map((i) => i.label)).toContain("Pas de site propre connu");
  });
});

describe("Décision D-013 : Google Places", () => {
  it("aucune donnée Places dans le dossier, même si elle est disponible dans la fiche", async () => {
    const r = await run(subjectOf({ websiteUrl: null, prospectSource: "google_places", name: "Nom Places", phoneE164: "+224699887766", address: "Adresse Places", city: "Conakry", facebookUrl: "https://www.facebook.com/places" }));
    const all = JSON.stringify(r.dossier);
    expect(all).not.toMatch(/\+224699887766|Adresse Places|facebook\.com\/places/);
    expect(r.dossier.facts.filter((f) => f.status === "CONFIRMED")).toEqual([]);
    expect(r.dossier.sources).toEqual([]);
    expect(r.restrictedExcluded).toEqual(["google_places"]);
    expect(r.dossier.research.limitations.join(" ")).toMatch(/D-013/);
    // et même sans prospect Places : demander ce fournisseur est refusé et consigné
    const asked = await run(subjectOf({ websiteUrl: null, prospectSource: "fixture" }), { providers: ["internal", "google_places"] });
    expect(asked.dossier.research.excluded_providers.map((e) => e.id)).toEqual(["google_places"]);
    expect(asked.dossier.sources.some((s) => (s.provider as string) === "google_places")).toBe(false);
  });

  it("le site officiel d'un prospect Places reste lisible (c'est une source publique distincte)", async () => {
    const { dossier: d } = await run(subjectOf({ websiteUrl: site("vitrine"), prospectSource: "google_places", name: "Nom Places" }));
    expect(d.sources.every((s) => s.provider === "website")).toBe(true);
    expect(fact(d, "identity.commercial_name")[0]?.value).toBe("Chez Soleil");
    expect(JSON.stringify(d)).not.toContain("Nom Places\"" + ",\"value");
  });
});

describe("Complétude et validation", () => {
  it("les poids de complétude totalisent 100 ; un champ confirmé compte plein, contredit moitié, hypothèse faible", async () => {
    expect(COMPLETENESS_FIELDS.reduce((a, f) => a + f.weight, 0)).toBe(100);
    const rich = (await run(subjectOf({ websiteUrl: site("vitrine") }))).dossier;
    const poor = (await run(subjectOf({ websiteUrl: site("pauvre"), name: "Atelier Anonyme", sector: "unknown", sectorConfidence: 0 }))).dossier;
    const none = (await run(subjectOf({ websiteUrl: null, prospectSource: "google_places" }))).dossier;
    expect(rich.completeness.score).toBeGreaterThan(poor.completeness.score);
    expect(poor.completeness.score).toBeGreaterThan(none.completeness.score);
    expect(none.completeness.score).toBe(0);
    const cg = (await run(subjectOf({ websiteUrl: site("contradictoire"), name: "Garage Horizon" }))).dossier;
    expect(cg.completeness.fields.find((f) => f.id === "address")?.state).toBe("conflicted");
  });

  it("la recherche est reproductible : même entrée, même dossier (hors durée)", async () => {
    const a = (await run(subjectOf({ websiteUrl: site("vitrine") }))).dossier;
    const b = (await run(subjectOf({ websiteUrl: site("vitrine") }))).dossier;
    const strip = (d: typeof a) => JSON.stringify({ ...d, research: { ...d.research, duration_ms: 0 } });
    expect(strip(a)).toBe(strip(b));
  });

  it("un dossier altéré est refusé à la validation", async () => {
    const { dossier } = await run(subjectOf({ websiteUrl: site("vitrine") }));
    const clone = () => JSON.parse(JSON.stringify(dossier));
    const noEvidence = clone();
    noEvidence.facts.find((f: { status: string }) => f.status === "CONFIRMED").evidence = [];
    expect(() => validateDossier(noEvidence)).toThrow(InvalidDossierError);
    const badRef = clone();
    badRef.facts.find((f: { status: string }) => f.status === "CONFIRMED").evidence[0].sourceRef = "s99";
    expect(() => validateDossier(badRef)).toThrow(/source inexistante/);
    const unknownWithValue = clone();
    unknownWithValue.facts.find((f: { status: string }) => f.status === "UNKNOWN").value = "inventé";
    expect(() => validateDossier(unknownWithValue)).toThrow(InvalidDossierError);
    const overConfident = clone();
    const inf = overConfident.facts.find((f: { status: string }) => f.status === "INFERRED");
    if (inf) {
      inf.confidence = 0.99;
      expect(() => validateDossier(overConfident)).toThrow(InvalidDossierError);
    }
    const future = clone();
    future.schema_version = "2.0.0";
    expect(() => validateDossier(future)).toThrow(/Version/);
    const fakeVerified = clone();
    fakeVerified.builder_output.verified_facts[0].fact_id = fakeVerified.facts.find((f: { status: string }) => f.status === "UNKNOWN").id;
    expect(() => validateDossier(fakeVerified)).toThrow(/confirmé/);
  });
});
