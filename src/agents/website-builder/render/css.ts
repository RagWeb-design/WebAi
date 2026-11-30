import type { Theme } from "../config";
import { isHex } from "../color";

/**
 * Feuille de style d'un site. Les couleurs viennent du thème VALIDÉ (hexadécimal strict) : aucune valeur libre n'est concaténée.
 * Mobile d'abord ; un seul fichier (pas de police ni de ressource externe) ; animations légères désactivées si l'utilisateur le demande.
 */
const SANS = `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;
const SERIF = `"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif`;

export function buildCss(t: Theme): string {
  for (const v of [t.primary, t.primaryInk, t.primaryDark, t.accent, t.accentInk, t.soft, t.surface, t.ink, t.muted, t.line]) if (!isHex(v)) throw new Error("Couleur de thème invalide.");
  const pad = t.density === "compact" ? 2.75 : t.density === "airy" ? 5 : 3.75;
  const r = `${t.radius}px`;
  const head = t.fontHeading === "serif" ? SERIF : SANS;
  return `:root{--primary:${t.primary};--primary-ink:${t.primaryInk};--primary-dark:${t.primaryDark};--accent:${t.accent};--accent-ink:${t.accentInk};--soft:${t.soft};--surface:${t.surface};--ink:${t.ink};--muted:${t.muted};--line:${t.line};--radius:${r};--pad:${pad}rem;--font:${SANS};--font-head:${head}}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;font-family:var(--font);font-size:1.0625rem;line-height:1.65;color:var(--ink);background:var(--surface);overflow-wrap:anywhere}
img,svg{max-width:100%;height:auto;display:block}
a{color:var(--primary);text-underline-offset:.2em}
a:hover{color:var(--primary-dark)}
:focus-visible{outline:3px solid var(--accent);outline-offset:3px;border-radius:3px}
h1,h2,h3{font-family:var(--font-head);line-height:1.15;margin:0 0 .6em;letter-spacing:-.01em;color:var(--ink)}
h1{font-size:clamp(2.1rem,6.5vw,3.6rem)}
h2{font-size:clamp(1.6rem,4.2vw,2.4rem)}
h3{font-size:1.2rem}
p{margin:0 0 1em}
ul{margin:0;padding:0;list-style:none}
.wrap{width:min(100% - 2rem,1120px);margin-inline:auto}
.skip{position:absolute;left:-999px;top:0;background:var(--ink);color:#fff;padding:.75rem 1rem;z-index:100}
.skip:focus{left:.5rem;top:.5rem}
.demo-bar{background:var(--ink);color:#fff;font-size:.875rem;text-align:center;padding:.5rem 1rem}
.review-bar{background:#fef3c7;color:#1c1917;font-size:.875rem;text-align:center;padding:.5rem 1rem;border-bottom:1px solid #f59e0b}
.site-header{position:sticky;top:0;z-index:50;background:color-mix(in srgb,var(--surface) 94%,transparent);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
.bar{display:flex;align-items:center;justify-content:space-between;gap:1rem;min-height:4rem;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:.65rem;min-height:44px;text-decoration:none;color:var(--ink);font-family:var(--font-head);font-weight:700;font-size:1.15rem;min-width:0}
.brand-name{overflow-wrap:anywhere}
.mark{flex:none;display:grid;place-items:center;width:2.4rem;height:2.4rem;border-radius:var(--radius);background:var(--primary);color:var(--primary-ink);font-family:var(--font-head);font-weight:700}
.nav ul{display:flex;flex-wrap:wrap;gap:.25rem}
.nav a{display:inline-block;padding:.65rem .8rem;min-height:44px;text-decoration:none;color:var(--ink);border-radius:var(--radius);font-weight:500}
.nav a:hover,.nav a[aria-current=page]{background:var(--soft);color:var(--primary-dark)}
.nav a[aria-current=page]{font-weight:700}
.nav-toggle{display:none;min-height:44px;padding:.5rem 1rem;border:1px solid var(--line);border-radius:var(--radius);background:var(--surface);color:var(--ink);font:inherit;font-weight:600;cursor:pointer}
.js .nav-toggle{display:inline-block}
.js .nav{display:none;width:100%}
.js .nav.open{display:block}
.js .nav ul{flex-direction:column;padding:.25rem 0 .75rem}
@media(min-width:820px){.js .nav-toggle{display:none}.js .nav,.js .nav.open{display:block;width:auto}.js .nav ul{flex-direction:row;padding:0}}
section{padding-block:var(--pad)}
.alt{background:var(--soft)}
.page-head{padding-block:calc(var(--pad)*.7) calc(var(--pad)*.25);background:linear-gradient(180deg,var(--soft),transparent)}
.page-head h1{margin:0;font-size:clamp(1.9rem,5vw,3rem)}
.page-head+section{padding-top:calc(var(--pad)*.5)}
.eyebrow{display:inline-block;text-transform:uppercase;letter-spacing:.12em;font-size:.875rem;font-weight:700;color:var(--primary-dark);margin-bottom:.9rem}
.lead{font-size:1.2rem;color:var(--muted);max-width:60ch}
.btns{display:flex;flex-wrap:wrap;gap:.75rem;margin-top:1.5rem}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:.75rem 1.4rem;border-radius:var(--radius);border:2px solid transparent;font:inherit;font-weight:700;text-decoration:none;cursor:pointer;text-align:center;transition:transform .15s ease,background-color .15s ease}
.btn-primary{background:var(--primary);color:var(--primary-ink)}
.btn-primary:hover{background:var(--primary-dark);color:var(--primary-ink)}
.btn-accent{background:var(--accent);color:var(--accent-ink)}
.btn-accent:hover{color:var(--accent-ink);filter:brightness(.95)}
.btn-ghost{background:transparent;border-color:var(--primary);color:var(--primary)}
.btn-ghost:hover{background:var(--soft)}
.btn:active{transform:translateY(1px)}
.hero{position:relative;overflow:hidden;padding-block:calc(var(--pad)*1.1)}
.hero .art{position:absolute;inset:0;z-index:0;pointer-events:none;background:radial-gradient(60rem 30rem at 85% -10%,color-mix(in srgb,var(--accent) 26%,transparent),transparent 60%),radial-gradient(40rem 26rem at -10% 110%,color-mix(in srgb,var(--primary) 18%,transparent),transparent 60%)}
.hero .wrap{position:relative;z-index:1}
.hero-split .wrap{display:grid;gap:2rem;align-items:center}
@media(min-width:900px){.hero-split .wrap{grid-template-columns:1.2fr .8fr}}
.hero-panel{display:none;aspect-ratio:4/3;border-radius:var(--radius);background:linear-gradient(135deg,var(--primary),var(--primary-dark));position:relative;overflow:hidden}
.hero-panel::before{content:"";position:absolute;inset:0;background:radial-gradient(circle at 70% 30%,color-mix(in srgb,var(--accent) 70%,transparent) 0 18%,transparent 19%),repeating-linear-gradient(135deg,transparent 0 22px,rgba(255,255,255,.08) 22px 24px)}
.hero-panel span{position:absolute;left:1.25rem;bottom:1rem;font-family:var(--font-head);font-size:clamp(3rem,9vw,5.5rem);font-weight:700;color:rgba(255,255,255,.85);line-height:1}
@media(min-width:900px){.hero-panel{display:block}}
.hero-centered{text-align:center}
.hero-centered .lead{margin-inline:auto}
.hero-centered .btns{justify-content:center}
.hero-banner{background:linear-gradient(120deg,var(--primary-dark),var(--primary));color:var(--primary-ink)}
.hero-banner h1,.hero-banner .eyebrow{color:var(--primary-ink)}
.hero-banner .lead{color:color-mix(in srgb,var(--primary-ink) 88%,transparent)}
.hero-banner .btn-ghost{border-color:var(--primary-ink);color:var(--primary-ink)}
.hero-banner .btn-ghost:hover{background:rgba(255,255,255,.14)}
.hero-banner .btn-primary{background:var(--primary-ink);color:var(--primary-dark)}
.grid{display:grid;gap:1.25rem;grid-template-columns:repeat(auto-fill,minmax(min(100%,15.5rem),1fr))}
.card{background:var(--surface);padding:1.4rem;border-radius:var(--radius);min-width:0}
.card-soft .card{box-shadow:0 1px 2px rgba(0,0,0,.06),0 10px 24px -14px rgba(0,0,0,.25)}
.card-sharp .card{border-top:4px solid var(--accent);box-shadow:0 1px 0 var(--line)}
.card-outline .card{border:1px solid var(--line)}
.alt .card{background:var(--surface)}
.price{display:inline-block;margin-top:.5rem;font-weight:700;color:var(--primary-dark);font-variant-numeric:tabular-nums}
.menu li{display:flex;flex-wrap:wrap;align-items:baseline;gap:.25rem .75rem;padding:.85rem 0;border-bottom:1px dotted var(--line)}
.menu .name{font-weight:600}
.menu .dots{flex:1;min-width:1rem}
.menu .desc{flex-basis:100%;color:var(--muted);font-size:.95rem}
.split{display:grid;gap:2rem}
@media(min-width:860px){.split{grid-template-columns:1fr 1fr}}
.facts{display:flex;flex-wrap:wrap;gap:1.5rem;margin-top:1rem}
.facts dt{font-size:.875rem;color:var(--muted)}
.facts dd{margin:0;font-weight:700;font-size:1.25rem}
.hl li{position:relative;padding:.9rem 1rem .9rem 2.6rem;background:var(--surface);border-radius:var(--radius);margin-bottom:.75rem;min-width:0}
.hl li::before{content:"";position:absolute;left:1rem;top:1.2rem;width:.9rem;height:.9rem;border-radius:50%;background:var(--accent)}
details{border:1px solid var(--line);border-radius:var(--radius);background:var(--surface);margin-bottom:.75rem}
summary{cursor:pointer;padding:1rem 1.25rem;font-weight:600;min-height:44px}
details>div{padding:0 1.25rem 1rem;color:var(--muted)}
.contact-grid{display:grid;gap:2rem}
@media(min-width:860px){.contact-grid{grid-template-columns:1fr 1fr}}
.info dt{font-size:.875rem;color:var(--muted);margin-top:1rem}
.info dd{margin:0;font-weight:600}
.info a{font-weight:600}
form{display:grid;gap:1rem}
label{display:grid;gap:.35rem;font-weight:600}
input,textarea{font:inherit;padding:.75rem .9rem;border:1px solid #6b7280;border-radius:var(--radius);background:#fff;color:var(--ink);min-height:48px;width:100%}
textarea{min-height:8rem;resize:vertical}
.note{font-size:.9rem;color:var(--muted)}
.form-status{padding:.75rem 1rem;border-radius:var(--radius);background:var(--soft);font-weight:600}
.form-status[hidden]{display:none}
.band{background:var(--primary);color:var(--primary-ink);text-align:center}
.band h2{color:var(--primary-ink)}
.band .btns{justify-content:center}
.band .btn-primary{background:var(--primary-ink);color:var(--primary-dark)}
.gallery{display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(min(100%,14rem),1fr))}
.gallery img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:var(--radius)}
.fig{margin:0}
.gallery figcaption{font-size:.9rem;color:var(--muted);margin-top:.35rem}
.site-footer{background:var(--ink);color:#e5e7eb;padding-block:2.5rem;font-size:.95rem}
.site-footer a{color:#fff}
.site-footer .wrap{display:grid;gap:1.5rem}
@media(min-width:760px){.site-footer .wrap{grid-template-columns:1.3fr 1fr}}
.site-footer ul{display:flex;flex-wrap:wrap;gap:.25rem 1rem}
.site-footer .legal{color:#cbd5e1;font-size:.875rem}
.todo{border:2px dashed #b45309;background:#fffbeb;color:#451a03;border-radius:var(--radius);padding:1rem 1.25rem}
.todo strong{display:block}
.todo-sec{padding-block:1.25rem}
.prov{display:inline-block;margin-left:.4rem;padding:.05rem .5rem;border-radius:999px;font-size:.75rem;font-weight:700;vertical-align:middle;white-space:nowrap}
.prov-declared{background:#ede9fe;color:#4c1d95}
.prov-record{background:#fee2e2;color:#7f1d1d}
@media(prefers-reduced-motion:no-preference){
.js .reveal{opacity:0;transform:translateY(14px);transition:opacity .5s ease,transform .5s ease}
.js .reveal.in{opacity:1;transform:none}
.btn:hover{transform:translateY(-1px)}
.js .reveal.d1{transition-delay:.06s}.js .reveal.d2{transition-delay:.12s}.js .reveal.d3{transition-delay:.18s}
}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}*{animation:none!important;transition:none!important}}
@media print{.demo-bar,.review-bar,.site-header,.nav-toggle,form{display:none}}
`;
}

export function faviconSvg(letter: string, t: Theme): string {
  const l = /^[\p{L}\p{N}]$/u.test(letter) ? letter.toUpperCase() : "·";
  const safe = l.replace(/[&<>"']/g, "");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${t.primary}"/><text x="32" y="43" text-anchor="middle" font-family="Georgia,serif" font-size="34" font-weight="700" fill="${t.primaryInk}">${safe}</text></svg>`;
}
