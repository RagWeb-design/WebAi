import type { Dossier } from "@/agents/business-research/dossier";
import { SECTOR_LABEL_FR, type Sector } from "../prospector/classify";
import { inspectAsset, type ClientAsset, type InspectedAsset } from "./assets";
import {
  BUILDER_VERSION, SITE_CONFIG_VERSION, validateSiteConfig, type Cta, type Section, type SiteConfig, type SitePage, type Txt,
} from "./config";
import { selectTemplate, type HomeBlock, type TemplateDef } from "./templates";
import { buildTheme } from "./theme";

/**
 * Planification : dossier de recherche → configuration structurée du site.
 *
 * Règles de fiabilité (les mêmes que le dossier) :
 *  - seuls les faits CONFIRMED sont affichés comme des faits ; une affirmation de l'entreprise (selfDeclared) garde sa mention « déclaré » ;
 *  - les hypothèses (INFERRED) ne servent qu'à CHOISIR (modèle, ambiance), jamais à écrire un contenu ;
 *  - un fait CONTREDIT (deux valeurs) n'est affiché dans aucune version partageable : la version interne montre les deux valeurs « À confirmer » ;
 *  - une information inconnue est omise (version partageable) ou remplacée par un emplacement « À confirmer » (version interne) ;
 *  - jamais d'image, de logo ni de témoignage repris d'un site tiers : les droits ne sont pas acquis (emplacements « à fournir »).
 */

type Fact = Dossier["facts"][number];

export interface PlanInput {
  dossier: Dossier;
  /** Nom de la fiche prospect : repli signalé (`record`) quand aucun nom n'est confirmé. */
  businessName: string;
  /** Images fournies par le client (aucune par défaut). */
  assets?: ClientAsset[];
}

export interface PlanResult {
  config: SiteConfig;
  template: TemplateDef;
  assets: InspectedAsset[];
  /** Décisions notables, affichées dans le rapport (omissions, repères « À confirmer », contradictions écartées). */
  notes: string[];
}

const rank = (a: Fact, b: Fact) => Number(a.conflict) - Number(b.conflict) || b.confidence - a.confidence;
const clip = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (sentence > max * 0.5) return cut.slice(0, sentence + 1).trim();
  const word = cut.lastIndexOf(" ");
  return (word > max * 0.5 ? cut.slice(0, word) : cut).replace(/[,;:\s-]+$/, "").trim();
};
const norm = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const phoneTarget = (f: Fact): string | null => {
  const raw = (f.normalized ?? f.value ?? "").replace(/[^\d+]/g, "");
  const t = raw.startsWith("+") ? raw : /^224\d{8,9}$/.test(raw) ? `+${raw}` : raw.length >= 8 ? `+224${raw}` : raw;
  return /^\+\d{8,15}$/.test(t) ? t : null;
};
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

export function planSite(input: PlanInput): PlanResult {
  const { dossier: d } = input;
  const notes: string[] = [];
  const facts = d.facts;
  const confirmed = (key: string) => facts.filter((f) => f.key === key && f.status === "CONFIRMED").sort(rank);
  const usable = (key: string) => confirmed(key).filter((f) => !f.conflict);
  const conflicted = (key: string) => confirmed(key).filter((f) => f.conflict);
  const inferred = (key: string) => facts.find((f) => f.key === key && f.status === "INFERRED") ?? null;

  const fromFact = (f: Fact, text?: string, max = 600): Txt => ({ text: clip(text ?? f.value ?? "", max), prov: { origin: f.selfDeclared ? "declared" : "confirmed", factIds: [f.id] } });
  const gen = (text: string, factIds: string[] = []): Txt => ({ text, prov: { origin: "generated", factIds } });
  const ph = (text: string): Txt => ({ text, prov: { origin: "placeholder", factIds: [] } });

  // --- conflits : jamais publiés ---
  const conflicts = d.conflicts.map((c) => ({ key: c.key, label: c.label, values: c.values.map((v) => v.value) }));
  const conflictedValues = facts.filter((f) => f.conflict && f.value).map((f) => f.value!.toLowerCase());
  const mentionsConflict = (text: string) => conflictedValues.some((v) => v.length >= 3 && text.toLowerCase().includes(v));
  for (const c of conflicts) notes.push(`Contradiction non publiée : ${c.label} (${c.values.join(" / ")}).`);

  // --- identité ---
  const nameFact = usable("identity.commercial_name")[0] ?? null;
  const name: Txt = nameFact ? fromFact(nameFact, undefined, 120) : { text: clip(input.businessName, 120), prov: { origin: "record", factIds: [] } };
  if (!nameFact) notes.push("Nom commercial non confirmé par une source du dossier : nom de la fiche prospect utilisé, à confirmer.");
  const legalFact = usable("identity.legal_name")[0] ?? null;
  const sectorFact = confirmed("identity.sector")[0] ?? inferred("identity.sector");
  const sector = sectorFact?.value ?? null;
  const sectorConfirmed = sectorFact?.status === "CONFIRMED";
  const sectorLabel = sectorConfirmed && sector ? (SECTOR_LABEL_FR[sector as Sector] ?? null) : null;
  const city = usable("identity.location.city")[0]?.value ?? null;

  // --- offre ---
  const seen = new Set<string>();
  const dedupe = <T extends Fact>(list: T[]) => list.filter((f) => { const k = norm(f.value ?? ""); if (k === "" || seen.has(k)) return false; seen.add(k); return true; });
  const priceByItem = new Map<string, { amount: number; currency: string; factId: string; distinct: Set<number> }>();
  for (const f of usable("offer.price")) {
    const j = f.valueJson as { item?: string; amount?: number; currency?: string } | null;
    if (!j || typeof j.item !== "string" || !Number.isInteger(j.amount) || typeof j.currency !== "string" || !/^[A-Z]{2,4}$/.test(j.currency)) continue;
    const key = norm(j.item);
    const cur = priceByItem.get(key);
    if (cur) { cur.distinct.add(j.amount!); continue; }
    priceByItem.set(key, { amount: j.amount!, currency: j.currency, factId: f.id, distinct: new Set([j.amount!]) });
  }
  const usedPrice = new Set<string>();
  // un prix restant dans la description (« 85 000 GNF ») est retiré : le prix est affiché à part, à partir de son propre fait
  const stripPrice = (t: string) => t.replace(/\s*[–—:-]?\s*\d[\d\s.,\u00a0\u202f]*\s?(GNF|FG|GFN|F\s?CFA|XOF|€|EUR|USD|\$)\.?\s*$/i, "").replace(/[\s–—:-]+$/, "").trim();
  const offerOf = (f: Fact) => {
    const j = f.valueJson as { description?: unknown } | null;
    const rawDesc = typeof j?.description === "string" ? stripPrice(j.description) : "";
    const desc = rawDesc.length >= 3 && norm(rawDesc) !== norm(f.value ?? "") && !mentionsConflict(rawDesc) ? { text: clip(rawDesc, 240), prov: { origin: (f.selfDeclared ? "declared" : "confirmed") as "declared" | "confirmed", factIds: [f.id] } } : null;
    const key = norm(f.value ?? "");
    const p = priceByItem.get(key);
    let price: { amount: number; currency: string; factId: string } | null = null;
    if (p) {
      usedPrice.add(key);
      if (p.distinct.size > 1) notes.push(`Prix contradictoire pour « ${f.value} » : non publié.`);
      else price = { amount: p.amount, currency: p.currency, factId: p.factId };
    }
    return { name: fromFact(f, undefined, 120), description: desc, price };
  };
  const services = dedupe(usable("offer.service")).slice(0, 24).map(offerOf);
  const products = dedupe(usable("offer.product")).slice(0, 40).map(offerOf);
  // tarifs publiés sans produit ou service associé : conservés sous le nom de l'article tel que le site le nomme
  for (const f of usable("offer.price")) {
    const j = f.valueJson as { item?: string; amount?: number; currency?: string } | null;
    if (!j || typeof j.item !== "string" || !Number.isInteger(j.amount) || !/^[A-Z]{2,4}$/.test(j.currency ?? "")) continue;
    const key = norm(j.item);
    if (usedPrice.has(key) || seen.has(key) || priceByItem.get(key)!.distinct.size > 1) continue;
    usedPrice.add(key);
    products.push({ name: { text: clip(j.item, 120), prov: { origin: "confirmed", factIds: [f.id] } }, description: null, price: { amount: j.amount!, currency: j.currency!, factId: f.id } });
  }

  // --- modèle et thème ---
  const { def, reasons } = selectTemplate({ sector, sectorConfirmed, products: products.length, services: services.length, positioning: inferred("brand.positioning")?.value ?? null });
  const theme = buildTheme({
    def, observedColors: usable("brand.colors").map((f) => f.value ?? ""), positioning: inferred("brand.positioning")?.value ?? null, tone: inferred("brand.tone")?.value ?? null,
  });
  if (!sectorConfirmed && sector) notes.push(`Secteur « ${sector} » non confirmé : il guide le choix du modèle, mais n'est écrit nulle part sur le site.`);

  // --- contacts ---
  const phones = usable("contact.phone").filter((f) => phoneTarget(f)).slice(0, 3);
  const waFacts = usable("contact.whatsapp").filter((f) => phoneTarget(f)).slice(0, 2);
  const emails = usable("contact.email").filter((f) => f.value && EMAIL.test(f.value)).slice(0, 3);
  const addressFact = usable("identity.location.address")[0] ?? null;
  const hoursFact = pickHours(usable("contact.hours"));
  const social = (["contact.facebook", "contact.instagram", "contact.linkedin"] as const).flatMap((k) =>
    usable(k).slice(0, 1).flatMap((f) => {
      try {
        const u = new URL(f.value ?? "");
        return u.protocol === "https:" ? [{ label: k === "contact.facebook" ? "Facebook" : k === "contact.instagram" ? "Instagram" : "LinkedIn", url: u.toString(), prov: { origin: "confirmed" as const, factIds: [f.id] } }] : [];
      } catch {
        return [];
      }
    }),
  );

  // --- textes de présentation ---
  const descriptions = usable("identity.description").filter((f) => !mentionsConflict(f.value ?? "")).sort((a, b) => (b.value?.length ?? 0) - (a.value?.length ?? 0));
  const paragraphs: Txt[] = [];
  const seenDesc = new Set<string>();
  for (const f of descriptions) {
    const k = norm(clip(f.value ?? "", 80));
    if (seenDesc.has(k) || paragraphs.length >= 2) continue;
    seenDesc.add(k);
    paragraphs.push(fromFact(f, undefined, 700));
  }
  if (descriptions.length === 0 && confirmed("identity.description").length > 0) notes.push("Présentation écartée : elle reprend une information contradictoire.");
  const promise = usable("brand.promise").find((f) => !mentionsConflict(f.value ?? "")) ?? null;
  const highlights: Txt[] = [];
  const seenH = new Set<string>();
  for (const f of [...usable("offer.differentiator"), ...usable("market.arguments")]) {
    const k = norm(f.value ?? "");
    if (mentionsConflict(f.value ?? "")) { notes.push(`Argument écarté (information contradictoire) : « ${clip(f.value ?? "", 60)} ».`); continue; }
    if (seenH.has(k) || highlights.length >= 4) continue;
    seenH.add(k);
    highlights.push(fromFact(f, undefined, 200));
  }
  const founded = usable("identity.founding_year")[0] ?? null;
  const size = usable("identity.size")[0] ?? null;
  const faqs = usable("content.faq").flatMap((f) => {
    const j = f.valueJson as { question?: string; answer?: string } | null;
    if (!j || typeof j.question !== "string" || typeof j.answer !== "string" || j.answer.trim() === "" || mentionsConflict(j.answer)) return [];
    return [{ question: { text: clip(j.question, 200), prov: { origin: "declared" as const, factIds: [f.id] } }, answer: { text: clip(j.answer, 500), prov: { origin: "declared" as const, factIds: [f.id] } } }];
  }).slice(0, 10);

  // --- appels à l'action ---
  const copy = def.copy;
  const ctaFor = (primary: boolean): Cta[] => {
    const out: Cta[] = [];
    if (waFacts[0]) out.push({ kind: "whatsapp", label: copy.ctaWhatsapp, target: phoneTarget(waFacts[0])!, primary, prov: { origin: "confirmed", factIds: [waFacts[0].id] } });
    else if (phones[0]) out.push({ kind: "phone", label: copy.ctaPhone, target: phoneTarget(phones[0])!, primary, prov: { origin: "confirmed", factIds: [phones[0].id] } });
    else if (emails[0]) out.push({ kind: "email", label: copy.ctaEmail, target: emails[0].value!, primary, prov: { origin: "confirmed", factIds: [emails[0].id] } });
    else out.push({ kind: "page", label: copy.ctaContactPage, target: "contact", primary, prov: { origin: "generated", factIds: [] } });
    return out;
  };

  // --- pages disponibles selon les données ---
  const assets: InspectedAsset[] = [];
  const clientImages = (input.assets ?? []).flatMap((a) => {
    const r = inspectAsset(a);
    if ("error" in r) { notes.push(r.error); return []; }
    assets.push(r);
    return [{ asset: r.id, alt: a.alt.trim().slice(0, 200), caption: a.caption ? a.caption.slice(0, 200) : null }];
  });
  const has = {
    products: products.length > 0, services: services.length > 0, about: paragraphs.length > 0 || founded !== null || size !== null, gallery: clientImages.length > 0,
    faq: faqs.length >= 2, legal: legalFact !== null && (usable("identity.registration_number").length > 0 || addressFact !== null),
  };
  const kinds = def.pages.filter((k) => k === "home" || k === "contact" || (k === "products" && has.products) || (k === "services" && has.services) || (k === "about" && has.about) || (k === "gallery" && has.gallery) || (k === "faq" && has.faq) || (k === "legal" && has.legal));
  const slugOf: Record<string, string> = { home: "", products: "produits", services: "services", about: "a-propos", gallery: "galerie", faq: "faq", contact: "contact", legal: "mentions-legales" };
  const hasPage = (k: string) => kinds.includes(k as never);
  for (const k of def.pages) if (!kinds.includes(k)) notes.push(`Page « ${k} » non créée : informations confirmées insuffisantes.`);

  // --- sections réutilisables ---
  const sid = (base: string, page: string) => `${page}-${base}`.slice(0, 31).replace(/-+$/, "");
  const heroSub: Txt | null = promise ? fromFact(promise, undefined, 200) : sectorLabel && city ? gen(`${sectorLabel} à ${city}`, [sectorFact!.id]) : sectorLabel ? gen(sectorLabel, [sectorFact!.id]) : city ? gen(`À ${city}`) : null;
  const heroPrimary = ctaFor(true);
  const secondary: Cta[] = [];
  const mainOfferPage = def.offerFocus === "products" ? (hasPage("products") ? "products" : hasPage("services") ? "services" : null) : (hasPage("services") ? "services" : hasPage("products") ? "products" : null);
  const lowerFirst = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
  if (mainOfferPage) secondary.push({ kind: "page", label: `Voir ${lowerFirst(mainOfferPage === "products" ? copy.productsNav : copy.servicesNav)}`, target: slugOf[mainOfferPage]!, primary: false, prov: { origin: "generated", factIds: [] } });
  else if (heroPrimary[0]!.kind !== "page") secondary.push({ kind: "page", label: copy.ctaContactPage, target: "contact", primary: false, prov: { origin: "generated", factIds: [] } });

  const hero = (page: string): Section => ({
    id: sid("hero", page), visibility: "all", type: "hero", headline: name, subheadline: heroSub, layout: theme.heroLayout, ctas: [...heroPrimary, ...secondary].slice(0, 3),
    eyebrow: sectorLabel ? gen(copy.eyebrow) : null,
  });
  const servicesSec = (page: string, preview: boolean): Section | null => services.length === 0 ? null : {
    id: sid("services", page), visibility: "all", type: "services", heading: gen(copy.servicesHeading), intro: null, items: preview ? services.slice(0, 6) : services, preview,
  };
  const productsSec = (page: string, preview: boolean): Section | null => products.length === 0 ? null : {
    id: sid("products", page), visibility: "all", type: "products", heading: gen(copy.productsHeading), intro: null, items: preview ? products.slice(0, 6) : products,
    layout: def.slug === "restaurant-warm" || products.length > 8 ? "list" : "cards", preview,
  };
  const aboutSec = (page: string, teaser: boolean): Section | null => {
    if (!has.about) return null;
    const ps = teaser ? paragraphs.slice(0, 1).map((p) => ({ ...p, text: clip(p.text, 280) })) : paragraphs;
    const fs = teaser ? [] : [
      ...(founded ? [{ label: gen("Depuis"), value: fromFact(founded, undefined, 12) }] : []),
      ...(size ? [{ label: gen("Équipe"), value: fromFact(size, undefined, 60) }] : []),
    ];
    return { id: sid("about", page), visibility: "all", type: "about", heading: gen(copy.aboutHeading), paragraphs: ps, facts: fs };
  };
  const highlightsSec = (page: string): Section | null => highlights.length === 0 ? null : { id: sid("highlights", page), visibility: "all", type: "highlights", heading: gen("Ce qui nous distingue"), items: highlights };
  const faqSec = (page: string, teaser: boolean): Section | null => faqs.length === 0 || (teaser && !has.faq) ? null : { id: sid("faq", page), visibility: "all", type: "faq", heading: gen("Questions fréquentes"), items: teaser ? faqs.slice(0, 3) : faqs, preview: teaser };
  const hoursSec = (page: string): Section | null => hoursFact ? { id: sid("hours", page), visibility: "all", type: "hours", heading: gen("Horaires"), lines: [fromFact(hoursFact, undefined, 200)] } : null;
  const gallerySec = (page: string): Section | null => has.gallery
    ? { id: sid("gallery", page), visibility: "all", type: "gallery", heading: gen("Galerie"), images: clientImages }
    : { id: sid("gallery-todo", page), visibility: "review", type: "gallery", heading: gen("Galerie"), images: [] };
  const band = (page: string): Section => ({ id: sid("band", page), visibility: "all", type: "cta_band", headline: gen(copy.bandHeadline), ctas: ctaFor(true).filter((c) => c.kind !== "page" || true).slice(0, 1) });

  const placeholders = (page: string): Section[] => {
    const out: Section[] = [];
    const add = (key: string, heading: string, message: string) => out.push({ id: sid(`todo-${key}`, page), visibility: "review", type: "placeholder", heading: ph(heading), message: ph(message), key });
    if (!has.services && !has.products) add("offer", "Offre à confirmer", "Aucun service ni produit confirmé dans le dossier : la section est omise de la version partageable. À recueillir auprès de l'entreprise.");
    if (has.products && priceByItem.size === 0) add("prices", "Tarifs à confirmer", "Aucun tarif public confirmé : aucun prix n'est affiché.");
    if (!has.about) add("about", "Présentation à confirmer", "Aucune présentation confirmée : à rédiger avec l'entreprise.");
    add("testimonials", "Avis clients à recueillir", "Aucun témoignage n'est repris d'un site tiers (droits non acquis). À recueillir avec l'accord des clients.");
    add("logo", "Logo à fournir", "Le logo n'est pas repris d'un site tiers : à fournir par l'entreprise. Un nom en lettres est affiché en attendant.");
    if (!has.gallery) add("photos", "Photos à fournir", "Aucune photo n'est reprise d'un site tiers : à fournir par l'entreprise.");
    return out;
  };

  const contactSec = (page: string): Section => ({
    id: sid("contact", page), visibility: "all", type: "contact", heading: gen(copy.contactHeading), intro: gen(copy.contactIntro),
    phones: phones.map((f) => fromFact(f, undefined, 40)), emails: emails.map((f) => fromFact(f, undefined, 120)), whatsapp: waFacts.map((f) => fromFact(f, undefined, 40)),
    address: addressFact ? fromFact(addressFact, undefined, 200) : null, hours: hoursFact ? [fromFact(hoursFact, undefined, 200)] : [], social, form: true,
  });
  const contactTodo = (page: string): Section[] => {
    const out: Section[] = [];
    const add = (key: string, heading: string, message: string) => out.push({ id: sid(`todo-${key}`, page), visibility: "review", type: "placeholder", heading: ph(heading), message: ph(message), key });
    const c = conflicted("identity.location.address");
    if (c.length > 0) add("address", "Adresse à confirmer", `Valeurs contradictoires trouvées : ${c.map((f) => `« ${f.value} »`).join(" / ")}. Aucune n'est publiée.`);
    else if (!addressFact) add("address", "Adresse à confirmer", "Aucune adresse confirmée : non affichée.");
    if (!hoursFact) add("hours", "Horaires à confirmer", "Aucun horaire confirmé : non affichés.");
    if (phones.length === 0 && waFacts.length === 0 && emails.length === 0) add("contact", "Moyen de contact à confirmer", "Aucun téléphone, WhatsApp ni e-mail confirmé : le formulaire reste démonstratif.");
    const y = conflicted("identity.founding_year");
    if (y.length > 0) add("year", "Année de création à confirmer", `Valeurs contradictoires : ${y.map((f) => `« ${f.value} »`).join(" / ")}. Aucune n'est publiée.`);
    return out;
  };

  // --- assemblage des pages ---
  // meta description : unique par page, jamais trop courte ; ne contient que des éléments de la configuration
  const metaDesc = (kind: string, title: string, base: string) => {
    const t = kind === "home" ? base : `${title} · ${base}`;
    return clip(t.length >= 40 ? t : `${t} — proposition de site de démonstration`, 200);
  };
  const pageMeta = (kind: SitePage["kind"], title: string, nav: string, description: string, sections: (Section | null)[]): SitePage => ({
    kind, slug: slugOf[kind]!, title, navLabel: nav, description: metaDesc(kind, title, description), visibility: "all", sections: sections.filter((s): s is Section => s !== null),
  });
  const pages: SitePage[] = [];
  const homeDesc = paragraphs[0]?.text ?? `${name.text}${sectorLabel ? ` — ${sectorLabel.toLowerCase()}` : ""}${city ? ` à ${city}` : ""}`;
  const homeBlocks: Record<HomeBlock, () => (Section | null)[]> = {
    hero: () => [hero("home")],
    products: () => [productsSec("home", hasPage("products"))],
    services: () => [servicesSec("home", hasPage("services"))],
    highlights: () => [highlightsSec("home")],
    about: () => [aboutSec("home", hasPage("about"))],
    faq: () => [hasPage("faq") ? faqSec("home", true) : null],
    hours: () => [hoursSec("home")],
    contact: () => [band("home")],
    gallery: () => [gallerySec("home")],
  };
  // une offre déjà détaillée sur sa page n'est répétée en aperçu que si le modèle la place à l'accueil
  const homeSections = def.home.flatMap((b) => homeBlocks[b]());
  pages.push(pageMeta("home", "Accueil", "Accueil", homeDesc, [...homeSections, ...placeholders("home")]));
  for (const k of kinds) {
    if (k === "home") continue;
    if (k === "products") pages.push(pageMeta(k, copy.productsHeading, copy.productsNav, name.text, [productsSec("prod", false)]));
    else if (k === "services") pages.push(pageMeta(k, copy.servicesHeading, copy.servicesNav, name.text, [servicesSec("serv", false), highlightsSec("serv")]));
    else if (k === "about") pages.push(pageMeta(k, copy.aboutHeading, "À propos", paragraphs[0]?.text ?? name.text, [aboutSec("about", false), highlightsSec("about")]));
    else if (k === "gallery") pages.push(pageMeta(k, "Galerie", "Galerie", name.text, [gallerySec("gal")]));
    else if (k === "faq") pages.push(pageMeta(k, "Questions fréquentes", "FAQ", name.text, [faqSec("faq", false)]));
    else if (k === "contact") pages.push(pageMeta(k, copy.contactHeading, "Contact", name.text, [contactSec("ct"), ...contactTodo("ct")]));
    else if (k === "legal") {
      const regs = usable("identity.registration_number");
      pages.push(pageMeta(k, "Mentions légales", "Mentions légales", name.text, [{
        id: "legal-info", visibility: "all", type: "legal", heading: gen("Mentions légales"),
        items: [
          ...(legalFact ? [{ label: gen("Dénomination"), value: fromFact(legalFact, undefined, 160) }] : []),
          ...(regs[0] ? [{ label: gen("Immatriculation"), value: fromFact(regs[0], undefined, 80) }] : []),
          ...(addressFact ? [{ label: gen("Adresse"), value: fromFact(addressFact, undefined, 200) }] : []),
        ],
        notes: [
          gen("Ce site est une démonstration non officielle : il n'est pas encore le site de l'entreprise."),
          gen("Aucune donnée personnelle n'est collectée par cette démonstration : le formulaire de contact est démonstratif."),
          gen("Les informations affichées proviennent de sources publiques et doivent être confirmées par l'entreprise avant toute mise en ligne."),
        ],
      }]));
    }
  }
  // le formulaire et l'accueil restent accessibles même sans données : la page contact existe toujours
  if (!pages.some((p) => p.kind === "contact")) pages.push(pageMeta("contact", copy.contactHeading, "Contact", name.text, [contactSec("ct"), ...contactTodo("ct")]));

  const config: SiteConfig = {
    version: SITE_CONFIG_VERSION,
    meta: {
      businessId: d.business.id, dossierId: "00000000-0000-4000-8000-000000000000", dossierVersion: d.schema_version, completeness: d.completeness.score,
      partial: d.completeness.status !== "complete", builderVersion: BUILDER_VERSION, template: { slug: def.slug, version: def.version }, language: "fr", templateReasons: reasons,
    },
    identity: { name, legalName: legalFact ? fromFact(legalFact, undefined, 160) : null, sector: sectorConfirmed ? sector : null, sectorLabel, city, country: d.business.country_code.toUpperCase().slice(0, 2) },
    theme,
    pages,
    assets: assets.map((a) => ({ id: a.id, contentType: a.contentType, sha256: a.sha256, bytes: a.bytes, license: "client_provided" as const })),
    conflicts,
    demo: {
      noindex: true,
      banner: "Démonstration non officielle : proposition de site, ce n'est pas le site de l'entreprise.",
      disclaimer: `Cette démonstration est une proposition préparée pour ${name.text}. Elle n'est ni publiée ni approuvée par l'entreprise et ne constitue pas son site officiel.`,
    },
  };
  return { config: config as SiteConfig, template: def, assets, notes };
}

/** Horaires : on n'affiche qu'une écriture (la plus lisible et la plus fiable), jamais plusieurs formats du même horaire. */
function pickHours(list: Fact[]): Fact | null {
  const readable = (f: Fact) => (/[a-zé]{4,}/i.test(f.value ?? "") ? 1 : 0) + (f.evidence.some((e) => e.evidenceType === "official_text") ? 1 : 0);
  return [...list].sort((a, b) => readable(b) - readable(a) || b.confidence - a.confidence)[0] ?? null;
}

/** Associe la configuration au dossier réel (identifiant de la ligne `research_dossiers`) puis la valide. */
export function finalizeConfig(plan: PlanResult, dossierId: string): SiteConfig {
  return validateSiteConfig({ ...plan.config, meta: { ...plan.config.meta, dossierId } });
}
