import { z } from "zod";
import { isHex } from "./color";

/**
 * Configuration structurée d'un site : la SEULE entrée du moteur de rendu. Le moteur ne lit jamais le dossier brut :
 * tout texte affiché a une provenance explicite, et le rendu ne peut rien ajouter qui ne soit dans cette configuration.
 * Versionnée (`config_version`) ; une évolution incompatible change la version majeure.
 */
export const SITE_CONFIG_VERSION = "1.0.0";
export const BUILDER_VERSION = "1.0.0";

/**
 * Origine d'un texte affiché :
 *  confirmed   fait CONFIRMED du dossier, repris tel quel ;
 *  declared    affirmation de l'entreprise elle-même (confirmée comme observée, non vérifiée) ;
 *  inferred    hypothèse du dossier : jamais affichée comme un fait (ne sert qu'aux choix de conception) ;
 *  generated   microtexte de gabarit rédigé par l'agence (aucun chiffre, aucune coordonnée, aucune affirmation sur l'entreprise) ;
 *  placeholder emplacement « À confirmer », visible uniquement dans la prévisualisation INTERNE ;
 *  record      donnée de la fiche prospect non confirmée par une source du dossier (ex. le nom), signalée à la validation.
 */
export const ORIGINS = ["confirmed", "declared", "inferred", "generated", "placeholder", "record"] as const;
export type Origin = (typeof ORIGINS)[number];

const prov = z.object({ origin: z.enum(ORIGINS), factIds: z.array(z.string()).max(8) });
const txt = z.object({ text: z.string().min(1).max(1200), prov });
export type Txt = z.infer<typeof txt>;
const cta = z.object({
  kind: z.enum(["whatsapp", "phone", "email", "page"]),
  label: z.string().min(1).max(60),
  /** Cible : numéro international (whatsapp, phone), e-mail, ou slug de page. Jamais une URL libre. */
  target: z.string().max(160),
  primary: z.boolean(),
  prov,
});
export type Cta = z.infer<typeof cta>;

const visibility = z.enum(["all", "review"]);
const base = { id: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/), visibility };
const price = z.object({ amount: z.number().int().positive().max(1_000_000_000), currency: z.string().regex(/^[A-Z]{2,4}$/), factId: z.string() });
const offerItem = z.object({ name: txt, description: txt.nullable(), price: price.nullable() });
const imageRef = z.object({ asset: z.string().regex(/^[a-z0-9-]{4,40}$/), alt: z.string().min(3).max(200), caption: z.string().max(200).nullable() });

export const sectionSchema = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("hero"), headline: txt, subheadline: txt.nullable(), ctas: z.array(cta).max(3), layout: z.enum(["split", "centered", "banner"]), eyebrow: txt.nullable() }),
  z.object({ ...base, type: z.literal("about"), heading: txt, paragraphs: z.array(txt).max(4), facts: z.array(z.object({ label: txt, value: txt })).max(4) }),
  z.object({ ...base, type: z.literal("services"), heading: txt, intro: txt.nullable(), items: z.array(offerItem).max(24), preview: z.boolean() }),
  z.object({ ...base, type: z.literal("products"), heading: txt, intro: txt.nullable(), items: z.array(offerItem).max(40), layout: z.enum(["cards", "list"]), preview: z.boolean() }),
  z.object({ ...base, type: z.literal("highlights"), heading: txt, items: z.array(txt).max(6) }),
  z.object({ ...base, type: z.literal("gallery"), heading: txt, images: z.array(imageRef).max(12) }),
  z.object({ ...base, type: z.literal("faq"), heading: txt, items: z.array(z.object({ question: txt, answer: txt })).max(10), preview: z.boolean() }),
  z.object({
    ...base, type: z.literal("contact"), heading: txt, intro: txt.nullable(), phones: z.array(txt).max(3), emails: z.array(txt).max(3), whatsapp: z.array(txt).max(2),
    address: txt.nullable(), hours: z.array(txt).max(3), social: z.array(z.object({ label: z.string().max(30), url: z.string().url().max(300), prov })).max(4), form: z.boolean(),
  }),
  z.object({ ...base, type: z.literal("hours"), heading: txt, lines: z.array(txt).max(3) }),
  z.object({ ...base, type: z.literal("cta_band"), headline: txt, ctas: z.array(cta).max(2) }),
  z.object({ ...base, type: z.literal("legal"), heading: txt, items: z.array(z.object({ label: txt, value: txt })).max(6), notes: z.array(txt).max(6) }),
  z.object({ ...base, type: z.literal("placeholder"), heading: txt, message: txt, key: z.string().max(60) }),
]);
export type Section = z.infer<typeof sectionSchema>;
export type SectionType = Section["type"];

export const PAGE_KINDS = ["home", "about", "services", "products", "gallery", "faq", "contact", "legal"] as const;
export type PageKind = (typeof PAGE_KINDS)[number];

const page = z.object({
  kind: z.enum(PAGE_KINDS),
  slug: z.string().regex(/^([a-z][a-z0-9-]{1,30})?$/),
  title: z.string().min(1).max(90),
  navLabel: z.string().min(1).max(30),
  /** Meta description : contrôlée au rendu par le contrôle de véracité (aucun chiffre ou contact hors configuration). */
  description: z.string().min(1).max(200),
  visibility,
  sections: z.array(sectionSchema).min(1).max(14),
});
export type SitePage = z.infer<typeof page>;

const hex = z.string().refine(isHex, "couleur hexadécimale #rrggbb attendue");
export const themeSchema = z.object({
  primary: hex, primaryInk: hex, primaryDark: hex, accent: hex, accentInk: hex, soft: hex, surface: hex, ink: hex, muted: hex, line: hex,
  fontHeading: z.enum(["serif", "sans"]), radius: z.number().int().min(0).max(28), density: z.enum(["compact", "regular", "airy"]),
  card: z.enum(["soft", "sharp", "outline"]), heroLayout: z.enum(["split", "centered", "banner"]),
  origin: z.enum(["observed", "suggested"]), notes: z.array(z.string().max(200)).max(6),
});
export type Theme = z.infer<typeof themeSchema>;

export const siteConfigSchema = z.object({
  version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+$/),
  meta: z.object({
    businessId: z.string().uuid(), dossierId: z.string().uuid(), dossierVersion: z.string(), completeness: z.number().min(0).max(100),
    partial: z.boolean(), builderVersion: z.string(), template: z.object({ slug: z.string(), version: z.string() }), language: z.literal("fr"),
    templateReasons: z.array(z.string().max(240)).max(6),
  }),
  identity: z.object({ name: txt, legalName: txt.nullable(), sector: z.string().nullable(), sectorLabel: z.string().nullable(), city: z.string().nullable(), country: z.string().length(2) }),
  theme: themeSchema,
  pages: z.array(page).min(1).max(8),
  assets: z.array(z.object({ id: z.string().regex(/^[a-z0-9-]{4,40}$/), contentType: z.enum(["image/png", "image/jpeg", "image/webp"]), sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: z.number().int().positive(), license: z.literal("client_provided") })).max(12),
  conflicts: z.array(z.object({ key: z.string(), label: z.string(), values: z.array(z.string()) })),
  demo: z.object({ noindex: z.literal(true), banner: z.string().min(10).max(240), disclaimer: z.string().min(10).max(400) }),
});
export type SiteConfig = z.infer<typeof siteConfigSchema>;

export class InvalidSiteConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidSiteConfigError";
  }
}

const major = (v: string) => Number(v.split(".")[0]);

/** Forme (zod) puis cohérence : slugs uniques, accueil présent, ancres de menu valides, provenance sans fait inventé. */
export function validateSiteConfig(input: unknown): SiteConfig {
  const r = siteConfigSchema.safeParse(input);
  if (!r.success) throw new InvalidSiteConfigError(`Configuration de site invalide : ${r.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} (${i.message})`).join(" ; ")}`);
  const c = r.data;
  if (major(c.version) !== major(SITE_CONFIG_VERSION)) throw new InvalidSiteConfigError(`Version de configuration non prise en charge : ${c.version}`);
  const slugs = c.pages.map((p) => p.slug);
  if (new Set(slugs).size !== slugs.length) throw new InvalidSiteConfigError("Deux pages ont le même chemin.");
  if (!c.pages.some((p) => p.kind === "home" && p.slug === "")) throw new InvalidSiteConfigError("La page d'accueil est obligatoire.");
  const assetIds = new Set(c.assets.map((a) => a.id));
  for (const p of c.pages) {
    const ids = p.sections.map((s) => s.id);
    if (new Set(ids).size !== ids.length) throw new InvalidSiteConfigError(`Sections en double dans la page « ${p.title} ».`);
    for (const s of p.sections) {
      if (s.type === "gallery") for (const i of s.images) if (!assetIds.has(i.asset)) throw new InvalidSiteConfigError(`Image inconnue : ${i.asset}`);
      for (const t of textsOf(s)) assertTextRules(t);
      if (s.type !== "placeholder" && s.visibility === "all") {
        for (const t of textsOf(s)) if (t.prov.origin === "placeholder") throw new InvalidSiteConfigError(`Un emplacement « À confirmer » ne peut pas figurer dans la version partageable (${s.id}).`);
      }
    }
  }
  for (const p of c.pages) for (const s of p.sections) for (const k of ctasOf(s)) if (k.kind === "page" && !slugs.includes(k.target)) throw new InvalidSiteConfigError(`Bouton vers une page inconnue : ${k.target}`);
  return c;
}

/** Le libellé d'un bouton est du microtexte de gabarit : seule sa CIBLE (numéro, e-mail) est ancrée dans un fait. */
const GEN = { origin: "generated" as const, factIds: [] as string[] };

/** Tous les textes d'une section (pour les contrôles de provenance). */
export function textsOf(s: Section): Txt[] {
  switch (s.type) {
    case "hero": return [s.headline, ...(s.subheadline ? [s.subheadline] : []), ...(s.eyebrow ? [s.eyebrow] : []), ...s.ctas.map((c) => ({ text: c.label, prov: GEN }))];
    case "about": return [s.heading, ...s.paragraphs, ...s.facts.flatMap((f) => [f.label, f.value])];
    case "services": case "products": return [s.heading, ...(s.intro ? [s.intro] : []), ...s.items.flatMap((i) => [i.name, ...(i.description ? [i.description] : [])])];
    case "highlights": return [s.heading, ...s.items];
    case "gallery": return [s.heading];
    case "faq": return [s.heading, ...s.items.flatMap((i) => [i.question, i.answer])];
    case "contact": return [s.heading, ...(s.intro ? [s.intro] : []), ...s.phones, ...s.emails, ...s.whatsapp, ...(s.address ? [s.address] : []), ...s.hours];
    case "hours": return [s.heading, ...s.lines];
    case "cta_band": return [s.headline, ...s.ctas.map((c) => ({ text: c.label, prov: GEN }))];
    case "legal": return [s.heading, ...s.items.flatMap((i) => [i.label, i.value]), ...s.notes];
    case "placeholder": return [s.heading, s.message];
  }
}
export function ctasOf(s: Section): Cta[] {
  return s.type === "hero" || s.type === "cta_band" ? s.ctas : [];
}

/**
 * Règles de provenance : un texte « confirmed/declared » cite au moins un fait ; un texte « generated » ne contient AUCUN chiffre,
 * adresse électronique ou lien (le gabarit ne peut pas inventer de donnée) ; un texte « inferred » n'est jamais affiché.
 */
function assertTextRules(t: Txt): void {
  const { origin, factIds } = t.prov;
  if ((origin === "confirmed" || origin === "declared") && factIds.length === 0) throw new InvalidSiteConfigError(`Texte sans fait source : « ${t.text.slice(0, 40)} »`);
  if (origin === "generated" && (/\d|@|https?:|www\./i.test(t.text) || factIds.length > 8)) throw new InvalidSiteConfigError(`Texte généré contenant une donnée : « ${t.text.slice(0, 40)} »`);
  if (origin === "inferred") throw new InvalidSiteConfigError(`Une hypothèse ne peut pas être affichée comme un fait : « ${t.text.slice(0, 40)} »`);
}
