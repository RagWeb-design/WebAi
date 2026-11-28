import { parse, type DefaultTreeAdapterMap } from "parse5";
import { extractPhones } from "../website-auditor/checks/trust";
import { normalizeName, normalizePhone, nameSimilarity } from "../prospector/normalize";
import type { ContentSignals, Observation } from "./types";

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];

/**
 * Extraction du contenu d'une page publique. L'analyse est STATIQUE : le HTML est lu comme une donnée, jamais exécuté.
 * Chaque valeur produite est accompagnée de l'extrait EXACT qui la justifie : sans extrait, pas de valeur.
 * Ce module ne fabrique aucun contenu : il ne fait que repérer, normaliser et citer.
 */

export type PageRole = "home" | "about" | "services" | "contact" | "legal" | "other";

export interface ExtractedPage {
  /** Observations sans référence de source : le fournisseur les rattache à la source de la page. */
  observations: Omit<Observation, "sourceRef">[];
  links: { href: string; text: string }[];
  stylesheets: string[];
  colorCounts: Record<string, number>;
  fonts: string[];
  text: string;
}

const isEl = (n: Node): n is Element => "tagName" in n;
const kids = (n: Node): Node[] => ("childNodes" in n ? (n.childNodes as Node[]) : []);
const attr = (e: Element, n: string) => e.attrs.find((a) => a.name === n)?.value ?? null;
const clean = (s: string) => s.replace(/[\s\u00a0]+/g, " ").trim();
const SKIP = new Set(["script", "style", "noscript", "template", "head", "svg"]);

function textOf(n: Node, out: string[] = []): string {
  if (n.nodeName === "#text") out.push((n as DefaultTreeAdapterMap["textNode"]).value);
  else if (!isEl(n) || !SKIP.has(n.tagName)) for (const c of kids(n)) textOf(c, out);
  return out.join(" ");
}
const text = (n: Node) => clean(textOf(n));
const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

interface Block {
  kind: "h" | "p" | "li" | "quote" | "address" | "dt" | "dd" | "summary";
  level: number;
  text: string;
  region: "nav" | "header" | "main" | "footer";
  ctx: string[];
  cls: string;
}

// ---------- parcours du document ----------

function collect(root: Node): { blocks: Block[]; elements: Element[] } {
  const blocks: Block[] = [];
  const elements: Element[] = [];
  const stack: { level: number; text: string }[] = [];
  const walk = (n: Node, region: Block["region"], inBlock: boolean) => {
    if (!isEl(n)) {
      for (const c of kids(n)) walk(c, region, inBlock);
      return;
    }
    elements.push(n);
    const tag = n.tagName;
    if (tag === "script" || tag === "style" || tag === "noscript" || tag === "template" || tag === "svg") return; // le <head> est parcouru : ses balises meta et link sont des sources
    let r = region;
    if (tag === "nav") r = "nav";
    else if (tag === "header" && region === "main") r = "header";
    else if (tag === "footer") r = "footer";
    const cls = `${attr(n, "class") ?? ""} ${attr(n, "id") ?? ""}`.toLowerCase();
    const push = (kind: Block["kind"], level = 0) => {
      const t = text(n);
      if (t !== "") blocks.push({ kind, level, text: t, region: r, ctx: stack.map((s) => s.text), cls });
    };
    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      while (stack.length > 0 && stack[stack.length - 1]!.level >= level) stack.pop();
      const t = text(n);
      if (t !== "") {
        blocks.push({ kind: "h", level, text: t, region: r, ctx: stack.map((s) => s.text), cls });
        stack.push({ level, text: t });
      }
      return;
    }
    if (!inBlock) {
      if (tag === "li") return push("li"), void 0;
      if (tag === "p") return push("p"), void 0;
      if (tag === "blockquote") return push("quote"), void 0;
      if (tag === "address") return push("address"), void 0;
      if (tag === "dt") return push("dt"), void 0;
      if (tag === "dd") return push("dd"), void 0;
      if (tag === "summary") return push("summary"), void 0;
    }
    for (const c of kids(n)) walk(c, r, inBlock);
  };
  walk(root, "main", false);
  return { blocks, elements };
}

// ---------- motifs ----------

const SERVICES_HEAD = /(services?|prestations?|nos activit[eé]s|activit[eé]s|sp[eé]cialit[eé]s|soins|consultations?|formations?|solutions|nos m[eé]tiers|ce que nous (faisons|proposons))/i;
const PRODUCTS_HEAD = /(produits?|catalogue|boutique|menu|carte|articles?|collection|nos plats|gamme)/i;
const ABOUT_HEAD = /(à propos|a propos|qui sommes[- ]nous|notre histoire|notre entreprise|pr[eé]sentation|l'entreprise|notre [eé]quipe)/i;
const WHY_HEAD = /(pourquoi (nous )?choisir|nos atouts|nos avantages|nos engagements|nos points forts|pourquoi nous)/i;
const FAQ_HEAD = /(questions? fr[eé]quentes?|faq|foire aux questions)/i;
const TESTI_HEAD = /(t[eé]moignages?|avis (de nos )?clients?|ce que disent|ils nous font confiance|nos clients t[eé]moignent)/i;
const PRICE_RE = /(\d{1,3}(?:[ \u00a0.,]\d{3})+|\d{3,7})\s?(GNF|FG|GFN|francs? guin[eé]ens?|F\s?CFA|XOF|€|EUR|USD|\$)/i;
const DIFF_RE = /(depuis \d{4}|plus de \d+ ans|\d+ ans d['’]exp[eé]rience|\bseule?\b|\bpremi[eè]re?\b|\bleader\b|certifi[eé]|agr[eé][eé]|garanti|garantie|livraison (gratuite|rapide|à domicile)|sur mesure|24 ?h ?\/ ?24|7 ?j ?\/ ?7|satisfait ou rembours[eé]|artisanal|fait maison|produits frais|fabriqu[eé] localement)/i;
const REASSURE_RE = /(certifi[eé]|agr[eé][eé]|garantie|garanti|\biso ?\d+|assur[eé]|label|agr[eé]ment|membre de|autoris[eé]|licenci[eé]|expérience|exp[eé]rience)/i;
const CUSTOMER_RE = /(pour (les )?(particuliers|entreprises|professionnels|familles|étudiants|[eé]tudiants|touristes|expatri[eé]s|administrations|ONG|[eé]coles|h[oô]tels|restaurants|commerçants|agriculteurs|enfants)|notre client[eè]le|nos clients (sont|sont principalement)|nous accompagnons (les|des))/i;
const PROBLEM_RE = /(probl[eè]me|panne|urgence|[eé]vit(er|ez|e)|r[eé]sou(dre|dons)|plus besoin de|fini les)/i;
const NEED_RE = /(besoins?|vous cherchez|vous avez besoin|r[eé]pond(ons)? à vos)/i;
const ADDRESS_RE = /\b(rue|avenue|av\.|boulevard|bd\.?|route|quartier|commune|carrefour|immeuble|b\.?p\.?\s?\d|derri[eè]re|pr[eè]s (?:de|du)|face (?:à|au)|km\s?\d)\b/i;
const HOURS_RE = /\b(lun(di)?|mar(di)?|mer(credi)?|jeu(di)?|ven(dredi)?|sam(edi)?|dim(anche)?|tous les jours|7 ?j ?\/ ?7|24 ?h ?\/ ?24)\b[^.]{0,60}\d{1,2}\s?[h:]\s?\d{0,2}/i;
const FOUNDING_RES = [/depuis (?:l['’]an )?(\d{4})/i, /fond[eé]e? en (\d{4})/i, /cr[eé][eé]e? en (\d{4})/i, /[eé]tablie? depuis (\d{4})/i, /since (\d{4})/i, /ouverte? depuis (\d{4})/i];
const LEGAL_FORM_RE = /([A-ZÉ][A-Za-zÀ-ÿ0-9&'’.-]*(?: [A-Za-zÀ-ÿ0-9&'’.-]+){0,5}) (SARLU?|SASU?|SA|EURL|GIE|ONG|SU)\b/;
const RCCM_RE = /\bRCCM\s*[:/]?\s*([A-Z]{2}[./ -]?[A-Z]{2,4}[./ -]?\d{4}[./ -]?[A-Z]?[./ -]?\d{1,8})/i;
const SIZE_RE = /(?:[eé]quipe de|plus de|pr[eè]s de|environ)\s*(\d{1,4})\s*(collaborateurs|employ[eé]s|salari[eé]s|personnes|agents|techniciens|professionnels)/i;
const SOCIAL: { re: RegExp; key: string }[] = [
  { re: /^(www\.|m\.)?facebook\.com$|^fb\.com$/, key: "contact.facebook" },
  { re: /^(www\.)?instagram\.com$/, key: "contact.instagram" },
  { re: /^(www\.)?linkedin\.com$/, key: "contact.linkedin" },
  { re: /^(www\.)?(tiktok\.com|youtube\.com|x\.com|twitter\.com)$/, key: "contact.other_channel" },
];
const SHARE_RE = /(sharer|share\.php|\/share|plugins|intent\/|\/dialog|login|\/tr\?)/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]{2,}/g;

/** Types schema.org → secteur interne (mêmes secteurs que le Prospector). */
const SCHEMA_SECTOR: Record<string, string> = {
  Restaurant: "restaurant", CafeOrCoffeeShop: "restaurant", Bakery: "restaurant", FastFoodRestaurant: "restaurant", BarOrPub: "restaurant",
  MedicalClinic: "health", Hospital: "health", Physician: "health", Dentist: "health", Pharmacy: "health", MedicalBusiness: "health",
  AutoRepair: "auto", AutoDealer: "auto", AutoWash: "auto", Hotel: "hotel", LodgingBusiness: "hotel", Motel: "hotel", Hostel: "hotel",
  Store: "retail", ClothingStore: "retail", ShoeStore: "retail", GroceryStore: "retail", BeautySalon: "beauty", HairSalon: "beauty", DaySpa: "beauty",
  GeneralContractor: "construction", Plumber: "construction", Electrician: "construction", School: "education", CollegeOrUniversity: "education",
  RealEstateAgent: "real_estate", LegalService: "professional_services", AccountingService: "professional_services", InsuranceAgency: "professional_services",
};

// ---------- utilitaires ----------

export function splitSentences(t: string): string[] {
  return t.split(/(?<=[.!?…])\s+(?=[A-ZÀ-Ý0-9«"])/).map(clean).filter((s) => s.length >= 12);
}

function around(textAll: string, needle: string, span = 90): string {
  const i = textAll.indexOf(needle);
  if (i === -1) return needle;
  return cut(clean(textAll.slice(Math.max(0, i - span), i + needle.length + span)), 220);
}

function toHex(raw: string): string | null {
  let h = raw.toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(h)) h = `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}`;
  return /^#[0-9a-f]{6}$/.test(h) ? h : null;
}
const isNeutral = (hex: string) => {
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  return Math.max(r, g, b) - Math.min(r, g, b) < 28;
};

export function countColors(css: string, into: Record<string, number>): void {
  for (const m of css.matchAll(/#[0-9a-fA-F]{3,6}\b/g)) {
    const hex = toHex(m[0]);
    if (hex && !isNeutral(hex)) into[hex] = (into[hex] ?? 0) + 1;
  }
  for (const m of css.matchAll(/rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/g)) {
    const hex = `#${[m[1], m[2], m[3]].map((v) => Math.min(255, Number(v)).toString(16).padStart(2, "0")).join("")}`;
    if (!isNeutral(hex)) into[hex] = (into[hex] ?? 0) + 1;
  }
}

export function countFonts(css: string, into: Set<string>): void {
  for (const m of css.matchAll(/font-family\s*:\s*([^;}{]+)/gi)) {
    const first = m[1]!.split(",")[0]!.replace(/["']/g, "").trim();
    if (first && !/^(inherit|initial|sans-serif|serif|system-ui|monospace|-apple-system)$/i.test(first)) into.add(first);
  }
}

// ---------- extraction principale ----------

export interface ExtractOptions {
  pageUrl: string;
  role: PageRole;
  /** Nom connu du prospect (hors source restreinte), pour reconnaître le nom commercial dans un titre. */
  knownName: string | null;
  knownCity: string | null;
  now: Date;
}

export function extractPage(html: string, o: ExtractOptions): ExtractedPage {
  const doc = parse(html) as unknown as Node;
  const { blocks, elements } = collect(doc);
  const obs: ExtractedPage["observations"] = [];
  const add = (x: Omit<Observation, "sourceRef">) => {
    if (x.value !== null && x.value.trim() !== "" && x.snippet.trim() !== "") obs.push(x);
  };
  const fullText = clean(textOf(doc));
  const links: ExtractedPage["links"] = [];
  const stylesheets: string[] = [];
  const colorCounts: Record<string, number> = {};
  const fonts = new Set<string>();

  // --- balises meta, liens, styles ---
  const metas = new Map<string, string>();
  let title: string | null = null;
  for (const e of elements) {
    const tag = e.tagName;
    if (tag === "title" && title === null) title = text(e);
    if (tag === "meta") {
      const k = (attr(e, "property") ?? attr(e, "name") ?? "").toLowerCase();
      const v = attr(e, "content");
      if (k && v) metas.set(k, v);
    }
    if (tag === "link" && (attr(e, "rel") ?? "").toLowerCase().split(/\s+/).includes("stylesheet") && attr(e, "href")) stylesheets.push(attr(e, "href")!);
    if (tag === "a" && attr(e, "href") !== null) links.push({ href: attr(e, "href")!, text: text(e) || clean(attr(e, "aria-label") ?? attr(e, "title") ?? "") });
    if (tag === "style") countColors(text({ childNodes: e.childNodes } as unknown as Node), colorCounts), countFonts(textOf({ childNodes: e.childNodes } as unknown as Node), fonts);
    const st = attr(e, "style");
    if (st) countColors(st, colorCounts), countFonts(st, fonts);
  }

  const theme = metas.get("theme-color");
  const themeHex = theme ? toHex(theme) : null;
  if (themeHex) add({ key: "brand.colors", value: themeHex, evidenceType: "meta_tag", snippet: `<meta name="theme-color" content="${theme}">` });
  const ogSite = metas.get("og:site_name");
  if (ogSite && clean(ogSite).length >= 2) add({ key: "identity.commercial_name", value: clean(ogSite), evidenceType: "meta_tag", snippet: `og:site_name = ${clean(ogSite)}` });
  const metaDesc = metas.get("description") ?? metas.get("og:description");
  if (metaDesc && clean(metaDesc).length >= 40) add({ key: "identity.description", value: cut(clean(metaDesc), 500), evidenceType: "meta_tag", snippet: cut(clean(metaDesc), 300) });

  // Nom commercial reconnu dans le titre : seulement si un segment ressemble au nom déjà connu (jamais de devinette)
  if (title && o.knownName && o.role === "home") {
    const segs = title.split(/\s[|–—:·-]\s/).map(clean).filter((s) => s.length >= 3);
    const best = segs.map((s) => ({ s, sim: nameSimilarity(normalizeName(s), normalizeName(o.knownName!)) })).sort((a, b) => b.sim - a.sim)[0];
    if (best && best.sim >= 0.8) add({ key: "identity.commercial_name", value: best.s, evidenceType: "official_text", snippet: `Titre de la page : ${cut(title, 200)}` });
  }
  const copyright = /©\s*(?:\d{4}\s*[-–]?\s*\d{0,4}\s*)?([A-ZÉ][^.|<©\n]{2,60}?)(?:\.|\s{2,}|\||$| tous droits)/.exec(fullText);
  if (copyright && o.knownName && nameSimilarity(normalizeName(copyright[1]!), normalizeName(o.knownName)) >= 0.5) {
    add({ key: "identity.commercial_name", value: clean(copyright[1]!), evidenceType: "official_text", snippet: around(fullText, copyright[0]!, 40) });
  }

  // --- données structurées JSON-LD ---
  const socialFromLd: string[] = [];
  for (const e of elements) {
    if (e.tagName !== "script" || (attr(e, "type") ?? "").toLowerCase() !== "application/ld+json") continue;
    let json: unknown;
    try {
      json = JSON.parse(textOf({ childNodes: e.childNodes } as unknown as Node));
    } catch {
      continue; // JSON-LD invalide : ignoré, jamais « réparé »
    }
    const visit = (v: unknown): void => {
      if (Array.isArray(v)) return v.forEach(visit);
      if (!v || typeof v !== "object") return;
      const r = v as Record<string, unknown>;
      visit(r["@graph"]);
      const types = ([] as unknown[]).concat(r["@type"] ?? []).filter((t): t is string => typeof t === "string");
      if (types.length === 0) return;
      const str = (x: unknown) => (typeof x === "string" ? clean(x) : "");
      const sn = (label: string) => cut(`${types[0]} · ${label}`, 300);
      const sector = types.map((t) => SCHEMA_SECTOR[t]).find(Boolean);
      if (sector) add({ key: "identity.sector", value: sector, evidenceType: "structured_data", snippet: `@type: ${types.join(", ")}` });
      if (str(r["name"]) && types.some((t) => t !== "WebSite" || true)) add({ key: "identity.commercial_name", value: str(r["name"]), evidenceType: "structured_data", snippet: sn(`name: ${str(r["name"])}`) });
      if (str(r["legalName"])) add({ key: "identity.legal_name", value: str(r["legalName"]), evidenceType: "structured_data", snippet: sn(`legalName: ${str(r["legalName"])}`) });
      if (str(r["description"]).length >= 30) add({ key: "identity.description", value: cut(str(r["description"]), 500), evidenceType: "structured_data", snippet: cut(str(r["description"]), 300) });
      if (str(r["slogan"])) add({ key: "brand.promise", value: str(r["slogan"]), evidenceType: "structured_data", snippet: sn(`slogan: ${str(r["slogan"])}`), selfDeclared: true });
      if (str(r["telephone"])) add({ key: "contact.phone", value: str(r["telephone"]), evidenceType: "structured_data", snippet: sn(`telephone: ${str(r["telephone"])}`) });
      if (str(r["email"])) add({ key: "contact.email", value: str(r["email"]), evidenceType: "structured_data", snippet: sn(`email: ${str(r["email"])}`) });
      const logo = typeof r["logo"] === "string" ? r["logo"] : ((r["logo"] as Record<string, unknown> | undefined)?.["url"] as string | undefined);
      if (logo) add({ key: "brand.logo", value: new URL(logo, o.pageUrl).toString(), evidenceType: "structured_data", snippet: sn(`logo: ${logo}`) });
      const founded = str(r["foundingDate"]).match(/\d{4}/)?.[0];
      if (founded) add({ key: "identity.founding_year", value: founded, evidenceType: "structured_data", snippet: sn(`foundingDate: ${str(r["foundingDate"])}`) });
      const addr = r["address"];
      if (addr && typeof addr === "object") {
        const a = addr as Record<string, unknown>;
        const line = [str(a["streetAddress"]), str(a["addressLocality"]), str(a["addressCountry"])].filter(Boolean).join(", ");
        if (line) add({ key: "identity.location.address", value: line, evidenceType: "structured_data", snippet: sn(`address: ${line}`) });
        if (str(a["addressLocality"])) add({ key: "identity.location.city", value: str(a["addressLocality"]), evidenceType: "structured_data", snippet: sn(`addressLocality: ${str(a["addressLocality"])}`) });
      }
      const hours = ([] as unknown[]).concat(r["openingHours"] ?? []).filter((x): x is string => typeof x === "string");
      if (hours.length > 0) add({ key: "contact.hours", value: hours.join(" ; "), evidenceType: "structured_data", snippet: sn(`openingHours: ${hours.join(" ; ")}`) });
      for (const s of ([] as unknown[]).concat(r["sameAs"] ?? [])) if (typeof s === "string") socialFromLd.push(s);
      const catalog = r["hasOfferCatalog"] as Record<string, unknown> | undefined;
      for (const it of ([] as unknown[]).concat(catalog?.["itemListElement"] ?? [])) {
        const name = str((it as Record<string, unknown>)?.["name"]);
        if (name) add({ key: "offer.service", value: cut(name, 120), evidenceType: "structured_data", snippet: sn(`OfferCatalog: ${name}`), selfDeclared: true });
      }
    };
    visit(json);
  }

  // --- téléphones, WhatsApp, e-mails ---
  for (const l of links) {
    const href = l.href.trim();
    if (/^tel:/i.test(href)) {
      const raw = decodeURIComponent(href.slice(4));
      add({ key: "contact.phone", value: raw, evidenceType: "published_link", snippet: `Lien téléphone : ${href}${l.text ? ` (« ${cut(l.text, 60)} »)` : ""}` });
    } else if (/^mailto:/i.test(href)) {
      const mail = href.slice(7).split("?")[0]!;
      if (/@/.test(mail)) add({ key: "contact.email", value: decodeURIComponent(mail), evidenceType: "published_link", snippet: `Lien e-mail : ${href}` });
    } else if (/(wa\.me|api\.whatsapp\.com|web\.whatsapp\.com)/i.test(href)) {
      let num: string | null = null;
      try {
        const u = new URL(href, o.pageUrl);
        num = u.searchParams.get("phone") ?? u.pathname.replace(/\D/g, "");
      } catch {
        /* lien invalide */
      }
      const n = num ? normalizePhone(num.startsWith("+") ? num : `+${num.replace(/\D/g, "")}`) : null;
      if (n) add({ key: "contact.whatsapp", value: n, evidenceType: "published_link", snippet: `Lien WhatsApp : ${cut(href, 120)}` });
    }
  }
  for (const p of extractPhones(fullText)) add({ key: "contact.phone", value: p, evidenceType: "official_text", snippet: around(fullText, p.replace(/^\+224/, "").slice(0, 3)) });
  for (const raw of new Set(fullText.match(EMAIL_RE) ?? [])) {
    const m = raw.replace(/[.,;:!?)]+$/, "");
    add({ key: "contact.email", value: m.toLowerCase(), evidenceType: "official_text", snippet: around(fullText, m) });
  }

  // --- réseaux sociaux : liens PUBLIÉS par l'entreprise (aucune page de réseau social n'est consultée) ---
  for (const href of [...links.map((l) => l.href), ...socialFromLd]) {
    let u: URL;
    try {
      u = new URL(href, o.pageUrl);
    } catch {
      continue;
    }
    if ((u.protocol !== "https:" && u.protocol !== "http:") || SHARE_RE.test(u.href)) continue;
    const spec = SOCIAL.find((s) => s.re.test(u.hostname.toLowerCase()));
    if (!spec || u.pathname.replace(/\//g, "") === "") continue;
    const canonical = `${u.protocol}//${u.hostname.replace(/^m\./, "www.")}${u.pathname.replace(/\/+$/, "")}`;
    add({ key: spec.key, value: canonical, evidenceType: "published_link", snippet: `Lien publié sur le site officiel : ${cut(u.href, 160)}` });
  }

  // --- adresse, ville, horaires ---
  for (const b of blocks) {
    if (b.kind === "address" && b.text.length >= 8) add({ key: "identity.location.address", value: cut(b.text, 160), evidenceType: "official_text", snippet: cut(b.text, 200) });
  }
  for (const b of blocks.filter((x) => (x.kind === "p" || x.kind === "li") && (x.region === "footer" || o.role === "contact" || o.role === "home"))) {
    if (ADDRESS_RE.test(b.text) && b.text.length <= 200 && /\d|conakry|kindia|kankan|lab[eé]|nz[eé]r[eé]kor[eé]|bok[eé]|mamou|fria/i.test(b.text) && !/[.!?]\s+[A-Z]/.test(b.text.slice(0, 120))) {
      add({ key: "identity.location.address", value: cut(b.text.replace(/^(adresse|nous trouver)\s*:\s*/i, ""), 160), evidenceType: "official_text", snippet: cut(b.text, 200) });
    }
    if (HOURS_RE.test(b.text) && b.text.length <= 220) add({ key: "contact.hours", value: cut(b.text.replace(/^(horaires?( d['’]ouverture)?)\s*:\s*/i, ""), 200), evidenceType: "official_text", snippet: cut(b.text, 220) });
  }
  if (o.knownCity && new RegExp(`\\b${o.knownCity.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(blocks.filter((b) => b.region === "footer" || b.kind === "address").map((b) => b.text).join(" "))) {
    const src = blocks.find((b) => (b.region === "footer" || b.kind === "address") && new RegExp(`\\b${o.knownCity!}\\b`, "i").test(b.text));
    if (src) add({ key: "identity.location.city", value: o.knownCity, evidenceType: "official_text", snippet: cut(src.text, 200) });
  }

  // --- offre : services et produits sous des rubriques explicites ---
  let items = 0;
  const seenItem = new Set<string>();
  const addOffer = (title: string, desc: string, kind: "service" | "product", snippet: string) => {
    const priceMatch = PRICE_RE.exec(`${title} ${desc}`);
    const cleanTitle = clean(title.replace(PRICE_RE, "").replace(/[\s:–—-]+$/, "").replace(/^[•·\-–—*]\s*/, ""));
    if (cleanTitle.endsWith("?") || cleanTitle.length < 3 || cleanTitle.length > 120 || seenItem.has(`${kind}:${cleanTitle.toLowerCase()}`) || items >= 40) return;
    if (/^(accueil|contact|à propos|a propos|mentions|connexion|panier)/i.test(cleanTitle)) return;
    seenItem.add(`${kind}:${cleanTitle.toLowerCase()}`);
    items++;
    add({ key: `offer.${kind}`, value: cleanTitle, valueJson: desc ? { description: cut(desc, 300) } : undefined, evidenceType: "official_text", snippet: cut(snippet, 300), selfDeclared: true });
    if (priceMatch) {
      const amount = priceMatch[1]!.replace(/\D/g, "");
      const cur = /fg|gnf|gfn|guin/i.test(priceMatch[2]!) ? "GNF" : priceMatch[2]!.toUpperCase().replace(/\s/g, "");
      add({ key: "offer.price", value: `${cleanTitle} : ${Number(amount).toLocaleString("fr-FR").replace(/\u202f/g, " ")} ${cur}`, valueJson: { item: cleanTitle, amount: Number(amount), currency: cur }, evidenceType: "official_text", snippet: cut(snippet, 300) });
    }
  };
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.region === "nav") continue;
    const sectionHead = b.kind === "h" ? [...b.ctx, b.text] : b.ctx;
    const excluded = sectionHead.some((h) => TESTI_HEAD.test(h) || WHY_HEAD.test(h) || FAQ_HEAD.test(h));
    const inServices = sectionHead.some((h) => SERVICES_HEAD.test(h)) && !excluded;
    const inProducts = sectionHead.some((h) => PRODUCTS_HEAD.test(h)) && !excluded;
    if (!inServices && !inProducts) continue;
    const kind: "service" | "product" = inProducts && !inServices ? "product" : (sectionHead.some((h) => PRODUCTS_HEAD.test(h)) ? "product" : "service");
    if (b.kind === "li" && b.region !== "footer" && b.text.length <= 220) {
      const [t, ...rest] = b.text.split(/\s[–—-]\s|\s:\s|:\s/);
      addOffer(t!, rest.join(" – "), kind, b.text);
    } else if (b.kind === "h" && b.level >= 3 && !SERVICES_HEAD.test(b.text) && !PRODUCTS_HEAD.test(b.text)) {
      const next = blocks[i + 1];
      addOffer(b.text, next && next.kind === "p" ? next.text : "", kind, `${b.text}${next && next.kind === "p" ? ` — ${next.text}` : ""}`);
    }
  }

  // --- présentation, promesse, arguments, clientèle, différenciation ---
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.kind === "p" && b.region !== "nav" && b.text.length >= 80 && (o.role === "about" || b.ctx.some((c) => ABOUT_HEAD.test(c)))) {
      add({ key: "identity.description", value: cut(b.text, 500), evidenceType: "official_text", snippet: cut(b.text, 300) });
    }
    if (b.kind === "h" && b.level === 1 && b.region !== "nav") {
      const words = b.text.split(" ").length;
      const isName = o.knownName && nameSimilarity(normalizeName(b.text), normalizeName(o.knownName)) >= 0.8;
      if (words >= 3 && words <= 20 && !isName && !/^(accueil|bienvenue)$/i.test(b.text)) add({ key: "brand.promise", value: cut(b.text, 200), evidenceType: "official_text", snippet: `Titre principal : ${cut(b.text, 200)}`, selfDeclared: true });
      const n = blocks[i + 1];
      const oneSentence = n ? splitSentences(n.text).length <= 1 && !/[.!?…]\s+\S/.test(n.text) : false;
      if (n && n.kind === "p" && oneSentence && !/\d/.test(n.text) && !/en construction|bient[oô]t|coming soon/i.test(n.text) && n.text.split(" ").length >= 4 && n.text.split(" ").length <= 22 && n.region !== "nav") {
        add({ key: "brand.promise", value: cut(n.text, 200), evidenceType: "official_text", snippet: `Sous le titre principal : ${cut(n.text, 220)}`, selfDeclared: true });
      }
    }
    if (b.region === "nav" || (b.kind !== "p" && b.kind !== "li" && b.kind !== "quote")) continue;
    for (const s of b.kind === "p" || b.kind === "quote" ? splitSentences(b.text) : [b.text]) {
      if (s.length > 240) continue;
      const inWhy = b.ctx.some((c) => WHY_HEAD.test(c));
      if (inWhy) add({ key: "market.arguments", value: cut(s, 220), evidenceType: "official_text", snippet: cut(s, 240), selfDeclared: true });
      if (b.kind !== "quote" && CUSTOMER_RE.test(s)) add({ key: "market.customers", value: cut(s, 220), evidenceType: "official_text", snippet: cut(s, 240), selfDeclared: true });
      if (b.kind !== "quote" && PROBLEM_RE.test(s) && s.length >= 30) add({ key: "market.problems_solved", value: cut(s, 220), evidenceType: "official_text", snippet: cut(s, 240), selfDeclared: true });
      else if (b.kind !== "quote" && NEED_RE.test(s) && s.length >= 30) add({ key: "market.needs", value: cut(s, 220), evidenceType: "official_text", snippet: cut(s, 240), selfDeclared: true });
      if (b.kind !== "quote" && DIFF_RE.test(s) && !PRICE_RE.test(s) && b.region !== "footer") add({ key: "offer.differentiator", value: cut(s, 220), evidenceType: "official_text", snippet: cut(s, 240), selfDeclared: true });
      if (b.kind !== "quote" && REASSURE_RE.test(s) && /certifi|agr[eé]|garanti|iso|label|membre|licenci|autoris/i.test(s)) add({ key: "brand.reassurance", value: cut(s, 220), evidenceType: "official_text", snippet: cut(s, 240), selfDeclared: true });
      for (const re of FOUNDING_RES) {
        const y = re.exec(s)?.[1];
        if (y && Number(y) >= 1900 && Number(y) <= o.now.getUTCFullYear() && !/©/.test(s)) {
          add({ key: "identity.founding_year", value: y, evidenceType: "official_text", snippet: cut(s, 240), selfDeclared: true });
          break;
        }
      }
      const size = SIZE_RE.exec(s);
      if (size) add({ key: "identity.size", value: `${size[1]} ${size[2]}`, evidenceType: "official_text", snippet: cut(s, 240), selfDeclared: true });
    }
  }

  // --- identité légale (pied de page, page légale) ---
  const legalText = blocks.filter((b) => b.region === "footer" || o.role === "legal").map((b) => b.text).join(" ");
  const lf = LEGAL_FORM_RE.exec(legalText);
  if (lf) add({ key: "identity.legal_name", value: `${clean(lf[1]!)} ${lf[2]}`, evidenceType: "official_text", snippet: around(legalText, lf[0]!, 60) });
  const rccm = RCCM_RE.exec(legalText || fullText);
  if (rccm) add({ key: "identity.registration_number", value: `RCCM ${rccm[1]}`, evidenceType: "official_text", snippet: around(legalText || fullText, rccm[0]!, 50) });

  // --- logo (image dont le nom, la classe ou le texte alternatif indique un logo) ---
  for (const e of elements) {
    if (e.tagName !== "img") continue;
    const src = attr(e, "src") ?? "";
    if (/logo/i.test(`${src} ${attr(e, "alt") ?? ""} ${attr(e, "class") ?? ""} ${attr(e, "id") ?? ""}`) && src && !src.startsWith("data:")) {
      try {
        add({ key: "brand.logo", value: new URL(src, o.pageUrl).toString(), evidenceType: "published_link", snippet: `<img src="${cut(src, 120)}" alt="${cut(attr(e, "alt") ?? "", 60)}">` });
      } catch {
        /* URL invalide */
      }
      break;
    }
  }

  // --- FAQ ---
  let faq = 0;
  for (let i = 0; i < blocks.length && faq < 10; i++) {
    const b = blocks[i]!;
    if ((b.kind === "h" || b.kind === "summary" || b.kind === "dt") && b.text.trim().endsWith("?") && b.text.length <= 200) {
      const a = blocks[i + 1];
      if (a && (a.kind === "p" || a.kind === "dd" || a.kind === "li") && a.text.length >= 10) {
        faq++;
        add({ key: "content.faq", value: b.text, valueJson: { question: b.text, answer: cut(a.text, 400) }, evidenceType: "official_text", snippet: cut(`${b.text} ${a.text}`, 300), selfDeclared: true });
      }
    }
  }
  // <details><summary>Q</summary>R</details> : le résumé est suivi de la réponse dans le même bloc
  // (couvert par le parcours ci-dessus quand la réponse est un paragraphe).

  // --- témoignages publics ---
  let testi = 0;
  const addQuote = (q: string, who: string | null) => {
    const quote = clean(q.trim().replace(/^[«"“]\s*|\s*[»"”]$/g, ""));
    if (quote.length < 20 || quote.length > 400 || testi >= 6) return;
    testi++;
    add({ key: "content.testimonial", value: cut(quote, 300), valueJson: { quote: cut(quote, 300), attribution: who }, evidenceType: "official_text", snippet: cut(who ? `${quote} — ${who}` : quote, 300), selfDeclared: true });
  };
  for (const b of blocks) {
    if (b.kind === "quote") {
      const m = /[—–-]\s*([A-ZÉ][^—–-]{2,60})$/.exec(b.text);
      addQuote(m ? b.text.slice(0, m.index) : b.text, m ? clean(m[1]!) : null);
    } else if ((b.kind === "p" || b.kind === "li") && b.ctx.some((c) => TESTI_HEAD.test(c)) && b.region !== "nav" && /^[«"“]/.test(b.text)) {
      const m = /[»"”]\s*[—–-]?\s*([A-ZÉ][^»"”]{2,60})$/.exec(b.text);
      addQuote(m ? b.text.slice(0, m.index + 1) : b.text, m ? clean(m[1]!) : null);
    }
  }

  void SERVICES_HEAD;
  return { observations: obs, links, stylesheets, colorCounts, fonts: [...fonts], text: fullText };
}

// ---------- signaux de ton ----------

export function computeSignals(texts: string[], colorCounts: Record<string, number>, fonts: string[]): ContentSignals {
  const all = texts.join(" ");
  const words = all === "" ? 0 : all.split(/\s+/).length;
  const count = (re: RegExp) => (all.match(re) ?? []).length;
  const vous = count(/\b(vous|votre|vos)\b/gi);
  const tu = count(/\b(tu|ton|ta|tes|toi)\b/gi);
  const sentences = splitSentences(all);
  const ranked = Object.entries(colorCounts).sort((a, b) => b[1] - a[1]);
  // regroupe les teintes proches (24 niveaux par canal) pour ne pas compter deux fois la même couleur
  const buckets = new Set(ranked.filter(([, n]) => n >= 2).map(([hex]) => [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) / 40)).join("-")));
  return {
    pagesAnalyzed: texts.length, words,
    formality: vous === 0 && tu === 0 ? "indéterminé" : vous >= tu * 2 ? "vous" : tu >= vous * 2 ? "tu" : "mixte",
    exclamationsPer1000: words === 0 ? 0 : Math.round((count(/!/g) / words) * 1000 * 10) / 10,
    emojiCount: count(/\p{Extended_Pictographic}/gu),
    avgSentenceWords: sentences.length === 0 ? 0 : Math.round((sentences.reduce((a, s) => a + s.split(" ").length, 0) / sentences.length) * 10) / 10,
    qualityTerms: count(/\b(premium|haut de gamme|luxe|excellence|prestige|raffin[eé]|exclusif|sur mesure)\b/gi),
    priceTerms: count(/\b([eé]conomique|abordable|petit prix|prix (bas|doux|imbattable)|promo(tion)?|pas cher|tarifs? (attractifs?|r[eé]duits?))\b/gi),
    craftTerms: count(/\b(artisan(?:al|ale|aux|ales|s|at)?|traditionnel(?:le)?s?|fait maison|savoir-faire|authentiques?|locaux|local|locale|terroir)\b/gi),
    warmthTerms: count(/\b(famille|convivial(e|it[eé])?|chaleureux|accueil|passion|plaisir|ensemble|bienvenue|sourire)\b/gi),
    paletteSize: buckets.size, fontFamilies: fonts.slice(0, 5),
  };
}
