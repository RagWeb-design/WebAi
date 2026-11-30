import { createHash } from "node:crypto";
import type { Cta, Section, SiteConfig, SitePage, Txt } from "../config";
import { buildCss, faviconSvg } from "./css";
import { clean, esc, httpsHref, mailHref, telHref, waHref } from "./escape";
import { SITE_JS } from "./js";

/**
 * Rendu statique d'un site : configuration validée → fichiers HTML/CSS/JS. Aucune donnée d'entrée n'atteint le HTML sans `esc`, aucune
 * URL n'est reprise telle quelle, aucun code du prospect n'est jamais exécuté ni copié. Le résultat est identique pour une même
 * configuration (déterministe : mêmes octets, même empreinte).
 *
 * Deux versions du même site :
 *  review : prévisualisation INTERNE : emplacements « À confirmer », mentions « déclaré par l'entreprise » ;
 *  share  : version partageable (après validation humaine) : aucun emplacement, aucune section sans donnée.
 */

export type RenderMode = "review" | "share";

export interface SiteFile {
  path: string;
  contentType: string;
  content: Buffer;
}

const slugDir = (slug: string) => (slug === "" ? "index.html" : `${slug}/index.html`);

export function renderSite(config: SiteConfig, mode: RenderMode, assetBytes: Record<string, Buffer> = {}): SiteFile[] {
  const files: SiteFile[] = [];
  const pages = config.pages.filter((p) => p.visibility === "all" || mode === "review");
  const ctx: Ctx = { config, mode, pages };
  for (const p of pages) files.push({ path: slugDir(p.slug), contentType: "text/html; charset=utf-8", content: Buffer.from(renderPage(p, ctx), "utf8") });
  files.push({ path: "assets/site.css", contentType: "text/css; charset=utf-8", content: Buffer.from(buildCss(config.theme), "utf8") });
  files.push({ path: "assets/site.js", contentType: "text/javascript; charset=utf-8", content: Buffer.from(SITE_JS, "utf8") });
  files.push({ path: "assets/favicon.svg", contentType: "image/svg+xml", content: Buffer.from(faviconSvg(Array.from(config.identity.name.text)[0] ?? "·", config.theme), "utf8") });
  files.push({ path: "robots.txt", contentType: "text/plain; charset=utf-8", content: Buffer.from("User-agent: *\nDisallow: /\n", "utf8") });
  for (const a of config.assets) {
    const bytes = assetBytes[a.id];
    if (!bytes) throw new Error(`Octets de l'image manquants : ${a.id}`);
    if (createHash("sha256").update(bytes).digest("hex") !== a.sha256) throw new Error(`Image altérée : ${a.id}`);
    files.push({ path: `assets/${a.id}.${a.contentType === "image/png" ? "png" : a.contentType === "image/jpeg" ? "jpg" : "webp"}`, contentType: a.contentType, content: bytes });
  }
  return files;
}

interface Ctx { config: SiteConfig; mode: RenderMode; pages: SitePage[] }

/** Aucun attribut `style` : la politique CSP du site l'interdit. Les décalages d'animation sont des classes. */
const reveal = (i = 0) => ` class="reveal${i > 0 ? ` d${Math.min(i, 3)}` : ""}"`;

/** Texte affiché : échappé, avec la mention de provenance en prévisualisation interne. */
function T(t: Txt, ctx: Ctx): string {
  const body = esc(clean(t.text));
  if (ctx.mode !== "review") return body;
  if (t.prov.origin === "declared") return `${body}<span class="prov prov-declared" title="Affirmation de l'entreprise, non vérifiée">déclaré</span>`;
  if (t.prov.origin === "record") return `${body}<span class="prov prov-record" title="Non confirmé par une source du dossier">à confirmer</span>`;
  return body;
}

const ctaHref = (c: Cta, ctx: Ctx, prefix: string): string | null => {
  if (c.kind === "whatsapp") return waHref(c.target);
  if (c.kind === "phone") return telHref(c.target);
  if (c.kind === "email") return mailHref(c.target);
  const page = ctx.pages.find((p) => p.slug === c.target);
  return page ? `${prefix}${slugDir(page.slug)}` : null;
};
const external = (c: Cta) => c.kind === "whatsapp";

function buttons(cs: Cta[], ctx: Ctx, prefix: string, ghostOnBand = false): string {
  const out = cs.map((c, i) => {
    const href = ctaHref(c, ctx, prefix);
    if (!href) return "";
    const cls = c.primary && i === 0 ? "btn btn-primary" : ghostOnBand ? "btn btn-primary" : "btn btn-ghost";
    return `<a class="${cls}" href="${esc(href)}"${external(c) ? ' target="_blank" rel="noopener noreferrer"' : ""}>${esc(clean(c.label))}</a>`;
  }).join("");
  return out ? `<div class="btns">${out}</div>` : "";
}

const money = (amount: number, currency: string) => `${amount.toLocaleString("fr-FR").replace(/[  ]/g, " ")} ${currency}`;

function section(s: Section, ctx: Ctx, prefix: string, page: SitePage, idx: number): string {
  if (s.visibility === "review" && ctx.mode !== "review") return "";
  const alt = idx % 2 === 1 ? " alt" : "";
  const cardCls = `card-${ctx.config.theme.card}`;
  switch (s.type) {
    case "hero": {
      const layout = s.layout;
      const initial = esc(Array.from(ctx.config.identity.name.text)[0]?.toUpperCase() ?? "");
      const inner = `${s.eyebrow ? `<span class="eyebrow">${T(s.eyebrow, ctx)}</span>` : ""}<h1>${T(s.headline, ctx)}</h1>${s.subheadline ? `<p class="lead">${T(s.subheadline, ctx)}</p>` : ""}${buttons(s.ctas, ctx, prefix)}`;
      return `<section class="hero hero-${layout}" id="${esc(s.id)}"><div class="art" aria-hidden="true"></div><div class="wrap">${layout === "split" ? `<div>${inner}</div><div class="hero-panel" aria-hidden="true"><span>${initial}</span></div>` : inner}</div></section>`;
    }
    case "about": {
      const facts = s.facts.length ? `<dl class="facts">${s.facts.map((f) => `<div><dt>${T(f.label, ctx)}</dt><dd>${T(f.value, ctx)}</dd></div>`).join("")}</dl>` : "";
      return `<section class="${alt.trim()}" id="${esc(s.id)}"><div class="wrap"><div${reveal()}><h2>${T(s.heading, ctx)}</h2>${s.paragraphs.map((p) => `<p>${T(p, ctx)}</p>`).join("")}${facts}</div></div></section>`;
    }
    case "services": case "products": {
      const link = s.preview ? ctx.pages.find((p) => p.kind === (s.type === "services" ? "services" : "products")) : undefined;
      const items = s.items;
      const list = s.type === "products" && s.layout === "list"
        ? `<ul class="menu">${items.map((it) => `<li><span class="name">${T(it.name, ctx)}</span><span class="dots"></span>${it.price ? `<span class="price">${esc(money(it.price.amount, it.price.currency))}</span>` : ""}${it.description ? `<span class="desc">${T(it.description, ctx)}</span>` : ""}</li>`).join("")}</ul>`
        : `<ul class="grid ${cardCls}">${items.map((it, i) => `<li class="card"${i < 6 ? ` data-i="${i}"` : ""}><h3>${T(it.name, ctx)}</h3>${it.description ? `<p>${T(it.description, ctx)}</p>` : ""}${it.price ? `<span class="price">${esc(money(it.price.amount, it.price.currency))}</span>` : ""}</li>`).join("")}</ul>`;
      return `<section class="${alt.trim()}" id="${esc(s.id)}"><div class="wrap"><div${reveal()}><h2>${T(s.heading, ctx)}</h2>${s.intro ? `<p class="lead">${T(s.intro, ctx)}</p>` : ""}${list}${link ? `<div class="btns"><a class="btn btn-ghost" href="${esc(prefix + slugDir(link.slug))}">Tout voir</a></div>` : ""}</div></div></section>`;
    }
    case "highlights":
      return `<section class="${alt.trim()}" id="${esc(s.id)}"><div class="wrap"><div${reveal()}><h2>${T(s.heading, ctx)}</h2><ul class="hl">${s.items.map((t) => `<li>${T(t, ctx)}</li>`).join("")}</ul></div></div></section>`;
    case "gallery":
      if (s.images.length === 0) return ctx.mode === "review" ? `<section class="todo-sec" id="${esc(s.id)}"><div class="wrap"><div class="todo"><strong>Galerie : photos à fournir</strong>Aucune photo n'est reprise d'un site tiers (droits non acquis).</div></div></section>` : "";
      return `<section class="${alt.trim()}" id="${esc(s.id)}"><div class="wrap"><div${reveal()}><h2>${T(s.heading, ctx)}</h2><div class="gallery">${s.images.map((im) => {
        const a = ctx.config.assets.find((x) => x.id === im.asset)!;
        const ext = a.contentType === "image/png" ? "png" : a.contentType === "image/jpeg" ? "jpg" : "webp";
        return `<figure class="fig"><img src="${esc(prefix)}assets/${esc(a.id)}.${ext}" alt="${esc(clean(im.alt))}" width="800" height="600" loading="lazy" decoding="async">${im.caption ? `<figcaption>${esc(clean(im.caption))}</figcaption>` : ""}</figure>`;
      }).join("")}</div></div></div></section>`;
    case "faq":
      return `<section class="${alt.trim()}" id="${esc(s.id)}"><div class="wrap"><div${reveal()}><h2>${T(s.heading, ctx)}</h2>${s.items.map((i) => `<details><summary>${T(i.question, ctx)}</summary><div><p>${T(i.answer, ctx)}</p></div></details>`).join("")}${s.preview ? `<div class="btns"><a class="btn btn-ghost" href="${esc(prefix + slugDir(ctx.pages.find((p) => p.kind === "faq")?.slug ?? ""))}">Toutes les questions</a></div>` : ""}</div></div></section>`;
    case "hours":
      return `<section class="${alt.trim()}" id="${esc(s.id)}"><div class="wrap"><div${reveal()}><h2>${T(s.heading, ctx)}</h2>${s.lines.map((l) => `<p class="lead">${T(l, ctx)}</p>`).join("")}</div></div></section>`;
    case "cta_band":
      return `<section class="band" id="${esc(s.id)}"><div class="wrap"><div${reveal()}><h2>${T(s.headline, ctx)}</h2>${buttons(s.ctas, ctx, prefix, true)}</div></div></section>`;
    case "contact": {
      const rows: string[] = [];
      for (const p of s.phones) { const h = telHref(phoneTarget(p.text)); rows.push(`<dt>Téléphone</dt><dd>${h ? `<a href="${esc(h)}">${T(p, ctx)}</a>` : T(p, ctx)}</dd>`); }
      for (const w of s.whatsapp) { const h = waHref(phoneTarget(w.text)); rows.push(`<dt>WhatsApp</dt><dd>${h ? `<a href="${esc(h)}" target="_blank" rel="noopener noreferrer">${T(w, ctx)}</a>` : T(w, ctx)}</dd>`); }
      for (const e of s.emails) { const h = mailHref(e.text); rows.push(`<dt>E-mail</dt><dd>${h ? `<a href="${esc(h)}">${T(e, ctx)}</a>` : T(e, ctx)}</dd>`); }
      if (s.address) rows.push(`<dt>Adresse</dt><dd>${T(s.address, ctx)}</dd>`);
      for (const h of s.hours) rows.push(`<dt>Horaires</dt><dd>${T(h, ctx)}</dd>`);
      for (const so of s.social) { const h = httpsHref(so.url); if (h) rows.push(`<dt>${esc(so.label)}</dt><dd><a href="${esc(h)}" target="_blank" rel="noopener noreferrer nofollow">${esc(so.label)}</a></dd>`); }
      const form = s.form ? `<form data-demo novalidate aria-label="Formulaire de contact de démonstration"><p class="note"><strong>Formulaire de démonstration :</strong> aucun message n'est envoyé.</p>
<label for="f-name">Votre nom<input id="f-name" name="name" type="text" autocomplete="name" required></label>
<label for="f-contact">Téléphone ou e-mail<input id="f-contact" name="contact" type="text" autocomplete="off" required></label>
<label for="f-msg">Votre message<textarea id="f-msg" name="message" required></textarea></label>
<button class="btn btn-primary" type="submit">Envoyer (démonstration)</button><p id="form-status" class="form-status" role="status" hidden></p><noscript><p class="note">JavaScript est désactivé : utilisez les coordonnées ci-contre.</p></noscript></form>` : "";
      return `<section id="${esc(s.id)}"><div class="wrap"><div class="contact-grid"><div${reveal()}><h2>${T(s.heading, ctx)}</h2>${s.intro ? `<p class="lead">${T(s.intro, ctx)}</p>` : ""}${rows.length ? `<dl class="info">${rows.join("")}</dl>` : ""}</div>${form ? `<div${reveal(1)}>${form}</div>` : ""}</div></div></section>`;
    }
    case "legal":
      return `<section id="${esc(s.id)}"><div class="wrap"><div${reveal()}><h2>${T(s.heading, ctx)}</h2>${s.items.length ? `<dl class="info">${s.items.map((i) => `<dt>${T(i.label, ctx)}</dt><dd>${T(i.value, ctx)}</dd>`).join("")}</dl>` : ""}${s.notes.map((n) => `<p class="note">${T(n, ctx)}</p>`).join("")}</div></div></section>`;
    case "placeholder":
      return ctx.mode === "review" ? `<section class="todo-sec" id="${esc(s.id)}"><div class="wrap"><div class="todo"><strong>À confirmer : ${esc(clean(s.heading.text))}</strong>${esc(clean(s.message.text))}</div></div></section>` : "";
  }
  void page;
}

/** Cible téléphonique : le texte affiché est un numéro de la configuration ; on n'en tire qu'un format international. */
function phoneTarget(display: string): string {
  const raw = display.replace(/[^\d+]/g, "");
  return raw.startsWith("+") ? raw : /^224\d{8,9}$/.test(raw) ? `+${raw}` : `+224${raw}`;
}

function renderPage(p: SitePage, ctx: Ctx): string {
  const { config, mode } = ctx;
  const prefix = p.slug === "" ? "" : "../";
  const name = clean(config.identity.name.text);
  const title = p.kind === "home" ? `${name}${config.identity.sectorLabel ? ` · ${config.identity.sectorLabel}` : ""}` : `${p.title} · ${name}`;
  const nav = ctx.pages.filter((x) => x.visibility === "all" || mode === "review").map((x) => `<li><a href="${esc(prefix + slugDir(x.slug))}"${x.slug === p.slug ? ' aria-current="page"' : ""}>${esc(x.navLabel)}</a></li>`).join("");
  const sections = p.sections.map((s, i) => section(s, ctx, prefix, p, i)).filter((s) => s !== "").join("\n");
  const contactBits = config.pages.flatMap((x) => x.sections).find((s) => s.type === "contact");
  const footContact = contactBits && contactBits.type === "contact"
    ? [...contactBits.phones.slice(0, 1).map((t) => esc(clean(t.text))), ...contactBits.emails.slice(0, 1).map((t) => esc(clean(t.text)))].join(" · ") : "";
  return `<!doctype html>
<html lang="fr" data-template="${esc(config.meta.template.slug)}" data-mode="${mode}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title.slice(0, 120))}</title>
<meta name="description" content="${esc(clean(p.description).slice(0, 200))}">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="theme-color" content="${config.theme.primary}">
<meta property="og:title" content="${esc(title.slice(0, 120))}">
<meta property="og:type" content="website">
<link rel="icon" href="${prefix}assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${prefix}assets/site.css">
</head>
<body>
<a class="skip" href="#contenu">Aller au contenu</a>
<div class="demo-bar" role="note">${esc(config.demo.banner)}</div>
${mode === "review" ? `<div class="review-bar" role="note">Prévisualisation INTERNE : les emplacements « À confirmer » ne figurent pas dans la version partageable. Ne pas diffuser.</div>` : ""}
<header class="site-header"><div class="wrap bar">
<a class="brand" href="${prefix}index.html"><span class="mark" aria-hidden="true">${esc(Array.from(name)[0]?.toUpperCase() ?? "")}</span><span class="brand-name">${esc(name)}</span></a>
<button class="nav-toggle" type="button" aria-expanded="false" aria-controls="menu">Menu</button>
<nav id="menu" class="nav" aria-label="Navigation principale"><ul>${nav}</ul></nav>
</div></header>
<main id="contenu">
${p.kind === "home" ? "" : `<section class="page-head"><div class="wrap"><h1>${esc(clean(p.title))}</h1></div></section>\n`}${sections}
</main>
<footer class="site-footer"><div class="wrap">
<div><strong>${esc(name)}</strong>${footContact ? `<p>${footContact}</p>` : ""}<p class="legal">${esc(config.demo.disclaimer)}</p></div>
<nav aria-label="Pied de page"><ul>${ctx.pages.map((x) => `<li><a href="${esc(prefix + slugDir(x.slug))}">${esc(x.navLabel)}</a></li>`).join("")}</ul></nav>
</div></footer>
<script src="${prefix}assets/site.js" defer></script>
</body>
</html>
`;
}
