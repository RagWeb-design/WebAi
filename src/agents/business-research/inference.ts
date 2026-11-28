import { SECTOR_LABEL_FR, type Sector } from "../prospector/classify";
import { isRestrictedProvider } from "./reliability";
import type { ContentSignals, Fact, Inference, ResearchSubject, SourceRecord } from "./types";

/**
 * Hypothèses raisonnables, jamais des certitudes. Règles :
 *  - chaque hypothèse cite ses fondements (`fact:<clé>` d'un fait CONFIRMED, ou `source:<réf>` d'une source lue) ;
 *  - elle n'est produite que si aucun fait confirmé du même sujet n'existe (addInferences le garantit) ;
 *  - la confiance reste faible à moyenne ; aucune hypothèse n'est tirée du seul secteur ;
 *  - pas de fondement = pas d'hypothèse (l'information reste UNKNOWN).
 */

const confirmed = (facts: Fact[], key: string) => facts.filter((f) => f.status === "CONFIRMED" && f.key === key);
const has = (facts: Fact[], key: string) => confirmed(facts, key).length > 0;

const SECTOR_KEYWORDS: { sector: Sector; re: RegExp }[] = [
  { sector: "restaurant", re: /\b(restaurant|plats?|carte|menu|repas|cuisine|grillades?|traiteur|caf[eé])\b/i },
  { sector: "auto", re: /\b(garage|m[eé]canique|v[eé]hicules?|automobile|pneus?|vidange|carrosserie)\b/i },
  { sector: "beauty", re: /\b(coiffure|salon|beaut[eé]|maquillage|manucure|esth[eé]tique|barbier)\b/i },
  { sector: "health", re: /\b(clinique|pharmacie|consultation|m[eé]decin|soins|dentiste|laboratoire)\b/i },
  { sector: "education", re: /\b(formation|[eé]cole|cours|enseignement|universit[eé]|[eé]l[eè]ves?)\b/i },
  { sector: "construction", re: /\b(construction|plomberie|[eé]lectricit[eé]|b[aâ]timent|ma[cç]onnerie|peinture|travaux)\b/i },
  { sector: "hotel", re: /\b(h[oô]tel|chambres?|h[eé]bergement|r[eé]servation de chambre)\b/i },
  { sector: "real_estate", re: /\b(immobilier|location de logements?|vente de terrains?|agence immobili[eè]re)\b/i },
  { sector: "retail", re: /\b(boutique|v[eê]tements?|articles?|magasin|mode|accessoires?)\b/i },
  { sector: "professional_services", re: /\b(comptabilit[eé]|juridique|conseil|avocat|assurance|audit|cabinet)\b/i },
];

export interface InferenceInput {
  facts: Fact[];
  sources: SourceRecord[];
  subject: ResearchSubject;
  signals: ContentSignals;
}

export function inferFacts(input: InferenceInput): Inference[] {
  const { facts, sources, subject, signals } = input;
  const out: Inference[] = [];
  const websiteRefs = sources.filter((s) => s.provider === "website" && s.status === "ok").map((s) => `source:${s.ref}`);
  const internalRef = sources.find((s) => s.provider === "internal" && s.status === "ok")?.ref;

  // --- secteur : classification du Prospector (source interne autorisée), sinon vocabulaire des offres confirmées ---
  if (!has(facts, "identity.sector")) {
    if (internalRef && !isRestrictedProvider(subject.prospectSource) && subject.sector !== "unknown" && subject.sectorConfidence >= 0.5) {
      out.push({
        key: "identity.sector", value: subject.sector, basis: [`source:${internalRef}`], confidence: Math.min(0.7, subject.sectorConfidence),
        rationale: `Secteur « ${SECTOR_LABEL_FR[subject.sector as Sector] ?? subject.sector} » retenu par la classification de la fiche prospect (confiance ${subject.sectorConfidence}).`,
      });
    } else {
      const offerKeys = ["offer.service", "offer.product", "identity.description"].filter((k) => has(facts, k));
      const words = offerKeys.flatMap((k) => confirmed(facts, k).map((f) => f.value ?? "")).join(" ");
      const scores = SECTOR_KEYWORDS.map((s) => ({ s: s.sector, n: (words.match(new RegExp(s.re, "gi")) ?? []).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
      const top = scores[0];
      if (top && top.n >= 2 && (scores[1]?.n ?? 0) < top.n) {
        out.push({
          key: "identity.sector", value: top.s, basis: offerKeys.map((k) => `fact:${k}`), confidence: Math.min(0.6, 0.4 + top.n * 0.05),
          rationale: `Le vocabulaire de l'offre publiée (${top.n} termes) évoque le secteur « ${SECTOR_LABEL_FR[top.s]} ».`,
        });
      }
    }
  }

  // --- ton de communication, d'après les textes du site (statistiques simples, reproductibles) ---
  if (!has(facts, "brand.tone") && signals.words >= 80 && websiteRefs.length > 0) {
    const tones: string[] = [];
    if (signals.formality === "vous") tones.push("vouvoiement, registre soigné");
    else if (signals.formality === "tu") tones.push("tutoiement, registre familier");
    if (signals.warmthTerms >= 2) tones.push("chaleureux");
    if (signals.exclamationsPer1000 >= 8 || signals.emojiCount >= 3) tones.push("expressif");
    if (signals.avgSentenceWords > 0 && signals.avgSentenceWords <= 14) tones.push("phrases courtes");
    if (tones.length > 0) {
      out.push({
        key: "brand.tone", value: tones.join(", "), basis: websiteRefs.slice(0, 3), confidence: 0.5,
        rationale: `Statistiques du texte (${signals.words} mots, ${signals.pagesAnalyzed} page(s)) : formalité « ${signals.formality} », ${signals.warmthTerms} terme(s) chaleureux, ${signals.exclamationsPer1000} exclamation(s) pour 1000 mots.`,
      });
    }
  }

  // --- positionnement apparent : seulement avec des signaux nets et concordants ---
  if (!has(facts, "brand.positioning") && websiteRefs.length > 0) {
    let value: string | null = null;
    let rationale = "";
    if (signals.qualityTerms >= 2 && signals.qualityTerms > signals.priceTerms) {
      value = "positionnement qualité / haut de gamme (apparent)";
      rationale = `${signals.qualityTerms} terme(s) de qualité contre ${signals.priceTerms} terme(s) de prix bas dans les textes.`;
    } else if (signals.priceTerms >= 2 && signals.priceTerms > signals.qualityTerms) {
      value = "positionnement économique / accessible (apparent)";
      rationale = `${signals.priceTerms} terme(s) de prix bas contre ${signals.qualityTerms} terme(s) de qualité dans les textes.`;
    } else if (signals.craftTerms >= 2) {
      value = "positionnement artisanal / traditionnel (apparent)";
      rationale = `${signals.craftTerms} terme(s) artisanaux ou traditionnels dans les textes.`;
    }
    if (value) out.push({ key: "brand.positioning", value, basis: websiteRefs.slice(0, 3), confidence: 0.45, rationale });
  }

  // --- style visuel : seulement si des couleurs ont été observées ---
  if (!has(facts, "brand.style") && has(facts, "brand.colors") && signals.paletteSize > 0) {
    const sober = signals.paletteSize <= 2;
    out.push({
      key: "brand.style", value: sober ? "sobre (peu de couleurs de marque)" : "coloré (palette variée)", basis: ["fact:brand.colors"], confidence: 0.45,
      rationale: `${signals.paletteSize} couleur(s) de marque distincte(s) repérée(s) dans les feuilles de style${signals.fontFamilies.length > 0 ? `, polices : ${signals.fontFamilies.join(", ")}` : ""}.`,
    });
  }

  // --- clientèle : ancrage géographique si la ville est confirmée et des tarifs en GNF sont publiés ---
  if (!has(facts, "market.customers") && has(facts, "identity.location.city") && has(facts, "offer.price") && confirmed(facts, "offer.price").some((f) => /GNF/.test(f.value ?? ""))) {
    const city = confirmed(facts, "identity.location.city")[0]!.value!;
    out.push({
      key: "market.customers", value: `Clientèle locale de ${city} (tarifs publiés en GNF)`, basis: ["fact:identity.location.city", "fact:offer.price"], confidence: 0.5,
      rationale: "Établissement localisé et tarifs affichés en francs guinéens : clientèle locale probable. Aucune donnée sur la composition de cette clientèle n'a été observée.",
    });
  }
  return out;
}

/** Informations attendues par un site vitrine, avec la raison pour laquelle chacune peut manquer. */
export const WANTED_KEYS: { key: string; impact: "blocking" | "important" | "minor" }[] = [
  { key: "identity.commercial_name", impact: "blocking" },
  { key: "identity.sector", impact: "important" },
  { key: "identity.description", impact: "important" },
  { key: "offer.service", impact: "blocking" },
  { key: "offer.price", impact: "minor" },
  { key: "contact.phone", impact: "important" },
  { key: "identity.location.address", impact: "important" },
  { key: "identity.location.city", impact: "important" },
  { key: "contact.hours", impact: "minor" },
  { key: "contact.email", impact: "minor" },
  { key: "contact.whatsapp", impact: "minor" },
  { key: "brand.colors", impact: "minor" },
  { key: "brand.logo", impact: "important" },
  { key: "brand.promise", impact: "minor" },
  { key: "brand.tone", impact: "minor" },
  { key: "brand.positioning", impact: "minor" },
  { key: "market.customers", impact: "important" },
  { key: "market.needs", impact: "minor" },
  { key: "market.competition", impact: "minor" },
  { key: "offer.differentiator", impact: "minor" },
  { key: "content.testimonial", impact: "minor" },
  { key: "content.faq", impact: "minor" },
  { key: "identity.founding_year", impact: "minor" },
  { key: "identity.size", impact: "minor" },
  { key: "identity.legal_name", impact: "minor" },
  { key: "identity.registration_number", impact: "minor" },
];

export function unknownReasons(opts: { websiteRead: boolean; websiteUrlKnown: boolean; unexplored: number; siteBlocked: boolean; subjectRestricted: boolean }): (key: string) => string {
  const siteWhy = !opts.websiteUrlKnown
    ? "aucun site Internet connu"
    : opts.siteBlocked
      ? "le site n'a pas pu être lu (accès interdit ou erreur)"
      : opts.websiteRead
        ? `non trouvé sur les pages lues${opts.unexplored > 0 ? ` (${opts.unexplored} page(s) importante(s) non lue(s))` : ""}`
        : "le site n'a pas été lu";
  return (key) => {
    if (key === "market.competition") return "Aucune source concurrentielle n'est consultée par cet agent : information non recherchée.";
    if (key === "brand.tone" || key === "brand.positioning") return `Signaux insuffisants pour une hypothèse fondée (${siteWhy}).`;
    if (opts.subjectRestricted && ["identity.location.address", "contact.phone", "identity.location.city"].includes(key)) return `Donnée de la fiche prospect non réutilisée (décision D-013), et ${siteWhy}.`;
    return `Information non confirmée : ${siteWhy}.`;
  };
}
