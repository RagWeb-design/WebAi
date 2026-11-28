import { describe, expect, it } from "vitest";
import { COMPLETE_THRESHOLD, COMPLETENESS_FIELDS, COMPLETENESS_FORMULA, CREDIT, computeCompleteness } from "@/agents/business-research/completeness";
import { computeSignals, extractPage, splitSentences } from "@/agents/business-research/extract";
import { inferFacts } from "@/agents/business-research/inference";
import { KEY_SPECS, KNOWN_KEYS, normalizeValue, specOf } from "@/agents/business-research/keys";
import {
  InvalidFactError, MAX_INFERRED_CONFIDENCE, addInferences, addUnknowns, combineConfidence, isPlaceholder, isRestrictedProvider, listConflicts, mergeObservations, validateFacts,
} from "@/agents/business-research/reliability";
import { EMPTY_SIGNALS, type Fact, type Observation, type SourceRecord } from "@/agents/business-research/types";
import { subjectOf } from "./helpers/research";

const src = (ref: string, over: Partial<SourceRecord> = {}): SourceRecord => ({
  ref, provider: "website", kind: "official_website", url: `https://site-${ref}.fixture.test/`, title: null, fetchedAt: "2026-12-01T10:00:00Z", httpStatus: 200,
  contentSha256: null, bytes: null, status: "ok", note: null, reliability: 0.85, ...over,
});
const obs = (key: string, value: string | null, sourceRef = "s1", over: Partial<Observation> = {}): Observation => ({
  key, value, sourceRef, evidenceType: "official_text", snippet: `extrait : ${value}`, ...over,
});
const merge = (o: Observation[], sources: SourceRecord[] = [src("s1"), src("s2")]) => mergeObservations(o, sources, "2026-12-01T10:00:00Z");
const at = (facts: Fact[], key: string) => facts.filter((f) => f.key === key);

describe("Normalisation et détection de doublons", () => {
  it("normalise téléphones, adresses, noms, URL et e-mails de façon stable", () => {
    expect(normalizeValue("contact.phone", "+224 611 00 11 22")).toBe(normalizeValue("contact.phone", "00224611001122"));
    expect(normalizeValue("contact.phone", "611 00 11 22")).toBe(normalizeValue("contact.phone", "+224611001122"));
    expect(normalizeValue("contact.email", "  Contact@ChezSoleil.TEST ")).toBe("contact@chezsoleil.test");
    expect(normalizeValue("identity.location.address", "Rue KA-012, Quartier  Exemple")).toBe(normalizeValue("identity.location.address", "rue ka 012 quartier exemple"));
    expect(normalizeValue("identity.commercial_name", "Chez Soleil")).toBe(normalizeValue("identity.commercial_name", "CHEZ  SOLEIL"));
    expect(normalizeValue("contact.facebook", "https://www.facebook.com/ChezSoleil/")).toBe(normalizeValue("contact.facebook", "https://facebook.com/chezsoleil"));
    expect(normalizeValue("offer.service", "Livraison à domicile")).toBe(normalizeValue("offer.service", "livraison a domicile"));
  });

  it("toute clé du modèle a un libellé, un groupe et une cardinalité ; une clé inconnue est refusée", () => {
    for (const k of KNOWN_KEYS) {
      const s = KEY_SPECS[k]!;
      expect(s.label.length, k).toBeGreaterThan(2);
      expect(["single", "multi"]).toContain(s.cardinality);
      expect(k).toMatch(/^[a-z_]+(\.[a-z_]+)+$/);
    }
    expect(() => specOf("inconnue.cle")).toThrow(/inconnue/);
  });

  it("une même valeur vue dans deux sources donne UN fait avec deux preuves ; la même source deux fois n'ajoute rien", () => {
    const { facts } = merge([obs("contact.phone", "+224 611 00 11 22", "s1"), obs("contact.phone", "00224611001122", "s2"), obs("contact.phone", "+224611001122", "s2")]);
    expect(at(facts, "contact.phone")).toHaveLength(1);
    expect(facts[0]!.evidence.map((e) => e.sourceRef)).toEqual(["s1", "s2"]);
  });

  it("des valeurs distinctes d'une clé multiple coexistent sans contradiction", () => {
    const { facts } = merge([obs("contact.phone", "+224611001122"), obs("contact.phone", "+224622334455"), obs("offer.service", "Livraison"), obs("offer.service", "Traiteur")]);
    expect(at(facts, "contact.phone")).toHaveLength(2);
    expect(facts.some((f) => f.conflict)).toBe(false);
  });
});

describe("Niveaux de confiance", () => {
  it("la confiance se combine entre sources INDÉPENDANTES (origines différentes) mais pas entre pages d'un même site", () => {
    expect(combineConfidence([])).toBe(0);
    expect(combineConfidence([0.5])).toBe(0.5);
    expect(combineConfidence([0.5, 0.5])).toBe(0.75);
    expect(combineConfidence([0.99, 0.99, 0.99])).toBeLessThanOrEqual(0.99);
    const sameSite = merge([obs("contact.email", "a@b.test", "s1"), obs("contact.email", "a@b.test", "s2")], [src("s1", { url: "https://a.fixture.test/" }), src("s2", { url: "https://www.a.fixture.test/contact" })]);
    expect(sameSite.facts[0]!.confidence).toBe(0.85); // deux pages du même site : un seul témoin
    const independent = merge([obs("contact.email", "a@b.test", "s1"), obs("contact.email", "a@b.test", "s2", { evidenceType: "directory_listing" })], [src("s1", { url: "https://a.fixture.test/" }), src("s2", { provider: "directory", kind: "directory", url: "https://annuaire.fixture.test/f", reliability: 0.55 })]);
    expect(independent.facts[0]!.confidence).toBeGreaterThan(0.85);
  });

  it("la confiance est plafonnée par la fiabilité de la source et dépend du type de preuve", () => {
    const low = merge([obs("contact.phone", "+224611001122", "s1", { evidenceType: "structured_data" })], [src("s1", { reliability: 0.4 })]);
    expect(low.facts[0]!.confidence).toBe(0.4);
    const s = merge([obs("contact.phone", "+224611001122", "s1", { evidenceType: "directory_listing" })]);
    expect(s.facts[0]!.confidence).toBe(0.6);
  });

  it("une contradiction réduit la confiance des deux valeurs et est listée avec ses sources", () => {
    const { facts } = merge([obs("identity.founding_year", "2008", "s1"), obs("identity.founding_year", "2012", "s2")]);
    expect(facts).toHaveLength(2);
    expect(facts.every((f) => f.conflict && f.confidence === 0.68)).toBe(true);
    const conflicts = listConflicts(facts);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.values.map((v) => [v.value, v.sources])).toEqual([["2008", ["s1"]], ["2012", ["s2"]]]);
  });

  it("des valeurs compatibles (l'une complète l'autre) ne sont PAS une contradiction : la plus complète est gardée", () => {
    const { facts } = merge([obs("identity.location.address", "Rue KA-012, Quartier Exemple, Conakry", "s1"), obs("identity.location.address", "Rue KA-012, Quartier Exemple, Conakry, GN", "s2")]);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ conflict: false, value: "Rue KA-012, Quartier Exemple, Conakry, GN" });
    expect(facts[0]!.evidence).toHaveLength(2);
    const names = merge([obs("identity.commercial_name", "Chez Soleil", "s1"), obs("identity.commercial_name", "Chez Soleil Restaurant", "s2")]);
    expect(names.facts[0]).toMatchObject({ conflict: false, value: "Chez Soleil" });
  });

  it("des adresses réellement différentes restent contradictoires", () => {
    const { facts } = merge([obs("identity.location.address", "Rue KA-050, Quartier Dixinn", "s1"), obs("identity.location.address", "Avenue de la République, Kaloum", "s2")]);
    expect(facts.every((f) => f.conflict)).toBe(true);
  });
});

describe("Sources invalides, preuves manquantes, données fictives", () => {
  it("refuse sans les corriger : clé inconnue, source inconnue, source non exploitable, valeur vide, extrait vide", () => {
    const { facts, rejected } = merge(
      [
        obs("nimporte.quoi", "x"), obs("contact.phone", "+224611001122", "s9"), obs("contact.phone", "+224611001122", "s3"), obs("contact.phone", "   "), obs("contact.phone", null),
        { ...obs("contact.email", "a@b.test"), snippet: "   " }, obs("contact.email", "ok@chezsoleil.test"),
      ],
      [src("s1"), src("s3", { status: "blocked_robots" })],
    );
    expect(rejected.map((r) => r.reason)).toEqual(["clé inconnue", "source inconnue", "source non exploitable (blocked_robots)", "valeur vide", "valeur vide", "aucune preuve (extrait vide)"]);
    expect(facts.map((f) => f.value)).toEqual(["ok@chezsoleil.test"]);
  });

  it("une source Google Places est refusée (décision D-013), même si elle est fournie par erreur", () => {
    expect(isRestrictedProvider("google_places")).toBe(true);
    expect(isRestrictedProvider("website")).toBe(false);
    const { facts, rejected } = merge([obs("contact.phone", "+224611001122", "s1")], [src("s1", { provider: "google_places" as never })]);
    expect(facts).toEqual([]);
    expect(rejected[0]!.reason).toMatch(/D-013/);
  });

  it("détecte les données fictives : texte de remplissage, numéros bidon, e-mails d'exemple", () => {
    for (const v of ["Lorem ipsum dolor sit amet", "Votre adresse ici", "Nom de l'entreprise", "À définir", "Coming soon", "N/A", "Non renseigné", "Insérer le texte ici"]) {
      expect(isPlaceholder("identity.description", v), v).toBe(true);
    }
    for (const v of ["+224 000 00 00 00", "123456789", "+224 111 111 111", "00000000", "12345"]) expect(isPlaceholder("contact.phone", v), v).toBe(true);
    for (const v of ["contact@example.com", "votre@email.com", "email@domaine.com", "test@test.com", "nom@domain.com"]) expect(isPlaceholder("contact.email", v), v).toBe(true);
    for (const [k, v] of [["identity.description", "Restaurant de cuisine guinéenne à Conakry"], ["contact.phone", "+224 611 00 11 22"], ["contact.email", "contact@chezsoleil.test"], ["brand.colors", "#c2410c"]] as const) {
      expect(isPlaceholder(k, v), v).toBe(false);
    }
    const { facts, rejected } = merge([obs("identity.description", "Lorem ipsum dolor sit amet"), obs("contact.phone", "+224 000 00 00 00"), obs("contact.email", "contact@example.com"), obs("contact.phone", "+224611001122")]);
    expect(rejected).toHaveLength(3);
    expect(facts.map((f) => f.value)).toEqual(["+224611001122"]);
  });

  it("l'extraction ignore le texte de remplissage d'un modèle de site", () => {
    const html = `<html><head><title>Mon site</title><meta name="description" content="Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor."></head><body><h2>Nos services</h2><ul><li>Service 1 – Lorem ipsum</li></ul><p>Téléphone : 000 00 00 00</p></body></html>`;
    const page = extractPage(html, { pageUrl: "https://x.fixture.test/", role: "home", knownName: null, knownCity: null, now: new Date("2026-12-01") });
    const { facts, rejected } = merge(page.observations.map((o) => ({ ...o, sourceRef: "s1" })));
    expect(rejected.length).toBeGreaterThan(0);
    expect(facts.some((f) => /lorem/i.test(f.value ?? ""))).toBe(false);
    expect(at(facts, "contact.phone")).toEqual([]);
  });
});

describe("Hypothèses (INFERRED) et informations inconnues (UNKNOWN)", () => {
  const confirmed = merge([obs("identity.location.city", "Conakry"), obs("offer.price", "Plat : 50 000 GNF")]).facts;
  const refs = new Set(["s1"]);

  it("une hypothèse exige des fondements valides, reste sous 0,75 et ne remplace pas un fait confirmé", () => {
    const base = { key: "brand.tone", value: "chaleureux", rationale: "r" };
    const r = addInferences(confirmed, [
      { ...base, basis: ["fact:identity.location.city"], confidence: 0.95 },
      { ...base, basis: [], confidence: 0.5 },
      { ...base, basis: ["fact:inexistant"], confidence: 0.5 },
      { ...base, basis: ["source:s9"], confidence: 0.5 },
      { key: "identity.location.city", value: "Kindia", basis: ["source:s1"], confidence: 0.5, rationale: "r" },
      { key: "nimporte.quoi", value: "x", basis: ["source:s1"], confidence: 0.5, rationale: "r" },
    ], refs);
    expect(r.facts).toHaveLength(1);
    expect(r.facts[0]).toMatchObject({ status: "INFERRED", confidence: MAX_INFERRED_CONFIDENCE, basis: ["fact:identity.location.city"], evidence: [] });
    expect(r.dropped.map((d) => d.reason)).toEqual(["aucun fondement", "fondement introuvable", "fondement introuvable", "un fait confirmé existe déjà", "clé inconnue"]);
  });

  it("une information sans valeur devient UNKNOWN avec sa raison, jamais une valeur de remplissage", () => {
    const u = addUnknowns(confirmed, [{ key: "contact.hours", reason: "non trouvé" }, { key: "identity.location.city", reason: "inutile" }, { key: "contact.hours", reason: "doublon" }]);
    expect(u).toHaveLength(1);
    expect(u[0]).toMatchObject({ key: "contact.hours", status: "UNKNOWN", value: null, valueJson: null, confidence: 0, unknownReason: "non trouvé", evidence: [] });
  });

  it("le secteur de la fiche n'est retenu que comme hypothèse citant sa source, jamais pour une source restreinte", () => {
    const withSource = inferFacts({ facts: [], sources: [src("s1", { provider: "internal", kind: "internal_record", url: null })], subject: subjectOf({ sector: "auto", sectorConfidence: 0.9, prospectSource: "openstreetmap" }), signals: EMPTY_SIGNALS });
    expect(withSource).toEqual([expect.objectContaining({ key: "identity.sector", value: "auto", basis: ["source:s1"], confidence: 0.7 })]);
    const places = inferFacts({ facts: [], sources: [], subject: subjectOf({ sector: "auto", sectorConfidence: 0.9, prospectSource: "google_places" }), signals: EMPTY_SIGNALS });
    expect(places).toEqual([]);
  });

  it("aucune hypothèse de ton sans texte suffisant ; avec du texte, les fondements sont les pages lues", () => {
    const few = inferFacts({ facts: [], sources: [src("s1")], subject: subjectOf(), signals: { ...EMPTY_SIGNALS, words: 20, formality: "vous", warmthTerms: 5 } });
    expect(few.some((i) => i.key === "brand.tone")).toBe(false);
    const enough = inferFacts({ facts: [], sources: [src("s1")], subject: subjectOf(), signals: { ...EMPTY_SIGNALS, words: 400, pagesAnalyzed: 2, formality: "vous", warmthTerms: 4 } });
    expect(enough.find((i) => i.key === "brand.tone")).toMatchObject({ basis: ["source:s1"], confidence: 0.5 });
  });

  it("la validation refuse chaque violation d'invariant", () => {
    const ok = merge([obs("contact.phone", "+224611001122")]).facts;
    expect(() => validateFacts(ok, new Set(["s1", "s2"]))).not.toThrow();
    const mutate = (fn: (f: Fact) => void, refs = new Set(["s1", "s2"])) => {
      const copy: Fact[] = JSON.parse(JSON.stringify(ok));
      fn(copy[0]!);
      return () => validateFacts(copy, refs);
    };
    expect(mutate((f) => { f.evidence = []; })).toThrow(/sans preuve/);
    expect(mutate((f) => { f.value = null; })).toThrow(/sans valeur/);
    expect(mutate((f) => { f.evidence[0]!.sourceRef = "s9"; })).toThrow(/source introuvable/);
    expect(mutate((f) => { f.evidence[0]!.snippet = " "; })).toThrow(/sans extrait/);
    expect(mutate((f) => { f.key = "x.y"; })).toThrow(/Clé inconnue/);
    expect(mutate((f) => { f.status = "INFERRED"; f.basis = []; })).toThrow(/sans fondement/);
    expect(mutate((f) => { f.status = "INFERRED"; f.basis = ["source:s1"]; f.confidence = 0.9; })).toThrow(/trop sûre/);
    expect(mutate((f) => { f.status = "UNKNOWN"; f.evidence = []; f.unknownReason = "x"; })).toThrow(/avec une valeur/);
    expect(mutate((f) => { f.conflict = true; })).toThrow(/multivaluée/);
    expect(mutate(() => undefined, new Set(["s9"]))).toThrow(InvalidFactError);
    const dup: Fact[] = JSON.parse(JSON.stringify([...ok, ...ok]));
    expect(() => validateFacts(dup, new Set(["s1"]))).toThrow(/en double/);
  });
});

describe("Complétude (formule completeness-1.0.0)", () => {
  const fact = (key: string, over: Partial<Fact> = {}): Fact => ({
    id: `f-${key}`, key, value: "v", valueJson: null, normalized: "v", status: "CONFIRMED", confidence: 0.85, selfDeclared: false, basis: [], unknownReason: null, conflict: false,
    evidence: [{ sourceRef: "s1", evidenceType: "official_text", snippet: "x", observedValue: "v", confidence: 0.85, collectedAt: "2026-12-01" }], ...over,
  });
  const all = COMPLETENESS_FIELDS.map((f) => fact(f.keys[0]!));

  it("poids totalisant 100 ; score 0 sans fait ; 100 avec tout confirmé", () => {
    expect(COMPLETENESS_FIELDS.reduce((a, f) => a + f.weight, 0)).toBe(100);
    expect(computeCompleteness([])).toMatchObject({ score: 0, status: "incomplete", formula: COMPLETENESS_FORMULA });
    const full = computeCompleteness(all);
    expect(full).toMatchObject({ score: 100, status: "complete", missingCore: [] });
  });

  it("une hypothèse vaut 0,3, une valeur contredite 0,5, un inconnu 0 ; une entreprise discrète n'est pas « mauvaise »", () => {
    expect(CREDIT).toEqual({ confirmed: 1, conflicted: 0.5, inferred: 0.3, unknown: 0 });
    const sector = COMPLETENESS_FIELDS.find((f) => f.id === "sector")!;
    const base = all.filter((f) => f.key !== "identity.sector");
    const score = (f: Fact | null) => computeCompleteness(f ? [...base, f] : base).score;
    const none = score(null);
    expect(score(fact("identity.sector", { status: "INFERRED", evidence: [], basis: ["source:s1"], confidence: 0.5 })) - none).toBe(Math.round(sector.weight * 0.3));
    expect(score(fact("identity.sector", { conflict: true })) - none).toBe(sector.weight * 0.5);
    expect(score(fact("identity.sector", { status: "UNKNOWN", value: null, evidence: [], unknownReason: "x", confidence: 0 }))).toBe(none);
  });

  it("un dossier au-dessus du seuil reste « incomplet » s'il manque un élément indispensable", () => {
    const noOffer = all.filter((f) => f.key !== "offer.service" && f.key !== "offer.product");
    const c = computeCompleteness(noOffer);
    expect(c.score).toBeGreaterThanOrEqual(COMPLETE_THRESHOLD);
    expect(c).toMatchObject({ status: "incomplete" });
    expect(c.missingCore).toEqual(["Services ou produits"]);
    const noContact = computeCompleteness(all.filter((f) => !["contact.phone", "contact.email", "contact.whatsapp"].includes(f.key)));
    expect(noContact.status).toBe("incomplete");
    expect(noContact.missingCore).toEqual(["Moyen de contact confirmé"]);
    // un seul moyen de contact suffit
    expect(computeCompleteness(all.filter((f) => !["contact.email", "contact.whatsapp"].includes(f.key))).missingCore).toEqual([]);
  });
});

describe("Extraction : sécurité et exactitude", () => {
  const page = (html: string, role: "home" | "contact" | "about" | "services" | "legal" = "home") =>
    extractPage(html, { pageUrl: "https://x.fixture.test/", role, knownName: "Atelier Test", knownCity: "Conakry", now: new Date("2026-12-01") });

  it("le contenu actif n'est jamais exécuté ni cité ; JSON-LD invalide ignoré ; liens non web ignorés", () => {
    const p = page(`<html><head><script type="application/ld+json">{ pas du json</script><script>var x = "Téléphone 611 00 11 22"</script><style>.a{color:#ff0000}</style></head>
<body><a href="javascript:alert(1)">x</a><a href="mailto:contact@atelier.test">m</a><a href="tel:+224611001122">t</a><a href="data:text/html,x">d</a><p>Texte visible 622 33 44 55.</p></body></html>`);
    const values = p.observations.map((o) => `${o.key}=${o.value}`);
    expect(values).toContain("contact.email=contact@atelier.test");
    expect(values).toContain("contact.phone=+224611001122");
    expect(values.join("|")).not.toMatch(/javascript|data:text|611 00 11 22 \"/);
    expect(p.observations.every((o) => o.snippet.length > 0 && o.snippet.length <= 400)).toBe(true);
  });

  it("n'invente aucune information sur une page vide ou un texte quelconque", () => {
    expect(page("<html><body></body></html>").observations).toEqual([]);
    expect(page("<html><body><p>Une phrase quelconque sans information utile pour un site.</p></body></html>").observations).toEqual([]);
    expect(splitSentences("Court. Une phrase suffisamment longue pour compter. Autre phrase tout aussi longue ici.").length).toBe(2);
  });

  it("les signaux de ton sont reproductibles et bornés", () => {
    const t = ["Bienvenue chez nous ! Vous êtes en famille, votre accueil est notre passion. Nos produits sont artisanaux et traditionnels, fait maison avec savoir-faire."];
    const a = computeSignals(t, { "#c2410c": 5, "#0b5d46": 3 }, ["Lora"]);
    expect(a).toEqual(computeSignals(t, { "#c2410c": 5, "#0b5d46": 3 }, ["Lora"]));
    expect(a.formality).toBe("vous");
    expect(a.warmthTerms).toBeGreaterThanOrEqual(3);
    expect(a.craftTerms).toBeGreaterThanOrEqual(3);
    expect(a.paletteSize).toBe(2);
    expect(computeSignals([], {}, [])).toMatchObject({ words: 0, formality: "indéterminé", pagesAnalyzed: 0 });
  });
});
