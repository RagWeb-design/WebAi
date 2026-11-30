import type { PageKind } from "./config";

/**
 * Catalogue de modèles. Un modèle n'est pas un thème de couleurs : il décide de la STRUCTURE (pages proposées, ordre des sections de
 * l'accueil), de la mise en page (héros, cartes, typographie) et du microtexte des boutons. Deux entreprises de secteurs différents
 * n'obtiennent donc jamais le même site. Les couleurs ne sont qu'une valeur par défaut : les couleurs de marque observées priment.
 *
 * Le catalogue est inscrit dans la migration 10 ; un test vérifie que code et base restent identiques.
 */

export type HomeBlock = "hero" | "products" | "services" | "highlights" | "about" | "faq" | "hours" | "contact" | "gallery";

export interface TemplateDef {
  slug: string;
  version: string;
  name: string;
  description: string;
  sectors: readonly string[];
  design: {
    heroLayout: "split" | "centered" | "banner";
    fontHeading: "serif" | "sans";
    card: "soft" | "sharp" | "outline";
    radius: number;
    density: "compact" | "regular" | "airy";
    primary: string;
    accent: string;
  };
  /** Microtexte rédigé par l'agence : aucun chiffre, aucune donnée sur l'entreprise. */
  copy: {
    servicesHeading: string; servicesNav: string; productsHeading: string; productsNav: string; aboutHeading: string; contactHeading: string;
    ctaWhatsapp: string; ctaPhone: string; ctaEmail: string; ctaContactPage: string; bandHeadline: string; contactIntro: string; eyebrow: string;
  };
  /** Ordre des blocs de l'accueil (un bloc sans donnée est omis). */
  home: readonly HomeBlock[];
  /** Pages proposées, dans l'ordre du menu (une page sans donnée n'est pas créée). */
  pages: readonly PageKind[];
  /** Ce que l'entreprise met en avant : détermine le bloc d'offre principal de l'accueil. */
  offerFocus: "services" | "products" | "both";
}

const common = { contactHeading: "Nous contacter", aboutHeading: "Qui sommes-nous" };

export const TEMPLATES: readonly TemplateDef[] = [
  {
    slug: "restaurant-warm", version: "1.0.0", name: "Restaurant chaleureux", description: "Carte et plats en avant, ambiance conviviale, accès rapide aux horaires et à la réservation.",
    sectors: ["restaurant"],
    design: { heroLayout: "banner", fontHeading: "serif", card: "soft", radius: 14, density: "regular", primary: "#9a3412", accent: "#ca8a04" },
    copy: { ...common, servicesHeading: "Nos formules et services", servicesNav: "Services", productsHeading: "Notre carte", productsNav: "La carte", ctaWhatsapp: "Réserver par WhatsApp", ctaPhone: "Appeler le restaurant", ctaEmail: "Écrire au restaurant", ctaContactPage: "Nous trouver", bandHeadline: "Une envie de passer à table ?", contactIntro: "Réservez, commandez ou venez nous voir.", eyebrow: "Restaurant" },
    home: ["hero", "products", "highlights", "services", "about", "hours", "faq", "contact"], pages: ["home", "products", "services", "about", "faq", "contact", "legal"], offerFocus: "both",
  },
  {
    slug: "hotel-elegant", version: "1.0.0", name: "Hôtel élégant", description: "Image haut de gamme, chambres et services, demande de disponibilité.",
    sectors: ["hotel"],
    design: { heroLayout: "centered", fontHeading: "serif", card: "sharp", radius: 2, density: "airy", primary: "#1e3a5f", accent: "#a16207" },
    copy: { ...common, servicesHeading: "Chambres et services", servicesNav: "Séjourner", productsHeading: "Nos offres", productsNav: "Offres", aboutHeading: "L'établissement", ctaWhatsapp: "Demander une disponibilité", ctaPhone: "Appeler la réception", ctaEmail: "Écrire à la réception", ctaContactPage: "Contacter la réception", bandHeadline: "Préparez votre séjour", contactIntro: "Notre équipe répond à vos demandes de disponibilité.", eyebrow: "Hôtel" },
    home: ["hero", "about", "services", "highlights", "gallery", "products", "faq", "contact"], pages: ["home", "services", "about", "gallery", "faq", "contact", "legal"], offerFocus: "services",
  },
  {
    slug: "professional-clean", version: "1.0.0", name: "Cabinet professionnel", description: "Sobriété et confiance : expertises, présentation du cabinet, prise de rendez-vous.",
    sectors: ["professional_services", "health"],
    design: { heroLayout: "split", fontHeading: "sans", card: "outline", radius: 6, density: "regular", primary: "#0f4c81", accent: "#0f766e" },
    copy: { ...common, servicesHeading: "Nos domaines d'intervention", servicesNav: "Expertises", productsHeading: "Nos prestations", productsNav: "Prestations", aboutHeading: "Le cabinet", ctaWhatsapp: "Prendre rendez-vous sur WhatsApp", ctaPhone: "Prendre rendez-vous par téléphone", ctaEmail: "Écrire au cabinet", ctaContactPage: "Prendre rendez-vous", bandHeadline: "Parlons de votre situation", contactIntro: "Contactez-nous pour un premier échange.", eyebrow: "Cabinet" },
    home: ["hero", "services", "about", "highlights", "faq", "hours", "contact"], pages: ["home", "services", "about", "faq", "contact", "legal"], offerFocus: "services",
  },
  {
    slug: "shop-catalog", version: "1.0.0", name: "Boutique et catalogue", description: "Catalogue de produits avec prix, commande par WhatsApp.",
    sectors: ["retail"],
    design: { heroLayout: "banner", fontHeading: "sans", card: "soft", radius: 10, density: "compact", primary: "#9d174d", accent: "#0f766e" },
    copy: { ...common, servicesHeading: "Nos services", servicesNav: "Services", productsHeading: "Nos produits", productsNav: "Catalogue", aboutHeading: "La boutique", ctaWhatsapp: "Commander sur WhatsApp", ctaPhone: "Appeler la boutique", ctaEmail: "Écrire à la boutique", ctaContactPage: "Venir en boutique", bandHeadline: "Un article vous intéresse ?", contactIntro: "Commandez ou renseignez-vous directement.", eyebrow: "Boutique" },
    home: ["hero", "products", "highlights", "services", "about", "hours", "faq", "contact"], pages: ["home", "products", "services", "about", "faq", "contact", "legal"], offerFocus: "products",
  },
  {
    slug: "product-showcase", version: "1.0.0", name: "Présentation de produits", description: "Quelques produits phares mis en scène, grandes cartes, appel à l'action unique.",
    sectors: ["retail"],
    design: { heroLayout: "split", fontHeading: "sans", card: "sharp", radius: 4, density: "airy", primary: "#1f2937", accent: "#c2410c" },
    copy: { ...common, servicesHeading: "Services associés", servicesNav: "Services", productsHeading: "Nos produits", productsNav: "Produits", aboutHeading: "Notre savoir-faire", ctaWhatsapp: "Demander un produit sur WhatsApp", ctaPhone: "Appeler pour commander", ctaEmail: "Écrire pour commander", ctaContactPage: "Commander", bandHeadline: "Intéressé par un produit ?", contactIntro: "Dites-nous ce qu'il vous faut.", eyebrow: "Produits" },
    home: ["hero", "products", "about", "highlights", "faq", "contact"], pages: ["home", "products", "about", "faq", "contact", "legal"], offerFocus: "products",
  },
  {
    slug: "services-solid", version: "1.0.0", name: "Entreprise de services", description: "Prestations claires, réactivité, demande de devis.",
    sectors: ["auto", "construction"],
    design: { heroLayout: "banner", fontHeading: "sans", card: "sharp", radius: 4, density: "compact", primary: "#1d4ed8", accent: "#b45309" },
    copy: { ...common, servicesHeading: "Nos prestations", servicesNav: "Prestations", productsHeading: "Produits et tarifs", productsNav: "Tarifs", aboutHeading: "Notre entreprise", ctaWhatsapp: "Demander un devis sur WhatsApp", ctaPhone: "Appeler pour un devis", ctaEmail: "Demander un devis", ctaContactPage: "Demander un devis", bandHeadline: "Un besoin ? Parlons-en", contactIntro: "Décrivez votre besoin, nous vous répondons.", eyebrow: "Services" },
    home: ["hero", "services", "highlights", "products", "about", "faq", "hours", "contact"], pages: ["home", "services", "products", "about", "faq", "contact", "legal"], offerFocus: "services",
  },
  {
    slug: "beauty-soft", version: "1.0.0", name: "Beauté et bien-être", description: "Univers doux, prestations et tarifs, prise de rendez-vous.",
    sectors: ["beauty"],
    design: { heroLayout: "centered", fontHeading: "serif", card: "soft", radius: 22, density: "airy", primary: "#86198f", accent: "#a16207" },
    copy: { ...common, servicesHeading: "Nos prestations", servicesNav: "Prestations", productsHeading: "Nos produits", productsNav: "Produits", aboutHeading: "Notre univers", ctaWhatsapp: "Prendre rendez-vous sur WhatsApp", ctaPhone: "Prendre rendez-vous par téléphone", ctaEmail: "Écrire au salon", ctaContactPage: "Prendre rendez-vous", bandHeadline: "Prenez soin de vous", contactIntro: "Réservez votre moment.", eyebrow: "Beauté et bien-être" },
    home: ["hero", "services", "highlights", "gallery", "about", "products", "hours", "faq", "contact"], pages: ["home", "services", "products", "about", "gallery", "faq", "contact", "legal"], offerFocus: "services",
  },
  {
    slug: "corporate-showcase", version: "1.0.0", name: "Site d'entreprise", description: "Présentation institutionnelle : activités, entreprise, contact.",
    sectors: ["real_estate", "education", "unknown"],
    design: { heroLayout: "split", fontHeading: "sans", card: "outline", radius: 8, density: "regular", primary: "#0b5d46", accent: "#2563eb" },
    copy: { ...common, servicesHeading: "Nos activités", servicesNav: "Activités", productsHeading: "Nos réalisations", productsNav: "Offres", aboutHeading: "L'entreprise", ctaWhatsapp: "Nous écrire sur WhatsApp", ctaPhone: "Nous appeler", ctaEmail: "Nous écrire", ctaContactPage: "Nous contacter", bandHeadline: "Travaillons ensemble", contactIntro: "Contactez-nous pour en savoir plus.", eyebrow: "Entreprise" },
    home: ["hero", "about", "services", "highlights", "products", "faq", "contact"], pages: ["home", "about", "services", "products", "faq", "contact", "legal"], offerFocus: "both",
  },
  {
    slug: "generic-vitrine", version: "1.0.0", name: "Site vitrine générique", description: "Vitrine simple quand le secteur est incertain : présentation, offre et contact.",
    sectors: ["unknown"],
    design: { heroLayout: "centered", fontHeading: "sans", card: "soft", radius: 12, density: "regular", primary: "#0f766e", accent: "#c2410c" },
    copy: { ...common, servicesHeading: "Ce que nous proposons", servicesNav: "Services", productsHeading: "Nos produits", productsNav: "Produits", aboutHeading: "À propos", ctaWhatsapp: "Écrire sur WhatsApp", ctaPhone: "Appeler", ctaEmail: "Écrire un e-mail", ctaContactPage: "Nous contacter", bandHeadline: "Une question ?", contactIntro: "Nous sommes à votre écoute.", eyebrow: "Bienvenue" },
    home: ["hero", "services", "products", "about", "highlights", "faq", "contact"], pages: ["home", "services", "products", "about", "faq", "contact", "legal"], offerFocus: "both",
  },
];

export const templateBySlug = (slug: string): TemplateDef => {
  const t = TEMPLATES.find((x) => x.slug === slug);
  if (!t) throw new Error(`Modèle inconnu : ${slug}`);
  return t;
};

export interface TemplateChoiceInput {
  sector: string | null;
  sectorConfirmed: boolean;
  products: number;
  services: number;
  positioning: string | null;
}

/** Choix du modèle : secteur d'abord, puis la nature de l'offre. Chaque choix est expliqué (rapport et interface). */
export function selectTemplate(i: TemplateChoiceInput): { def: TemplateDef; reasons: string[] } {
  const reasons: string[] = [];
  const pick = (slug: string, why: string) => {
    reasons.push(why);
    return { def: templateBySlug(slug), reasons };
  };
  const via = i.sector ? `secteur « ${i.sector} »${i.sectorConfirmed ? " (confirmé)" : " (hypothèse)"}` : "secteur inconnu";
  switch (i.sector) {
    case "restaurant": return pick("restaurant-warm", `Modèle restaurant : ${via}.`);
    case "hotel": return pick("hotel-elegant", `Modèle hôtel : ${via}.`);
    case "professional_services": case "health": return pick("professional-clean", `Modèle cabinet : ${via}.`);
    case "beauty": return pick("beauty-soft", `Modèle beauté : ${via}.`);
    case "auto": case "construction": return pick("services-solid", `Modèle entreprise de services : ${via}.`);
    case "retail":
      if (i.products >= 1 && i.products <= 6 && i.services === 0) return pick("product-showcase", `Peu de produits (${i.products}) et aucun service : mise en scène des produits (${via}).`);
      return pick("shop-catalog", `Commerce avec catalogue (${i.products} produit(s)) : ${via}.`);
    default:
      if (i.products > 0 && i.products >= i.services * 2) return pick(i.products <= 6 ? "product-showcase" : "shop-catalog", `Offre surtout composée de produits (${i.products} contre ${i.services} service(s)) : ${via}.`);
      if (i.services >= 3) return pick("services-solid", `Plusieurs services confirmés (${i.services}) : ${via}.`);
      if (i.positioning && /haut de gamme|qualité/i.test(i.positioning)) return pick("corporate-showcase", `Positionnement apparent soigné : ${via}.`);
      return pick("generic-vitrine", `Secteur incertain : vitrine générique (${via}).`);
  }
}
