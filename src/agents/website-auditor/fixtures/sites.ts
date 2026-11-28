import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { crc32, deflateSync, gzipSync } from "node:zlib";
import { RESEARCH_SITES } from "../../business-research/fixtures";

/**
 * Sites FICTIFS servis en local, pour les tests et la démonstration hors ligne. Aucune entreprise réelle : les noms
 * d'hôte sont en `.fixture.test` (jamais résolus par un vrai DNS) et sont joints par le transport de test
 * (NetworkPolicy.fixture), jamais par le réseau.
 */

export const FIXTURE_SUFFIX = ".fixture.test";

export interface FixtureResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
  delayMs?: number;
  /** Servi en gzip si le client l'accepte. */
  compress?: boolean;
}

type SiteHandler = (path: string, req: IncomingMessage) => FixtureResponse;

// ---------- images valides ----------

/** PNG valide de `w × h` pixels. `noise` : pixels pseudo-aléatoires (incompressibles) pour simuler une photo lourde. */
export function makePng(w: number, h: number, noise = false): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let seed = 12345;
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w * 3; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      raw[y * (w * 3 + 1) + 1 + x] = noise ? (seed >> 16) & 255 : 200;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: noise ? 0 : 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const svg = (label: string, color: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400"><rect width="600" height="400" fill="${color}"/><text x="300" y="210" font-size="32" text-anchor="middle" fill="#fff">${label}</text></svg>`;

// ---------- site moderne et complet ----------

const CSS_MODERN = `*{box-sizing:border-box}body{margin:0;font:16px/1.6 system-ui,sans-serif;color:#1d2a24;background:#fff}
header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;padding:12px 20px;background:#0b5d46;color:#fff}
header a{color:#fff;text-decoration:none;padding:12px 14px;display:inline-block;min-height:44px}
nav{display:flex;flex-wrap:wrap}main{max-width:960px;margin:0 auto;padding:20px}
img{max-width:100%;height:auto;display:block}.btn{display:inline-block;background:#f2a900;color:#1d2a24;padding:14px 22px;border-radius:8px;text-decoration:none;min-height:44px}
footer{padding:20px;background:#eef4ee}footer a{padding:12px 10px;display:inline-block}
@media (max-width:600px){header{flex-direction:column}.grid{display:block}h1{font-size:28px}}`;

function modernPage(path: string, name = "Restaurant Exemple Conakry"): FixtureResponse {
  const nav = `<nav><a href="/">Accueil</a><a href="/carte">Notre carte</a><a href="/a-propos">À propos</a><a href="/contact">Contact</a></nav>`;
  const footer = `<footer><a href="/mentions-legales">Mentions légales</a><a href="/confidentialite">Politique de confidentialité</a></footer>`;
  const wrap = (title: string, desc: string, main: string) =>
    `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${title}</title><meta name="description" content="${desc}"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="canonical" href="https://moderne${FIXTURE_SUFFIX}${path}"><link rel="stylesheet" href="/a.css"><script src="/a.js" defer></script></head>
<body><header><strong>${name}</strong>${nav}</header><main>${main}</main>${footer}</body></html>`;
  const para = "Cuisine guinéenne préparée chaque jour avec des produits frais du marché, servie sur place ou à emporter dans une ambiance conviviale. ".repeat(8);
  switch (path) {
    case "/":
      return { compress: true, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "max-age=600" }, body: wrap(`${name} : cuisine guinéenne et grillades`,
        "Restaurant Exemple à Conakry : cuisine guinéenne, grillades et jus maison. Réservez par WhatsApp ou par téléphone.", `<h1>${name}</h1><p>${para}</p>
<a class="btn" href="https://wa.me/224600000101">Réserver sur WhatsApp</a>
<h2>Notre carte</h2><img src="/photo1.svg" alt="Plat de poulet yassa" width="600" height="400"><img src="/photo2.svg" alt="Salle du restaurant" width="600" height="400"><img src="/photo3.svg" alt="Jus de bissap" width="600" height="400">
<h2>Témoignages</h2><p>Avis de nos clients : accueil chaleureux, plats généreux.</p>
<address>Rue Exemple 12, Quartier Exemple, Conakry</address><p>Téléphone : +224 600 00 01 01 · contact@exemple.test</p>
<form action="/contact"><input type="email" name="e" aria-label="Votre e-mail"><textarea name="m" aria-label="Message"></textarea><button type="submit">Envoyer</button></form>`) };
    case "/carte":
      return { compress: true, headers: { "content-type": "text/html; charset=utf-8" }, body: wrap("Notre carte : plats et boissons", "Poulet yassa, riz sauce feuilles, poisson braisé, brochettes et jus maison : découvrez notre carte complète.", `<h1>Notre carte</h1><h2>Plats</h2><p>${para}</p>`) };
    case "/a-propos":
      return { compress: true, headers: { "content-type": "text/html; charset=utf-8" }, body: wrap("À propos du restaurant", "Notre histoire, notre équipe et notre cuisine à Conakry depuis dix ans.", `<h1>À propos</h1><p>${para}</p>`) };
    case "/contact":
      return { compress: true, headers: { "content-type": "text/html; charset=utf-8" }, body: wrap("Contact et accès", "Adresse, téléphone et formulaire de contact du restaurant à Conakry.", `<h1>Contact</h1><address>Rue Exemple 12, Quartier Exemple, Conakry</address><p>+224 600 00 01 01</p>`) };
    case "/mentions-legales":
    case "/confidentialite":
      return { compress: true, headers: { "content-type": "text/html; charset=utf-8" }, body: wrap("Informations légales", "Mentions légales et politique de confidentialité du site.", `<h1>Informations légales</h1><p>${para}</p>`) };
    default:
      return { status: 404, body: "introuvable" };
  }
}

function modernAssets(path: string): FixtureResponse | null {
  const cache = { "cache-control": "max-age=86400" };
  if (path === "/a.css") return { compress: true, headers: { "content-type": "text/css", ...cache }, body: CSS_MODERN };
  if (path === "/a.js") return { compress: true, headers: { "content-type": "text/javascript", ...cache }, body: "document.documentElement.className='js';" };
  const m = path.match(/^\/photo(\d)\.svg$/);
  if (m) return { compress: true, headers: { "content-type": "image/svg+xml", ...cache }, body: svg(`Photo ${m[1]}`, ["#0b5d46", "#8a4b00", "#1c2541"][Number(m[1]) - 1] ?? "#333") };
  if (path === "/robots.txt") return { headers: { "content-type": "text/plain" }, body: `User-agent: *\nAllow: /\nSitemap: https://moderne${FIXTURE_SUFFIX}/sitemap.xml\n` };
  if (path === "/sitemap.xml") return { headers: { "content-type": "application/xml" }, body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://moderne${FIXTURE_SUFFIX}/</loc></url></urlset>` };
  return null;
}

const moderne: SiteHandler = (path) => modernAssets(path) ?? modernPage(path);

// ---------- site ancien, non responsive ----------

const ancien: SiteHandler = (path) => {
  if (path === "/") {
    const links = `<a href="produits.html">Produits</a> | <a href="contact.html">Contact</a> | <a href="galerie.html">Galerie</a> | <a href="index.html">Accueil</a>`;
    return { headers: { "content-type": "text/html" }, body: `<html><head><meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">
<script src="/js/a.js"></script><script src="/js/b.js"></script><script src="/js/c.js"></script><script src="/js/d.js"></script></head>
<body bgcolor="#cccccc" text="#000000"><center><table width="1100" border="1" cellpadding="4" bgcolor="#ffffff"><tr><td><table width="1060"><tr><td align="center">
<font size="6" color="red"><b>BIENVENUE SUR NOTRE SITE !!!</b></font><br><marquee>Atelier Exemple — qualité et service</marquee></td></tr><tr><td>
${links}<br><img src="/hero.png" width="1000" height="600"><br><font size="1">Nous sommes une entreprise sérieuse depuis longtemps.</font>
<img src="/g1.png" width="200"><img src="/g2.png" width="200"><img src="/g3.png" width="200"></td></tr></table></td></tr></table></center></body></html>` };
  }
  if (path === "/produits.html") return { headers: { "content-type": "text/html" }, body: `<html><body><font size="2">Nos produits : voir la liste.</font><a href="index.html">retour</a></body></html>` };
  if (path === "/hero.png") return { headers: { "content-type": "image/png" }, body: makePng(900, 600, true) };
  if (/^\/g\d\.png$/.test(path)) return { headers: { "content-type": "image/png" }, body: makePng(300, 200, true) };
  if (/^\/js\/[a-d]\.js$/.test(path)) return { headers: { "content-type": "text/javascript" }, body: "/* ancien */".repeat(2000) };
  if (path === "/index.html") return ancien("/", undefined as unknown as IncomingMessage);
  return { status: 404, body: "introuvable" };
};

// ---------- autres cas ----------

const SPA_HTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Boutique Exemple</title><meta name="viewport" content="width=device-width, initial-scale=1"><script type="module" src="/bundle.js"></script></head><body><div id="root"></div></body></html>`;

export const FIXTURE_SITES: Record<string, SiteHandler> = {
  // sites de la recherche commerciale (agent 3), définis dans leur propre module
  ...RESEARCH_SITES,
  "moderne": moderne,
  "ancien": ancien,
  "lent": (path) => ({ ...moderne(path, undefined as unknown as IncomingMessage), delayMs: 2200 }),
  "redirection": (path) =>
    path === "/" ? { status: 301, headers: { location: "/accueil" } }
    : path === "/accueil" ? { status: 302, headers: { location: `https://moderne${FIXTURE_SUFFIX}/` } }
    : { status: 404, body: "introuvable" },
  "robots": (path) => (path === "/robots.txt" ? { headers: { "content-type": "text/plain" }, body: "User-agent: *\nDisallow: /\n" } : modernPage(path)),
  "noindex": (path) => {
    const r = modernPage(path);
    return typeof r.body === "string" ? { ...r, body: r.body.replace("<head>", '<head><meta name="robots" content="noindex, nofollow">') } : r;
  },
  "erreur404": () => ({ status: 404, headers: { "content-type": "text/html" }, body: "<h1>Introuvable</h1>" }),
  "erreur500": () => ({ status: 500, headers: { "content-type": "text/html" }, body: "<h1>Erreur serveur</h1>" }),
  "spa": (path) => (path === "/" ? { headers: { "content-type": "text/html" }, body: SPA_HTML } : path === "/bundle.js" ? { headers: { "content-type": "text/javascript" }, body: "document.getElementById('root').textContent='Boutique'" } : { status: 404 }),
  "pdf": () => ({ headers: { "content-type": "application/pdf" }, body: "%PDF-1.4 fixture" }),
  "evil": (path) => ({ status: 302, headers: { location: path === "/localhost" ? "http://localhost/admin" : path === "/loopback" ? "http://127.0.0.1/admin" : "http://169.254.169.254/latest/meta-data/" } }),
  "gros": () => ({ headers: { "content-type": "text/html" }, body: `<html><head><title>${"x".repeat(100)}</title></head><body>${"<p>texte volumineux</p>".repeat(300_000)}</body></html>` }),
  "facebook-seulement": () => ({ status: 404 }),
  // Site piégé : ressources vers des adresses internes, iframe interne, script qui, S'IL était exécuté, appellerait le serveur.
  "pirate": (path) => {
    const canary = process.env.FIXTURE_CANARY_PORT ?? "9";
    if (path === "/js-ran") return { status: 200, body: "le script a été exécuté" };
    return {
      headers: { "content-type": "text/html" },
      body: `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Site piégé pour les tests de sécurité</title><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="http://127.0.0.1:${canary}/a.css"><script>new Image().src='/js-ran';fetch('http://127.0.0.1:${canary}/fetch')</script></head>
<body onload="new Image().src='/js-ran'"><h1>Site piégé</h1><img src="http://169.254.169.254/latest/meta-data/x.png" alt="a"><img src="http://localhost:${canary}/c.png" alt="b">
<img src="http://127.0.0.1:${canary}/d.png" alt="c"><iframe src="http://10.0.0.1/"></iframe><a href="javascript:new Image().src='/js-ran'">clic</a><a href="file:///etc/passwd">f</a></body></html>`,
    };
  },
};

export const FIXTURE_HOSTS = Object.keys(FIXTURE_SITES).map((n) => `${n}${FIXTURE_SUFFIX}`);

export interface FixtureServer {
  port: number;
  /** Politique réseau de test à donner au SafeFetcher. */
  policy: { allowPrivateHosts: string[]; fixture: { port: number } };
  resolver: (host: string) => Promise<string[]>;
  requests: { host: string; path: string }[];
  close(): Promise<void>;
  server: Server;
}

export async function startFixtureServer(): Promise<FixtureServer> {
  const requests: FixtureServer["requests"] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const host = (req.headers.host ?? "").split(":")[0]!.toLowerCase();
    const path = (req.url ?? "/").split("?")[0]!;
    requests.push({ host, path });
    const key = host.endsWith(FIXTURE_SUFFIX) ? host.slice(0, -FIXTURE_SUFFIX.length) : "";
    const handler = FIXTURE_SITES[key];
    const r: FixtureResponse = handler ? handler(path, req) : { status: 404, body: "hôte inconnu" };
    const send = () => {
      let body = typeof r.body === "string" ? Buffer.from(r.body) : (r.body ?? Buffer.alloc(0));
      const headers: Record<string, string> = { ...(r.headers ?? {}) };
      if (r.compress && String(req.headers["accept-encoding"] ?? "").includes("gzip") && body.length > 0) {
        body = gzipSync(body);
        headers["content-encoding"] = "gzip";
      }
      res.writeHead(r.status ?? 200, headers);
      res.end(req.method === "HEAD" ? undefined : body);
    };
    if (r.delayMs) setTimeout(send, r.delayMs);
    else send();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return {
    port, server, requests,
    policy: { allowPrivateHosts: FIXTURE_HOSTS, fixture: { port } },
    resolver: async () => ["127.0.0.1"],
    close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}
