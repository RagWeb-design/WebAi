import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { BUNDLE_FORMAT } from "@/agents/website-auditor/snapshot";

/**
 * Fabrique un fichier d'import IDENTIQUE à celui du script de capture du navigateur, mais à partir d'un site FICTIF (tests et répétition).
 * Aucun contenu de l'entreprise réelle n'est jamais écrit dans les tests.
 */
export interface FakeResource {
  path: string;
  body: string | Buffer;
  status?: number;
  contentType?: string | null;
  xRobotsTag?: string | null;
  finalUrl?: string;
  redirected?: boolean;
  capturedAt?: string;
}

export const FAKE_ORIGIN = "https://www.chez-fictif.test";

export function makeBundle(resources: FakeResource[], origin: string = FAKE_ORIGIN, overrides: { tamperSha?: boolean; tamperBytes?: boolean } = {}): string {
  return JSON.stringify({
    format: BUNDLE_FORMAT,
    origin,
    items: resources.map((r) => {
      const raw = Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body, "utf8");
      const url = new URL(r.path, origin).href;
      return {
        requestedUrl: url, finalUrl: r.finalUrl ?? url, redirected: r.redirected ?? false, status: r.status ?? 200,
        contentType: r.contentType === undefined ? (r.path.endsWith(".txt") ? "text/plain; charset=utf-8" : r.path.endsWith(".xml") ? "application/xml" : "text/html; charset=utf-8") : r.contentType,
        xRobotsTag: r.xRobotsTag ?? null, bytes: overrides.tamperBytes ? raw.length + 1 : raw.length,
        sha256: overrides.tamperSha ? "0".repeat(64) : createHash("sha256").update(raw).digest("hex"),
        capturedAt: r.capturedAt ?? "2026-12-01T10:00:00.000Z", userAgent: "Mozilla/5.0 (test navigateur)", encoding: "gzip+base64", data: gzipSync(raw).toString("base64"),
      };
    }),
  });
}

export const FAKE_ROBOTS = "User-agent: *\nDisallow: /admin\nSitemap: https://www.chez-fictif.test/sitemap.xml\n";

export const FAKE_HOME = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Chez Fictif — restaurant à Conakry</title>
<meta name="description" content="Chez Fictif, restaurant de démonstration à Conakry : poulet braisé, riz sauce arachide et jus locaux.">
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css">
<style>body{font-family:Arial,sans-serif;color:#2b2b2b}.hero{background:#b3261e;color:#fff}@media (max-width: 600px){.hero{padding:8px}}</style></head>
<body><header><nav><a href="/">Accueil</a> <a href="/menu">Notre menu</a> <a href="/contact">Contact</a> <a href="/a-propos">À propos</a></nav></header>
<main><section class="hero"><h1>Chez Fictif, le goût de Conakry</h1><p>Cuisine de démonstration préparée chaque jour avec des produits frais.</p></section>
<section><h2>Nos spécialités</h2><p>Poulet braisé, riz sauce arachide, attiéké et jus de bissap.</p></section>
<footer><p>Appelez-nous : +224 600 00 00 00 · Quartier fictif, Ratoma, Conakry</p></footer></main></body></html>`;

export const FAKE_CONTACT = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Contact — Chez Fictif</title><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><main><h1>Nous contacter</h1><p>Téléphone : +224 600 00 00 00</p><p>Adresse : Quartier fictif, Ratoma, Conakry</p><p>Ouvert tous les jours de 11h à 22h.</p></main></body></html>`;

export const FAKE_MENU = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Notre menu — Chez Fictif</title><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><main><h1>Notre menu</h1><ul><li>Poulet braisé</li><li>Riz sauce arachide</li><li>Jus de bissap</li></ul></main></body></html>`;
