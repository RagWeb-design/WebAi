import { parse, type DefaultTreeAdapterMap } from "parse5";
import type { SiteConfig } from "./config";
import { textsOf } from "./config";
import { themeContrastReport } from "./theme";
import type { RenderMode, SiteFile } from "./render";

/**
 * Validation statique d'un site GÉNÉRÉ (sans navigateur) : structure, SEO de base, accessibilité, liens, formulaires, images,
 * poids, sécurité et — surtout — VÉRACITÉ : tout chiffre, prix, année, adresse électronique ou affirmation commerciale visible
 * doit provenir de la configuration (donc du dossier). Un gabarit qui inventerait une information est détecté ici.
 */

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];

export type CheckStatus = "pass" | "warn" | "fail" | "skipped";
export type Category = "structure" | "seo" | "accessibility" | "links" | "forms" | "images" | "performance" | "security" | "truthfulness" | "responsive" | "navigation" | "console" | "compilation";

export interface Check {
  id: string;
  category: Category;
  status: CheckStatus;
  detail: string;
  page?: string;
}

export const BUDGETS = { htmlBytes: 60_000, cssBytes: 40_000, jsBytes: 8_000, pageBytes: 150_000, requests: 8 } as const;

const isEl = (n: Node): n is Element => "tagName" in n;
const kids = (n: Node): Node[] => ("childNodes" in n ? (n.childNodes as Node[]) : []);
const attr = (e: Element, n: string) => e.attrs.find((a) => a.name === n)?.value ?? null;
const hasClass = (e: Element, c: string) => (attr(e, "class") ?? "").split(/\s+/).includes(c);

interface Doc { path: string; source: string; elements: Element[]; text: string; root: Node }

function load(f: SiteFile): Doc {
  const source = f.content.toString("utf8");
  const root = parse(source) as unknown as Node;
  const elements: Element[] = [];
  const textParts: string[] = [];
  const walk = (n: Node, hidden: boolean) => {
    if (isEl(n)) {
      elements.push(n);
      const skip = hidden || n.tagName === "script" || n.tagName === "style" || n.tagName === "noscript" || hasClass(n, "todo") || hasClass(n, "review-bar") || hasClass(n, "prov");
      for (const c of kids(n)) walk(c, skip);
    } else if (n.nodeName === "#text" && !hidden) textParts.push((n as DefaultTreeAdapterMap["textNode"]).value);
    else for (const c of kids(n)) walk(c, hidden);
  };
  walk(root, false);
  return { path: f.path, source, elements, text: textParts.join(" ").replace(/\s+/g, " ").trim(), root };
}
const textOf = (e: Element): string => {
  const out: string[] = [];
  const walk = (n: Node) => { if (n.nodeName === "#text") out.push((n as DefaultTreeAdapterMap["textNode"]).value); else for (const c of kids(n)) walk(c); };
  walk(e);
  return out.join(" ").replace(/\s+/g, " ").trim();
};

/** Corpus autorisé : tout ce que la configuration autorise à afficher (textes sourcés, nom, prix, valeurs contredites en version interne). */
export function allowedCorpus(config: SiteConfig, mode: RenderMode): string {
  const parts: string[] = [config.identity.name.text, config.identity.city ?? "", config.identity.sectorLabel ?? "", config.demo.banner, config.demo.disclaimer];
  for (const p of config.pages) {
    parts.push(p.title, p.navLabel, p.description);
    for (const s of p.sections) {
      for (const t of textsOf(s)) if (t.prov.origin !== "placeholder" || mode === "review") parts.push(t.text);
      if (s.type === "services" || s.type === "products") for (const i of s.items) if (i.price) parts.push(`${i.price.amount.toLocaleString("fr-FR")} ${i.price.currency}`, String(i.price.amount));
      if (s.type === "gallery") for (const i of s.images) parts.push(i.alt, i.caption ?? "");
      if (s.type === "contact") for (const so of s.social) parts.push(so.label);
    }
  }
  if (mode === "review") for (const c of config.conflicts) parts.push(...c.values);
  return parts.join(" \n ");
}

const digitsOnly = (s: string) => s.replace(/\D/g, "");
const CLAIM_WORDS = ["certifi", "agréé", "agree", "garanti", "depuis", "ans d", "meilleur", "leader", "primé", "récompens", "satisfait", "témoign", "numéro 1", "n°1"];

export interface StaticOptions {
  config: SiteConfig;
  mode: RenderMode;
}

export function validateStatic(files: SiteFile[], o: StaticOptions): Check[] {
  const checks: Check[] = [];
  const add = (id: string, category: Category, status: CheckStatus, detail: string, page?: string) => void checks.push({ id, category, status, detail, ...(page ? { page } : {}) });
  const byPath = new Map(files.map((f) => [f.path, f]));
  const pages = files.filter((f) => f.path.endsWith(".html")).map(load);
  const css = byPath.get("assets/site.css");
  const js = byPath.get("assets/site.js");
  const corpus = allowedCorpus(o.config, o.mode);
  const corpusLower = corpus.toLowerCase();
  const corpusDigits = digitsOnly(corpus);

  if (pages.length === 0) add("structure.pages", "structure", "fail", "Aucune page HTML générée.");
  if (!pages.some((p) => p.path === "index.html")) add("structure.home", "structure", "fail", "Page d'accueil absente.");
  const expectedPages = o.config.pages.filter((p) => p.visibility === "all" || o.mode === "review").length;
  add("structure.page-count", "structure", pages.length === expectedPages ? "pass" : "fail", `${pages.length} page(s) générée(s) pour ${expectedPages} prévue(s).`);

  const titles = new Map<string, string>();
  const descs = new Map<string, string>();
  for (const d of pages) {
    const q = (tag: string) => d.elements.filter((e) => e.tagName === tag);
    const html = q("html")[0];
    const P = d.path;
    // --- structure ---
    add("structure.doctype", "structure", /^<!doctype html>/i.test(d.source) ? "pass" : "fail", "Déclaration <!doctype html>.", P);
    add("structure.lang", "structure", html && attr(html, "lang") === "fr" ? "pass" : "fail", "Langue de la page (lang=\"fr\").", P);
    add("structure.charset", "structure", q("meta").some((m) => (attr(m, "charset") ?? "").toLowerCase() === "utf-8") ? "pass" : "fail", "Encodage UTF-8 déclaré.", P);
    add("structure.viewport", "structure", q("meta").some((m) => attr(m, "name") === "viewport" && /width=device-width/.test(attr(m, "content") ?? "")) ? "pass" : "fail", "Balise viewport (affichage mobile).", P);
    const h1 = q("h1");
    add("structure.h1", "structure", h1.length === 1 ? "pass" : "fail", h1.length === 1 ? "Un seul titre principal (h1)." : `${h1.length} titre(s) h1 (un seul attendu).`, P);
    const levels = d.elements.filter((e) => /^h[1-6]$/.test(e.tagName)).map((e) => Number(e.tagName[1]));
    const skip = levels.some((l, i) => i > 0 && l - levels[i - 1]! > 1);
    add("accessibility.heading-order", "accessibility", skip ? "warn" : "pass", skip ? "Niveaux de titres sautés." : "Hiérarchie des titres cohérente.", P);
    const landmarks = ["header", "nav", "main", "footer"].filter((t) => q(t).length === 0);
    add("accessibility.landmarks", "accessibility", landmarks.length === 0 ? "pass" : "fail", landmarks.length === 0 ? "Repères header, nav, main, footer présents." : `Repères absents : ${landmarks.join(", ")}.`, P);
    const skipLink = q("a").find((a) => hasClass(a, "skip"));
    const target = skipLink ? (attr(skipLink, "href") ?? "").slice(1) : "";
    add("accessibility.skip-link", "accessibility", skipLink && d.elements.some((e) => attr(e, "id") === target) ? "pass" : "fail", "Lien d'évitement vers le contenu.", P);
    const ids = d.elements.map((e) => attr(e, "id")).filter((v): v is string => v !== null);
    add("structure.unique-ids", "structure", new Set(ids).size === ids.length ? "pass" : "fail", "Identifiants uniques.", P);
    // --- SEO de base ---
    const title = q("title")[0] ? textOf(q("title")[0]!) : "";
    add("seo.title", "seo", title.length >= 3 && title.length <= 70 ? "pass" : title.length > 70 ? "warn" : "fail", `Titre « ${title.slice(0, 50)} » (${title.length} caractères).`, P);
    const desc = q("meta").find((m) => attr(m, "name") === "description");
    const dc = desc ? (attr(desc, "content") ?? "") : "";
    add("seo.description", "seo", dc.length >= 30 ? "pass" : dc.length > 0 ? "warn" : "fail", dc ? `Description de ${dc.length} caractères.` : "Description absente.", P);
    const robots = q("meta").find((m) => attr(m, "name") === "robots");
    add("seo.noindex", "seo", robots && /noindex/.test(attr(robots, "content") ?? "") && /nofollow/.test(attr(robots, "content") ?? "") ? "pass" : "fail", "Protection contre l'indexation (noindex, nofollow).", P);
    if (titles.has(title)) add("seo.unique-title", "seo", "warn", `Titre identique à celui de ${titles.get(title)}.`, P);
    titles.set(title, P);
    if (dc && descs.has(dc)) add("seo.unique-description", "seo", "warn", `Description identique à celle de ${descs.get(dc)}.`, P);
    descs.set(dc, P);
    add("seo.open-graph", "seo", q("meta").some((m) => attr(m, "property") === "og:title") ? "pass" : "warn", "Balises Open Graph de base.", P);
    // --- démonstration non officielle ---
    add("demo.banner", "security", d.text.includes(o.config.demo.banner) ? "pass" : "fail", "Bandeau « démonstration non officielle » visible.", P);
    // --- accessibilité ---
    const noName = q("a").filter((a) => textOf(a) === "" && !attr(a, "aria-label"));
    add("accessibility.link-names", "accessibility", noName.length === 0 ? "pass" : "fail", noName.length === 0 ? "Tous les liens ont un nom." : `${noName.length} lien(s) sans nom.`, P);
    const badBtn = q("button").filter((b) => textOf(b) === "" && !attr(b, "aria-label"));
    add("accessibility.button-names", "accessibility", badBtn.length === 0 ? "pass" : "fail", "Boutons nommés.", P);
    add("accessibility.tabindex", "accessibility", d.elements.every((e) => !(Number(attr(e, "tabindex") ?? 0) > 0)) ? "pass" : "fail", "Aucun tabindex positif.", P);
    const toggle = q("button").find((b) => hasClass(b, "nav-toggle"));
    add("accessibility.menu-toggle", "accessibility", toggle && attr(toggle, "aria-expanded") !== null && attr(toggle, "aria-controls") !== null ? "pass" : "fail", "Bouton de menu mobile accessible (aria-expanded, aria-controls).", P);
    // --- images ---
    const imgs = q("img");
    const badImg = imgs.filter((i) => !(attr(i, "alt") ?? "").trim());
    add("images.alt", "images", badImg.length === 0 ? "pass" : "fail", imgs.length === 0 ? "Aucune image à décrire (aucune image tierce reprise)." : `${imgs.length - badImg.length}/${imgs.length} image(s) avec texte alternatif.`, P);
    const missing = imgs.filter((i) => { const s = attr(i, "src") ?? ""; return /^(https?:)?\/\//i.test(s) || !byPath.has(resolve(P, s)); });
    add("images.sources", "images", missing.length === 0 ? "pass" : "fail", missing.length === 0 ? "Toutes les images sont locales et présentes." : `${missing.length} image(s) distante(s) ou introuvable(s).`, P);
    add("images.dimensions", "images", imgs.every((i) => attr(i, "width") && attr(i, "height")) ? "pass" : "warn", "Dimensions déclarées (pas de saut de mise en page).", P);
    // --- formulaires ---
    for (const f of q("form")) {
      const labelled = d.elements.filter((e) => (e.tagName === "input" || e.tagName === "textarea") && attr(e, "type") !== "hidden").every((c) => { const id = attr(c, "id"); return id !== null && d.elements.some((l) => l.tagName === "label" && attr(l, "for") === id); });
      add("forms.labels", "forms", labelled ? "pass" : "fail", "Chaque champ a une étiquette.", P);
      add("forms.demo", "forms", attr(f, "data-demo") !== null && /Formulaire de démonstration/.test(textOf(f)) ? "pass" : "fail", "Formulaire clairement identifié comme démonstratif.", P);
      add("forms.no-action", "forms", attr(f, "action") === null && attr(f, "method") === null ? "pass" : "fail", "Aucune cible d'envoi (aucune donnée ne quitte la page).", P);
    }
    // --- liens ---
    let bad = 0;
    const problems: string[] = [];
    for (const a of q("a")) {
      const href = attr(a, "href");
      if (href === null) continue;
      if (/^(tel:|mailto:)/i.test(href)) continue;
      if (/^https:\/\//i.test(href)) {
        if (attr(a, "target") === "_blank" && !/noopener/.test(attr(a, "rel") ?? "")) { bad++; problems.push(`${href} sans rel=noopener`); }
        continue;
      }
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) { bad++; problems.push(`schéma refusé : ${href.slice(0, 30)}`); continue; }
      const [pathPart, hash] = href.split("#") as [string, string | undefined];
      const targetPath = pathPart === "" ? P : resolve(P, pathPart);
      const t = byPath.get(targetPath);
      if (!t) { bad++; problems.push(`lien brisé : ${href}`); continue; }
      if (hash && t.path.endsWith(".html") && !load(t).elements.some((e) => attr(e, "id") === hash)) { bad++; problems.push(`ancre introuvable : ${href}`); }
    }
    add("links.valid", "links", bad === 0 ? "pass" : "fail", bad === 0 ? "Liens internes valides, liens externes sûrs." : problems.slice(0, 3).join(" ; "), P);
    // --- sécurité ---
    const inline = d.elements.flatMap((e) => e.attrs.filter((a) => /^on/i.test(a.name)).map((a) => `${e.tagName}[${a.name}]`));
    add("security.inline-handlers", "security", inline.length === 0 ? "pass" : "fail", inline.length === 0 ? "Aucun gestionnaire d'événement en ligne." : `Gestionnaires en ligne : ${inline.slice(0, 3).join(", ")}.`, P);
    const scripts = q("script");
    add("security.scripts", "security", scripts.every((s) => /site\.js$/.test(attr(s, "src") ?? "") && textOf(s) === "") ? "pass" : "fail", "Seul notre script local est présent (aucun script en ligne ni tiers).", P);
    const banned = ["iframe", "object", "embed", "base", "applet", "frame"].filter((t) => q(t).length > 0);
    add("security.banned-elements", "security", banned.length === 0 && !q("meta").some((m) => (attr(m, "http-equiv") ?? "").toLowerCase() === "refresh") ? "pass" : "fail", banned.length === 0 ? "Aucun iframe, object, embed ni base." : `Éléments interdits : ${banned.join(", ")}.`, P);
    const remote = d.elements.flatMap((e) => ["src", "href", "action", "poster", "data"].map((n) => [e, n, attr(e, n)] as const)).filter(([e, n, v]) => v !== null && /^(https?:)?\/\//i.test(v) && !(e.tagName === "a" && n === "href"));
    add("security.remote-resources", "security", remote.length === 0 ? "pass" : "fail", remote.length === 0 ? "Aucune ressource externe (aucune requête tierce)." : `Ressources externes : ${remote.slice(0, 2).map(([e, n, v]) => `${e.tagName}[${n}]=${v}`).join(", ")}.`, P);
    const styleAttr = d.elements.filter((e) => attr(e, "style") !== null);
    add("security.inline-style", "security", styleAttr.length === 0 && q("style").length === 0 ? "pass" : "fail", "Aucun style en ligne (la politique CSP du site l'interdit).", P);
    // --- performance (statique) ---
    const htmlBytes = Buffer.byteLength(d.source);
    add("performance.html-size", "performance", htmlBytes <= BUDGETS.htmlBytes ? "pass" : "warn", `HTML : ${htmlBytes} octets (budget ${BUDGETS.htmlBytes}).`, P);
    const requests = 1 + q("link").filter((l) => attr(l, "href")).length + q("script").filter((s) => attr(s, "src")).length + imgs.length;
    add("performance.requests", "performance", requests <= BUDGETS.requests ? "pass" : "warn", `${requests} requête(s) par page (budget ${BUDGETS.requests}).`, P);
    add("performance.lazy-images", "performance", imgs.length <= 1 || imgs.slice(1).every((i) => attr(i, "loading") === "lazy") ? "pass" : "warn", "Images chargées à la demande.", P);
    // --- véracité ---
    const text = d.text;
    const tokens = text.match(/\d[\d\s.,]*\d|\d/g) ?? [];
    const invented = tokens.map((t) => digitsOnly(t)).filter((t) => t !== "" && !corpusDigits.includes(t));
    add("truthfulness.numbers", "truthfulness", invented.length === 0 ? "pass" : "fail", invented.length === 0 ? "Tous les chiffres affichés viennent de la configuration." : `Chiffre(s) absent(s) de la configuration : ${[...new Set(invented)].slice(0, 4).join(", ")}.`, P);
    const emails = (text.match(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+/gu) ?? []).filter((m) => !corpusLower.includes(m.toLowerCase()));
    add("truthfulness.emails", "truthfulness", emails.length === 0 ? "pass" : "fail", emails.length === 0 ? "Toutes les adresses électroniques viennent du dossier." : `Adresse(s) inventée(s) : ${emails.slice(0, 2).join(", ")}.`, P);
    const lower = text.toLowerCase();
    const claims = CLAIM_WORDS.filter((w) => lower.includes(w) && !corpusLower.includes(w));
    add("truthfulness.claims", "truthfulness", claims.length === 0 ? "pass" : "fail", claims.length === 0 ? "Aucune affirmation commerciale hors dossier." : `Affirmation(s) non sourcée(s) : ${claims.join(", ")}.`, P);
    if (o.mode === "share") add("truthfulness.no-placeholder", "truthfulness", /À confirmer|à fournir|à recueillir/i.test(d.source.replace(/<title>[\s\S]*?<\/title>/, "")) ? "fail" : "pass", "Aucun emplacement « À confirmer » dans la version partageable.", P);
  }

  // --- ressources partagées ---
  if (css) {
    const text = css.content.toString("utf8");
    const open = (text.match(/\{/g) ?? []).length, close = (text.match(/\}/g) ?? []).length;
    add("compilation.css", "compilation", open === close && open > 20 && !/@import|url\s*\(\s*['"]?https?:/i.test(text) ? "pass" : "fail", `Feuille de style cohérente (${open} blocs, aucune importation externe).`);
    add("performance.css-size", "performance", css.content.length <= BUDGETS.cssBytes ? "pass" : "warn", `CSS : ${css.content.length} octets (budget ${BUDGETS.cssBytes}).`);
  } else add("compilation.css", "compilation", "fail", "Feuille de style absente.");
  if (js) {
    add("performance.js-size", "performance", js.content.length <= BUDGETS.jsBytes ? "pass" : "warn", `JavaScript : ${js.content.length} octets (budget ${BUDGETS.jsBytes}).`);
    add("security.js-no-network", "security", !/fetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|eval\s*\(|new Function|document\.write|import\s*\(/.test(js.content.toString("utf8")) ? "pass" : "fail", "Le script n'émet aucune requête et n'exécute aucun code dynamique.");
    // la syntaxe du script est contrôlée par le navigateur (erreurs de page) : aucune évaluation de code ici
  } else add("compilation.js", "compilation", "fail", "Script absent.");
  add("seo.robots-txt", "seo", /Disallow:\s*\/\s*$/m.test(byPath.get("robots.txt")?.content.toString("utf8") ?? "") ? "pass" : "fail", "robots.txt interdit toute exploration.");
  for (const r of themeContrastReport(o.config.theme)) add(`accessibility.contrast`, "accessibility", r.ok ? "pass" : "fail", `Contraste ${r.pair} : ${r.ratio}:1 (minimum ${r.min}:1).`);
  const external = files.filter((f) => !/^(index\.html|[a-z0-9-]+\/index\.html|assets\/[a-z0-9-]+\.(css|js|svg|png|jpg|webp)|robots\.txt)$/.test(f.path));
  add("security.file-paths", "security", external.length === 0 ? "pass" : "fail", external.length === 0 ? "Chemins de fichiers sûrs." : `Fichier(s) hors gabarit : ${external.slice(0, 2).map((f) => f.path).join(", ")}.`);
  return checks;
}

/** Résolution d'un lien relatif à une page du site (sans sortir de la racine). */
function resolve(from: string, href: string): string {
  const base = from.split("/").slice(0, -1);
  for (const seg of href.split("?")[0]!.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") { base.pop(); continue; }
    base.push(seg);
  }
  const p = base.join("/");
  return href.endsWith("/") ? `${p}/index.html` : p;
}

export type Verdict = "passed" | "passed_with_warnings" | "failed" | "partial";

export function verdictOf(checks: Check[]): Verdict {
  if (checks.some((c) => c.status === "fail")) return "failed";
  if (checks.some((c) => c.category === "responsive" && c.status === "skipped")) return "partial";
  return checks.some((c) => c.status === "warn") ? "passed_with_warnings" : "passed";
}
