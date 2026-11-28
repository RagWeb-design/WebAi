import { parse, type DefaultTreeAdapterMap } from "parse5";

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];
type TextNode = DefaultTreeAdapterMap["textNode"];

/**
 * Extraction des faits d'une page HTML. L'analyse est STATIQUE : le HTML est lu comme une donnée, jamais exécuté.
 * (parse5 ne lance aucun script, ne charge aucune ressource.)
 */

export interface PageImage {
  src: string;
  alt: string | null;
  width: string | null;
  height: string | null;
  loading: string | null;
  hasSrcset: boolean;
  inPicture: boolean;
}

export interface PageLink {
  href: string;
  text: string;
  rel: string;
  inNav: boolean;
  inFooter: boolean;
}

export interface PageScript {
  src: string | null;
  async: boolean;
  defer: boolean;
  module: boolean;
  inHead: boolean;
}

export interface PageForm {
  inputTypes: string[];
  hasTextarea: boolean;
  action: string | null;
}

export interface DocFacts {
  hasDoctype: boolean;
  doctypeName: string | null;
  lang: string | null;
  title: string | null;
  metaDescription: string | null;
  metaRobots: string | null;
  viewport: string | null;
  charset: string | null;
  canonical: string | null;
  headings: { level: number; text: string }[];
  images: PageImage[];
  links: PageLink[];
  scripts: PageScript[];
  stylesheets: string[];
  inlineStyleBlocks: string[];
  styleAttributeCount: number;
  forms: PageForm[];
  landmarks: Record<"header" | "nav" | "main" | "footer" | "section" | "article" | "aside", number>;
  /** Balises et attributs obsolètes (font, center, marquee, bgcolor…), avec leur nombre. */
  deprecated: Record<string, number>;
  tableCount: number;
  nestedTableCount: number;
  iframeCount: number;
  /** Objets Flash ou Java (obsolètes, ne fonctionnent plus sur les navigateurs modernes). */
  legacyPluginCount: number;
  structuredDataTypes: string[];
  text: string;
  wordCount: number;
  /** Faux positif possible : une page vide + des scripts évoque une application qui exige du JavaScript. */
  looksLikeJsApp: boolean;
  buttons: { text: string; href: string | null; tag: string }[];
  telLinks: string[];
  mailtoLinks: string[];
  hasAddressElement: boolean;
}

const SKIP_TEXT = new Set(["script", "style", "noscript", "template", "head"]);
const DEPRECATED_TAGS = ["font", "center", "marquee", "blink", "frameset", "frame", "big", "strike", "basefont", "acronym", "applet", "isindex"];
const DEPRECATED_ATTRS = ["bgcolor", "background", "align", "valign", "cellpadding", "cellspacing", "hspace", "vspace", "border", "text", "link", "vlink", "alink"];
const ATTR_TAGS_FOR_DEPRECATED = new Set(["body", "table", "tr", "td", "th", "img", "div", "p", "h1", "h2", "h3", "hr"]);

const isElement = (n: Node): n is Element => "tagName" in n;
const isText = (n: Node): n is TextNode => n.nodeName === "#text";
const attr = (el: Element, name: string): string | null => el.attrs.find((a) => a.name === name)?.value ?? null;
const children = (n: Node): Node[] => ("childNodes" in n ? (n.childNodes as Node[]) : []);

function textOf(n: Node, out: string[] = []): string[] {
  if (isText(n)) out.push(n.value);
  else if (isElement(n) && !SKIP_TEXT.has(n.tagName)) for (const c of children(n)) textOf(c, out);
  else if (!isElement(n)) for (const c of children(n)) textOf(c, out);
  return out;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

export function parseHtml(html: string): DocFacts {
  const doc = parse(html);
  const facts: DocFacts = {
    hasDoctype: false, doctypeName: null, lang: null, title: null, metaDescription: null, metaRobots: null, viewport: null, charset: null,
    canonical: null, headings: [], images: [], links: [], scripts: [], stylesheets: [], inlineStyleBlocks: [], styleAttributeCount: 0, forms: [],
    landmarks: { header: 0, nav: 0, main: 0, footer: 0, section: 0, article: 0, aside: 0 }, deprecated: {}, tableCount: 0, nestedTableCount: 0,
    iframeCount: 0, legacyPluginCount: 0, structuredDataTypes: [], text: "", wordCount: 0, looksLikeJsApp: false, buttons: [], telLinks: [],
    mailtoLinks: [], hasAddressElement: false,
  };

  for (const n of doc.childNodes as Node[]) {
    if (n.nodeName === "#documentType") {
      facts.hasDoctype = true;
      facts.doctypeName = (n as DefaultTreeAdapterMap["documentType"]).name || null;
    }
  }

  const bump = (k: string) => (facts.deprecated[k] = (facts.deprecated[k] ?? 0) + 1);

  const visit = (n: Node, ctx: { inHead: boolean; inNav: boolean; inFooter: boolean; tableDepth: number; inPicture: boolean }) => {
    if (!isElement(n)) {
      for (const c of children(n)) visit(c, ctx);
      return;
    }
    const tag = n.tagName;
    const next = { ...ctx };
    if (tag === "head") next.inHead = true;
    if (tag === "body") next.inHead = false;
    if (tag === "nav") next.inNav = true;
    if (tag === "footer") next.inFooter = true;
    if (tag === "picture") next.inPicture = true;

    if (tag === "html") facts.lang = attr(n, "lang");
    if (tag === "title" && facts.title === null) facts.title = clean(textOf(n).join(""));
    if (tag === "meta") {
      const name = (attr(n, "name") ?? "").toLowerCase();
      const content = attr(n, "content");
      if (name === "description") facts.metaDescription = content;
      else if (name === "robots") facts.metaRobots = content;
      else if (name === "viewport") facts.viewport = content;
      if (attr(n, "charset") !== null) facts.charset = attr(n, "charset");
      if ((attr(n, "http-equiv") ?? "").toLowerCase() === "content-type" && content) facts.charset ??= content;
    }
    if (tag === "link") {
      const rel = (attr(n, "rel") ?? "").toLowerCase();
      if (rel.split(/\s+/).includes("canonical")) facts.canonical = attr(n, "href");
      if (rel.split(/\s+/).includes("stylesheet") && attr(n, "href")) facts.stylesheets.push(attr(n, "href")!);
    }
    if (/^h[1-6]$/.test(tag)) facts.headings.push({ level: Number(tag[1]), text: clean(textOf(n).join("")) });
    if (tag === "img") {
      facts.images.push({
        src: attr(n, "src") ?? attr(n, "data-src") ?? "", alt: attr(n, "alt"), width: attr(n, "width"), height: attr(n, "height"),
        loading: attr(n, "loading"), hasSrcset: attr(n, "srcset") !== null, inPicture: ctx.inPicture,
      });
    }
    if (tag === "a") {
      const href = attr(n, "href");
      const text = clean(textOf(n).join("")) || clean(attr(n, "aria-label") ?? attr(n, "title") ?? "");
      if (href !== null) {
        facts.links.push({ href, text, rel: (attr(n, "rel") ?? "").toLowerCase(), inNav: ctx.inNav, inFooter: ctx.inFooter });
        if (href.toLowerCase().startsWith("tel:")) facts.telLinks.push(href.slice(4));
        if (href.toLowerCase().startsWith("mailto:")) facts.mailtoLinks.push(href.slice(7).split("?")[0]!);
      }
      facts.buttons.push({ text, href, tag: "a" });
    }
    if (tag === "button" || (tag === "input" && ["submit", "button"].includes((attr(n, "type") ?? "").toLowerCase()))) {
      facts.buttons.push({ text: clean(textOf(n).join("")) || (attr(n, "value") ?? ""), href: null, tag });
    }
    if (tag === "script") {
      const type = (attr(n, "type") ?? "").toLowerCase();
      if (type === "application/ld+json") {
        const raw = textOf({ childNodes: n.childNodes } as unknown as Node).join("");
        try {
          const json = JSON.parse(raw) as unknown;
          const collect = (v: unknown) => {
            if (Array.isArray(v)) v.forEach(collect);
            else if (v && typeof v === "object") {
              const t = (v as Record<string, unknown>)["@type"];
              if (typeof t === "string") facts.structuredDataTypes.push(t);
              else if (Array.isArray(t)) facts.structuredDataTypes.push(...t.filter((x): x is string => typeof x === "string"));
              collect((v as Record<string, unknown>)["@graph"]);
            }
          };
          collect(json);
        } catch {
          /* JSON-LD invalide : ignoré */
        }
      } else {
        facts.scripts.push({ src: attr(n, "src"), async: attr(n, "async") !== null, defer: attr(n, "defer") !== null, module: type === "module", inHead: ctx.inHead });
      }
    }
    if (tag === "style") facts.inlineStyleBlocks.push(textOf({ childNodes: n.childNodes } as unknown as Node).join(""));
    if (attr(n, "style") !== null) facts.styleAttributeCount++;
    if (tag === "form") {
      const inputTypes: string[] = [];
      let hasTextarea = false;
      const scan = (m: Node) => {
        if (isElement(m)) {
          if (m.tagName === "input") inputTypes.push((attr(m, "type") ?? "text").toLowerCase());
          if (m.tagName === "textarea") hasTextarea = true;
        }
        for (const c of children(m)) scan(c);
      };
      scan(n);
      facts.forms.push({ inputTypes, hasTextarea, action: attr(n, "action") });
    }
    if (tag in facts.landmarks) facts.landmarks[tag as keyof DocFacts["landmarks"]]++;
    if (tag === "address") facts.hasAddressElement = true;
    if (DEPRECATED_TAGS.includes(tag)) bump(tag);
    if (ATTR_TAGS_FOR_DEPRECATED.has(tag)) for (const a of DEPRECATED_ATTRS) if (attr(n, a) !== null && !(a === "border" && tag === "img")) bump(`@${a}`);
    if (tag === "table") {
      facts.tableCount++;
      if (ctx.tableDepth > 0) facts.nestedTableCount++;
      next.tableDepth = ctx.tableDepth + 1;
    }
    if (tag === "iframe") facts.iframeCount++;
    if (tag === "applet") facts.legacyPluginCount++;
    if (tag === "embed" || tag === "object") {
      const hint = `${attr(n, "type") ?? ""} ${attr(n, "src") ?? ""} ${attr(n, "data") ?? ""} ${attr(n, "classid") ?? ""}`.toLowerCase();
      if (/flash|\.swf|shockwave|java/.test(hint)) facts.legacyPluginCount++;
    }
    for (const c of children(n)) visit(c, next);
    // contenu d'un <template> : ignoré volontairement
  };
  visit(doc as unknown as Node, { inHead: false, inNav: false, inFooter: false, tableDepth: 0, inPicture: false });

  facts.text = clean(textOf(doc as unknown as Node).join(" "));
  facts.wordCount = facts.text === "" ? 0 : facts.text.split(" ").length;
  const hasAppRoot = /<div[^>]+id=["'](root|app|__next|___gatsby|__nuxt)["']/i.test(html);
  facts.looksLikeJsApp = facts.wordCount < 25 && facts.scripts.some((s) => s.src !== null || s.module) && (hasAppRoot || facts.scripts.length >= 2);
  return facts;
}

/** Résout une URL de lien par rapport à la page. Renvoie null pour les schémas non web (mailto, tel, javascript…). */
export function resolveWebUrl(href: string, base: string): URL | null {
  const h = href.trim();
  if (h === "" || h.startsWith("#")) return null;
  try {
    const u = new URL(h, base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    return u;
  } catch {
    return null;
  }
}
