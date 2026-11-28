import { SECTOR_LABEL_FR, type Sector } from "../prospector/classify";
import { BUILDER_OUTPUT_VERSION, type BuilderOutput, type ProfileItem, type ProfileSection, type SectionId } from "./dossier";
import { WANTED_KEYS } from "./inference";
import { specOf } from "./keys";
import type { Completeness } from "./completeness";
import type { ContentSignals, Fact, ResearchSubject, SourceRecord } from "./types";

/**
 * Transforme les faits en profil lisible (12 sections) et en objet remis au Website Builder.
 * Règle de rédaction : le texte reprend des faits ; tout contenu qui n'est pas observé est marqué (`origin`) et signalé.
 * Aucun nom, chiffre, certification ou avis n'est inventé.
 */

const rank = (a: Fact, b: Fact) => Number(a.conflict) - Number(b.conflict) || b.confidence - a.confidence;
const live = (facts: Fact[], key: string) => facts.filter((f) => f.key === key && f.status !== "UNKNOWN").sort(rank);
const confirmed = (facts: Fact[], key: string) => live(facts, key).filter((f) => f.status === "CONFIRMED");
const best = (facts: Fact[], key: string): Fact | null => confirmed(facts, key)[0] ?? live(facts, key)[0] ?? null;
const bestConfirmed = (facts: Fact[], key: string): Fact | null => confirmed(facts, key)[0] ?? null;
const sourcesOf = (f: Fact) => [...new Set(f.evidence.map((e) => e.sourceRef))];
const list = (facts: Fact[], key: string, max = 12) => confirmed(facts, key).slice(0, max);

export interface ProfileInput {
  subject: ResearchSubject;
  facts: Fact[];
  sources: SourceRecord[];
  signals: ContentSignals;
  completeness: Completeness;
  limitations: string[];
  conflicts: string[];
}

function itemOf(label: string, f: Fact, note: string | null = null): ProfileItem {
  return {
    label, value: f.value ?? "", status: f.status, confidence: f.confidence, fact_ids: [f.id], audit_refs: [], self_declared: f.selfDeclared, conflict: f.conflict,
    note: note ?? (f.conflict ? "Valeurs contradictoires entre sources : à vérifier avec l'entreprise." : f.status === "INFERRED" ? "Hypothèse : non vérifiée." : f.selfDeclared ? "Affirmation de l'entreprise, non vérifiée." : null),
  };
}
const analysis = (label: string, value: string, factIds: string[], auditRefs: string[] = [], note: string | null = null): ProfileItem => ({
  label, value, status: "INFERRED", confidence: 0.6, fact_ids: factIds, audit_refs: auditRefs, self_declared: false, conflict: false, note: note ?? "Analyse de l'agence, à valider.",
});
const sec = (title: string, summary: string | null, items: ProfileItem[]): ProfileSection => ({ title, summary, items });

const SECTOR_PAGES: Partial<Record<Sector, { slug: string; title: string; reason: string }>> = {
  restaurant: { slug: "carte", title: "Carte et tarifs", reason: "Secteur de la restauration : les clients cherchent d'abord la carte et les prix." },
  auto: { slug: "services", title: "Services et devis", reason: "Secteur automobile : les prestations et la demande de devis sont l'objectif principal." },
  beauty: { slug: "prestations", title: "Prestations et tarifs", reason: "Secteur de la beauté : les prestations et la prise de rendez-vous guident la visite." },
  health: { slug: "services", title: "Services et horaires", reason: "Secteur de la santé : services, horaires et accès sont indispensables." },
  hotel: { slug: "chambres", title: "Chambres et tarifs", reason: "Secteur hôtelier : types de chambres, tarifs et réservation." },
};

export function buildProfile(input: ProfileInput): Record<SectionId, ProfileSection> {
  const { facts, subject, completeness } = input;
  const name = best(facts, "identity.commercial_name");
  const sector = best(facts, "identity.sector");
  const phone = bestConfirmed(facts, "contact.phone");
  const wa = bestConfirmed(facts, "contact.whatsapp");
  const sectorLabel = sector?.value ? (SECTOR_LABEL_FR[sector.value as Sector] ?? sector.value) : null;

  // 1 — présentation générale
  const general: ProfileItem[] = [];
  if (name) general.push(itemOf("Nom", name));
  const desc = best(facts, "identity.description");
  if (desc) general.push(itemOf("Présentation", desc));
  for (const [label, key] of [["Ville", "identity.location.city"], ["Année de création", "identity.founding_year"], ["Taille", "identity.size"]] as const) {
    // une information contredite montre TOUTES ses valeurs, avec leur signalement
    for (const f of live(facts, key).filter((x, i) => i === 0 || x.conflict).slice(0, 3)) general.push(itemOf(label, f));
  }

  // 2 — identité commerciale
  const identity: ProfileItem[] = [];
  for (const [label, key] of [["Nom officiel", "identity.legal_name"], ["Immatriculation", "identity.registration_number"], ["Promesse", "brand.promise"]] as const) {
    for (const f of list(facts, key, 3)) identity.push(itemOf(label, f));
  }
  for (const f of list(facts, "offer.differentiator", 4)) identity.push(itemOf("Élément de différenciation", f));
  for (const f of list(facts, "brand.reassurance", 4)) identity.push(itemOf("Réassurance", f));

  // 4 — produits et services
  const offers: ProfileItem[] = [];
  const prices = confirmed(facts, "offer.price");
  for (const f of list(facts, "offer.service", 15)) offers.push(itemOf("Service", f));
  for (const f of list(facts, "offer.product", 15)) offers.push(itemOf("Produit", f));
  for (const f of prices.slice(0, 15)) offers.push(itemOf("Tarif public", f));

  // 5 — clientèle cible
  const audience: ProfileItem[] = [];
  for (const [label, key] of [["Clientèle", "market.customers"], ["Besoin", "market.needs"], ["Problème résolu", "market.problems_solved"], ["Argument", "market.arguments"]] as const) {
    for (const f of live(facts, key).slice(0, 4)) audience.push(itemOf(label, f));
  }

  // 6 — positionnement apparent
  const positioning: ProfileItem[] = [];
  for (const [label, key] of [["Positionnement", "brand.positioning"], ["Ton", "brand.tone"]] as const) {
    const f = best(facts, key);
    if (f) positioning.push(itemOf(label, f));
  }

  // 7 — identité visuelle
  const visual: ProfileItem[] = [];
  for (const f of list(facts, "brand.colors", 4)) visual.push(itemOf("Couleur de marque", f));
  for (const f of list(facts, "brand.logo", 1)) visual.push(itemOf("Logo", f));
  const style = best(facts, "brand.style");
  if (style) visual.push(itemOf("Style", style));
  if (input.signals.fontFamilies.length > 0) {
    visual.push({ label: "Polices", value: input.signals.fontFamilies.join(", "), status: "CONFIRMED", confidence: 0.8, fact_ids: [], audit_refs: [], self_declared: false, conflict: false, note: "Observées dans les feuilles de style du site." });
  }

  // 8 — présence numérique
  const digital: ProfileItem[] = [];
  const sites = input.sources.filter((s) => s.provider === "website" && s.status === "ok");
  if (sites[0]?.url) digital.push({ label: "Site officiel", value: sites[0].url, status: "CONFIRMED", confidence: 0.85, fact_ids: [], audit_refs: [], self_declared: false, conflict: false, note: `${sites.length} page(s) lue(s).` });
  for (const [label, key] of [["Téléphone", "contact.phone"], ["WhatsApp", "contact.whatsapp"], ["E-mail", "contact.email"], ["Facebook", "contact.facebook"], ["Instagram", "contact.instagram"], ["LinkedIn", "contact.linkedin"], ["Adresse", "identity.location.address"], ["Horaires", "contact.hours"]] as const) {
    for (const f of list(facts, key, 3)) digital.push(itemOf(label, f));
  }

  // 9 — points forts observés (uniquement ce qui est constaté)
  const strengths: ProfileItem[] = [];
  const push = (label: string, value: string, f: Fact[] | Fact | null, note: string | null = null) => {
    const fs = f === null ? [] : Array.isArray(f) ? f : [f];
    if (fs.length > 0) strengths.push({ ...analysis(label, value, fs.map((x) => x.id), [], note), status: fs.every((x) => x.status === "CONFIRMED") ? "CONFIRMED" : "INFERRED", confidence: Math.min(...fs.map((x) => x.confidence)) });
  };
  if (phone && wa) push("Joignable facilement", "Téléphone et WhatsApp publiés : plusieurs moyens de contact directs.", [phone, wa], "Constat factuel.");
  else if (phone) push("Téléphone publié", "Un numéro de téléphone professionnel est publié.", phone, "Constat factuel.");
  if (prices.length >= 2) push("Tarifs transparents", `${prices.length} tarifs publics affichés.`, prices.slice(0, 3), "Constat factuel.");
  if (confirmed(facts, "content.testimonial").length > 0) push("Avis clients publiés", "Des témoignages sont affichés sur le site (déclarés par l'entreprise, non vérifiés).", confirmed(facts, "content.testimonial").slice(0, 2), "Affirmation de l'entreprise.");
  const years = bestConfirmed(facts, "identity.founding_year");
  if (years && Number.isFinite(Number(years.value)) && 2026 - Number(years.value) >= 8 && !years.conflict) push("Ancienneté", `Activité déclarée depuis ${years.value}.`, years, "Affirmation de l'entreprise, non vérifiée.");
  if (confirmed(facts, "brand.reassurance").length > 0) push("Éléments de réassurance", "Certifications, garanties ou labels mentionnés (non vérifiés).", confirmed(facts, "brand.reassurance").slice(0, 2), "Affirmation de l'entreprise.");
  if (confirmed(facts, "identity.registration_number").length > 0) push("Immatriculation affichée", "Numéro d'immatriculation publié (non vérifié auprès d'un registre).", confirmed(facts, "identity.registration_number")[0]!, "Affirmation de l'entreprise.");
  if (subject.audit && (subject.audit.classification === "EXCELLENT" || subject.audit.classification === "GOOD")) {
    strengths.push({ ...analysis("Site existant de bonne qualité", `Audit du site : « ${subject.audit.classification} »${subject.audit.overallScore !== null ? ` (${subject.audit.overallScore}/100)` : ""}.`, [], [subject.audit.auditId], "Constat de l'audit."), status: "CONFIRMED", confidence: 0.8 });
  }

  // 10 — informations manquantes
  const missing: ProfileItem[] = [];
  for (const w of WANTED_KEYS) {
    if (live(facts, w.key).length > 0) continue;
    const unknown = facts.find((f) => f.key === w.key && f.status === "UNKNOWN");
    missing.push({ label: specOf(w.key).label, value: unknown?.unknownReason ?? "Information non trouvée.", status: "UNKNOWN", confidence: 0, fact_ids: unknown ? [unknown.id] : [], audit_refs: [], self_declared: false, conflict: false, note: `Importance pour le site : ${w.impact === "blocking" ? "bloquante" : w.impact === "important" ? "importante" : "mineure"}.` });
  }
  for (const c of input.conflicts) missing.push({ label: "Contradiction à lever", value: c, status: "UNKNOWN", confidence: 0, fact_ids: [], audit_refs: [], self_declared: false, conflict: true, note: "À confirmer avec l'entreprise avant publication." });
  for (const l of input.limitations.slice(0, 6)) missing.push({ label: "Limite de la recherche", value: l, status: "UNKNOWN", confidence: 0, fact_ids: [], audit_refs: [], self_declared: false, conflict: false, note: null });

  // 11 — opportunités commerciales
  const opp: ProfileItem[] = [];
  const a = subject.audit;
  if (!subject.websiteUrl || a?.classification === "NO_WEBSITE") opp.push(analysis("Pas de site propre connu", "Aucun site Internet n'est connu : un site vitrine avec domaine propre donnerait une présence maîtrisée. À vérifier avant tout contact (l'absence n'est pas prouvée).", [], a ? [a.auditId] : []));
  if (a && (a.classification === "POOR" || a.classification === "NEEDS_IMPROVEMENT")) opp.push(analysis("Site existant à refaire ou améliorer", `L'audit classe le site « ${a.classification} »${a.overallScore !== null ? ` (${a.overallScore}/100)` : ""} : une refonte est une opportunité réaliste.`, [], [a.auditId], "Constat de l'audit."));
  if (phone && !wa) opp.push(analysis("Ajouter WhatsApp", "Un téléphone est publié mais aucun lien WhatsApp : un bouton WhatsApp réduirait la friction de contact (canal très utilisé en Guinée).", [phone.id]));
  if (offers.length > 0 && prices.length === 0) opp.push(analysis("Afficher les tarifs", "Services ou produits décrits, mais aucun tarif public : publier au moins des prix « à partir de » aiderait les visiteurs à se décider.", confirmed(facts, "offer.service").slice(0, 2).map((f) => f.id)));
  if (!bestConfirmed(facts, "contact.hours") && (phone || best(facts, "identity.location.address"))) opp.push(analysis("Publier les horaires", "Aucun horaire n'est publié : un visiteur ne sait pas quand venir ou appeler.", []));
  if (confirmed(facts, "content.testimonial").length === 0 && offers.length > 0) opp.push(analysis("Collecter des avis clients", "Aucun témoignage public : en recueillir quelques-uns renforcerait la confiance.", []));
  if (input.conflicts.length > 0) opp.push(analysis("Unifier les informations", "Des informations se contredisent selon les pages (adresse, année…) : un site unique et à jour règlerait cette incohérence.", facts.filter((f) => f.conflict).map((f) => f.id).slice(0, 4)));
  if (a?.categoryScores) {
    const weak = Object.entries(a.categoryScores).filter(([, v]) => v.evaluated && v.score !== null && v.score < 50).map(([k]) => k);
    if (weak.length > 0 && a.classification !== "NO_WEBSITE") opp.push(analysis("Points techniques faibles", `Catégories d'audit sous 50/100 : ${weak.join(", ")}.`, [], [a.auditId], "Constat de l'audit."));
  }

  // 12 — recommandations pour le futur site
  const reco: ProfileItem[] = [];
  const sectorPage = sector?.value ? SECTOR_PAGES[sector.value as Sector] : undefined;
  if (sectorPage) reco.push(analysis("Page clé du secteur", `${sectorPage.title} : ${sectorPage.reason}`, sector ? [sector.id] : []));
  if (wa || phone) reco.push(analysis("Appel à l'action principal", wa ? "Bouton WhatsApp visible dès l'accueil, puis bouton d'appel." : "Bouton d'appel visible dès l'accueil.", [(wa ?? phone)!.id]));
  if (bestConfirmed(facts, "brand.colors")) reco.push(analysis("Reprendre les couleurs de marque", "Une palette existe déjà : la réutiliser préserve la reconnaissance de l'entreprise.", confirmed(facts, "brand.colors").map((f) => f.id).slice(0, 3)));
  if (!bestConfirmed(facts, "brand.logo")) reco.push(analysis("Demander le logo", "Aucun logo n'a été trouvé : à demander à l'entreprise avant la démonstration.", []));
  if (completeness.missingCore.length > 0) reco.push(analysis("Compléter avant la démonstration", `Éléments indispensables manquants : ${completeness.missingCore.join(", ")}.`, []));
  if (confirmed(facts, "content.testimonial").length > 0) reco.push(analysis("Section témoignages", "Présenter les avis publiés en précisant qu'ils viennent de l'entreprise, avec leur autorisation.", confirmed(facts, "content.testimonial").slice(0, 2).map((f) => f.id)));
  reco.push(analysis("Aucun contenu inventé", "N'utiliser dans le site que les faits confirmés ; marquer tout texte rédigé par l'agence et faire valider les affirmations non vérifiées par l'entreprise.", []));

  const cs = completeness;
  return {
    general_presentation: sec("Présentation générale", name?.value ? `${name.value}${sectorLabel ? ` — ${sectorLabel}` : ""}${best(facts, "identity.location.city")?.value ? ` à ${best(facts, "identity.location.city")!.value}` : ""}.` : null, general),
    commercial_identity: sec("Identité commerciale", null, identity),
    sector: sec("Secteur d'activité", sectorLabel, sector ? [itemOf("Secteur", { ...sector, value: sectorLabel ?? sector.value }), ...(live(facts, "identity.subsector")[0] ? [itemOf("Sous-secteur", live(facts, "identity.subsector")[0]!)] : [])] : []),
    products_services: sec("Produits et services", offers.length > 0 ? `${confirmed(facts, "offer.service").length} service(s), ${confirmed(facts, "offer.product").length} produit(s), ${prices.length} tarif(s) public(s).` : null, offers),
    target_clientele: sec("Clientèle cible", null, audience),
    apparent_positioning: sec("Positionnement apparent", positioning.length > 0 ? "Hypothèses tirées des textes et du style : à valider avec l'entreprise." : null, positioning),
    visual_identity: sec("Identité visuelle", null, visual),
    digital_presence: sec("Présence numérique", sites.length > 0 ? `Site officiel lu (${sites.length} page(s)).` : subject.websiteUrl ? "Site connu mais non lu." : "Aucun site connu.", digital),
    observed_strengths: sec("Points forts observés", strengths.length === 0 ? "Aucun point fort constaté avec certitude." : null, strengths),
    missing_information: sec("Informations manquantes", `${missing.length} élément(s) à compléter ou à vérifier.`, missing),
    commercial_opportunities: sec("Opportunités commerciales", null, opp),
    site_recommendations: sec("Recommandations pour le futur site", `Complétude du dossier : ${cs.score}/100 (${cs.status === "complete" ? "dossier complet" : "dossier incomplet"}).`, reco),
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------

const NOTICE =
  "Contenu à reprendre tel quel UNIQUEMENT lorsque origin = observed. Les textes origin = generated ou suggested sont des propositions de l'agence, jamais des faits : à valider avec l'entreprise.";

function offerOf(f: Fact): BuilderOutput["products"][number] {
  const j = f.valueJson as { description?: string } | null;
  return { name: f.value ?? "", description: typeof j?.description === "string" ? j.description : null, price: null, fact_id: f.id, self_declared: f.selfDeclared };
}

export function buildBuilderOutput(input: ProfileInput): BuilderOutput {
  const { facts, subject, sources, completeness, conflicts } = input;
  const val = (key: string) => bestConfirmed(facts, key)?.value ?? null;
  const vals = (key: string, max = 12) => list(facts, key, max).map((f) => f.value ?? "");
  const sector = best(facts, "identity.sector");
  const tone = best(facts, "brand.tone");
  const positioning = best(facts, "brand.positioning");
  const customers = best(facts, "market.customers");
  const name = bestConfirmed(facts, "identity.commercial_name");

  // prix rattachés à leurs offres par le nom de l'élément
  const priceFacts = confirmed(facts, "offer.price").map((f) => f.valueJson as { item?: string; amount?: number; currency?: string } | null);
  const withPrice = (f: Fact) => {
    const o = offerOf(f);
    const p = priceFacts.find((x) => x && typeof x.item === "string" && x.item.toLowerCase() === (f.value ?? "").toLowerCase());
    return p && typeof p.amount === "number" && typeof p.currency === "string" ? { ...o, price: { amount: p.amount, currency: p.currency } } : o;
  };
  const services = list(facts, "offer.service", 20).map(withPrice);
  const products = list(facts, "offer.product", 20).map(withPrice);

  // description : observée si elle existe ; sinon un gabarit minimal marqué « generated »
  const descFact = confirmed(facts, "identity.description").sort((a, b) => (b.value?.length ?? 0) - (a.value?.length ?? 0))[0] ?? null;
  const city = val("identity.location.city");
  const sectorLabel = sector?.value ? (SECTOR_LABEL_FR[sector.value as Sector] ?? sector.value) : null;
  const about: BuilderOutput["business_description"] = descFact
    ? { text: descFact.value, origin: "observed", fact_ids: [descFact.id] }
    : name && sectorLabel
      ? { text: `${name.value} — ${sectorLabel.toLowerCase()}${city ? ` à ${city}` : ""}.`, origin: "generated", fact_ids: [name.id, ...(sector ? [sector.id] : [])] }
      : { text: null, origin: null, fact_ids: [] };

  const promise = bestConfirmed(facts, "brand.promise");
  const headline: BuilderOutput["website_content"]["headline"] = promise
    ? { text: promise.value, origin: "observed" }
    : name ? { text: name.value, origin: "generated" } : { text: null, origin: null };

  // contacts et appels à l'action
  const phones = vals("contact.phone", 4);
  const wa = list(facts, "contact.whatsapp", 2);
  const mails = vals("contact.email", 3);
  const phoneFact = bestConfirmed(facts, "contact.phone");
  const ctas: BuilderOutput["calls_to_action"] = [];
  if (wa[0]) ctas.push({ type: "whatsapp", label: "Écrire sur WhatsApp", target: wa[0].value, fact_id: wa[0].id, primary: true });
  if (phoneFact) ctas.push({ type: "phone", label: "Appeler", target: phoneFact.value, fact_id: phoneFact.id, primary: ctas.length === 0 });
  const mailFact = bestConfirmed(facts, "contact.email");
  if (mailFact) ctas.push({ type: "email", label: "Nous écrire", target: mailFact.value, fact_id: mailFact.id, primary: ctas.length === 0 });
  if (ctas.length === 0) ctas.push({ type: "contact_form", label: "Nous contacter", target: null, fact_id: null, primary: true });

  // pages recommandées
  const pages: BuilderOutput["recommended_pages"] = [{ slug: "", title: "Accueil", reason: "Page d'entrée : présentation, offre principale et appel à l'action.", required: true }];
  const sectorPage = sector?.value ? SECTOR_PAGES[sector.value as Sector] : undefined;
  if (services.length + products.length > 0) pages.push(sectorPage ? { ...sectorPage, required: true } : { slug: "services", title: "Services", reason: "Des services ou produits publics ont été trouvés.", required: true });
  if (descFact || val("identity.founding_year")) pages.push({ slug: "a-propos", title: "À propos", reason: "Une présentation de l'entreprise a été trouvée.", required: false });
  if (confirmed(facts, "content.testimonial").length > 0) pages.push({ slug: "avis", title: "Avis clients", reason: "Des témoignages publics existent (à présenter comme déclarés par l'entreprise).", required: false });
  if (confirmed(facts, "content.faq").length >= 2) pages.push({ slug: "faq", title: "Questions fréquentes", reason: "Plusieurs questions fréquentes sont déjà rédigées.", required: false });
  pages.push({ slug: "contact", title: "Contact", reason: "Coordonnées, horaires et plan d'accès.", required: true });

  const verifiedFacts: BuilderOutput["verified_facts"] = facts.filter((f) => f.status === "CONFIRMED").map((f) => ({
    key: f.key, label: specOf(f.key).label, value: f.value ?? "", fact_id: f.id, confidence: f.confidence, self_declared: f.selfDeclared, source_refs: sourcesOf(f),
  }));
  const inferredFacts: BuilderOutput["inferred_facts"] = facts.filter((f) => f.status === "INFERRED").map((f) => ({
    key: f.key, label: specOf(f.key).label, value: f.value ?? "", fact_id: f.id, confidence: f.confidence, basis: f.basis,
  }));
  const missingInfo: BuilderOutput["missing_information"] = WANTED_KEYS.filter((w) => live(facts, w.key).length === 0).map((w) => ({
    key: w.key, label: specOf(w.key).label, reason: facts.find((f) => f.key === w.key && f.status === "UNKNOWN")?.unknownReason ?? "Information non trouvée.", impact: w.impact,
  }));

  const blocking = [...completeness.missingCore];
  const notes: string[] = [];
  if (conflicts.length > 0) notes.push(`${conflicts.length} contradiction(s) à lever avant publication : ${conflicts.join(" ; ")}`);
  if (verifiedFacts.some((v) => v.self_declared)) notes.push("Certaines affirmations (promesse, avantages, témoignages) viennent de l'entreprise elle-même et ne sont pas vérifiées.");
  if (completeness.status === "incomplete") notes.push("Dossier incomplet : le site ne doit pas présenter comme acquise une information absente de cette liste.");

  return {
    version: BUILDER_OUTPUT_VERSION,
    readiness: { ready: completeness.status === "complete" && blocking.length === 0, blocking, completeness: completeness.score, notes },
    business_profile: {
      business_id: subject.businessId, name: name?.value ?? null, legal_name: val("identity.legal_name"), registration_number: val("identity.registration_number"), sector: sector?.value ?? null,
      sector_status: sector?.status ?? "UNKNOWN", city, country_code: subject.countryCode, founding_year: val("identity.founding_year"), size: val("identity.size"),
    },
    brand_identity: {
      promise: promise?.value ?? null, tone: tone?.value ?? null, tone_status: tone?.status ?? "UNKNOWN", positioning: positioning?.value ?? null, positioning_status: positioning?.status ?? "UNKNOWN",
      reassurance: vals("brand.reassurance", 5), differentiators: vals("offer.differentiator", 5), logo_url: val("brand.logo"),
    },
    target_audience: { customers: live(facts, "market.customers").slice(0, 5).map((f) => f.value ?? ""), needs: vals("market.needs", 5), problems_solved: vals("market.problems_solved", 5), customers_status: customers?.status ?? "UNKNOWN" },
    products, services,
    business_description: about,
    contact_information: {
      phones, emails: mails, whatsapp: wa.map((f) => f.value ?? ""), address: val("identity.location.address"), city, hours: vals("contact.hours", 3),
      website: subject.websiteUrl ?? sources.find((s) => s.provider === "website" && s.status === "ok")?.url ?? null,
      social: { facebook: vals("contact.facebook", 3), instagram: vals("contact.instagram", 3), linkedin: vals("contact.linkedin", 3), other: vals("contact.other_channel", 3) },
      conflicts,
    },
    visual_direction: {
      colors: vals("brand.colors", 4), logo_url: val("brand.logo"), fonts: input.signals.fontFamilies, style: best(facts, "brand.style")?.value ?? null,
      origin: confirmed(facts, "brand.colors").length > 0 || val("brand.logo") ? "observed" : best(facts, "brand.style") ? "inferred" : "suggested",
      notes: confirmed(facts, "brand.colors").length === 0 ? ["Aucune couleur de marque observée : proposer une palette adaptée au secteur et la faire valider."] : ["Reprendre la palette observée pour préserver l'identité existante."],
    },
    website_content: {
      headline,
      subheadline: { text: bestConfirmed(facts, "brand.promise") && confirmed(facts, "brand.promise")[1] ? confirmed(facts, "brand.promise")[1]!.value : null, origin: confirmed(facts, "brand.promise")[1] ? "observed" : null },
      about: { text: about.text, origin: about.origin },
      highlights: [...confirmed(facts, "offer.differentiator").slice(0, 4).map((f) => ({ text: f.value ?? "", origin: "observed" as const, fact_id: f.id }))],
      testimonials: confirmed(facts, "content.testimonial").slice(0, 4).map((f) => {
        const j = f.valueJson as { quote?: string; attribution?: string | null } | null;
        return { quote: j?.quote ?? f.value ?? "", attribution: j?.attribution ?? null, fact_id: f.id };
      }),
      faq: confirmed(facts, "content.faq").slice(0, 6).map((f) => {
        const j = f.valueJson as { question?: string; answer?: string } | null;
        return { question: j?.question ?? f.value ?? "", answer: j?.answer ?? "", fact_id: f.id };
      }).filter((q) => q.answer !== ""),
      notice: NOTICE,
    },
    recommended_pages: pages,
    calls_to_action: ctas,
    verified_facts: verifiedFacts,
    inferred_facts: inferredFacts,
    missing_information: missingInfo,
    source_references: sources.map((s) => ({ ref: s.ref, url: s.url, kind: s.kind, provider: s.provider, fetched_at: s.fetchedAt, status: s.status })),
  };
}
