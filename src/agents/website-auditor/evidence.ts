import type { CrawledPage, SiteCapture } from "./capture";

/**
 * Preuves conservées dans le JSON de l'audit (`technical.evidence`) : ce que l'auditeur a RÉELLEMENT lu sur la page d'accueil.
 * Elles permettent de vérifier après coup une détection (H1 absent, menu absent…) sans retourner sur le site.
 * Aucune colonne ni migration : le champ `tech` est déjà du JSON. Tout est normalisé et plafonné, la taille reste bornée
 * quel que soit le site (environ 10 Ko au maximum).
 */

export const EVIDENCE_VERSION = 1;

export const EVIDENCE_LIMITS = {
  title: 200,
  headingText: 160,
  h1Max: 10,
  outlineMax: 40,
  excerpt: 300,
  url: 500,
} as const;

/** `static_html_browser_no_js` : HTML lu tel quel, rendu navigateur sans JavaScript. `static_html` : navigateur indisponible. */
export type RenderMode = "static_html_browser_no_js" | "static_html" | "local_snapshot";

export interface PageEvidence {
  version: typeof EVIDENCE_VERSION;
  url: string;
  title: string | null;
  h1: string[];
  /** Nombre réel de H1 (la liste `h1` est plafonnée). */
  h1Count: number;
  outline: { level: number; text: string }[];
  /** Nombre réel de titres (le plan est plafonné). */
  outlineTotal: number;
  textExcerpt: string;
  wordCount: number;
  /** SHA-256 du HTML reçu (après décompression), hexadécimal ; null si inconnu. */
  htmlSha256: string | null;
  htmlBytes: number;
  truncated: boolean;
  renderMode: RenderMode;
  /** Page probablement construite par JavaScript : l'absence de titres n'y est pas prouvée. */
  jsAppSuspected: boolean;
  javascriptExecuted: false;
}

// Caractères invisibles ou de contrôle (hors espaces ordinaires), y compris les marques de sens d'écriture qui permettent de truquer un affichage.
// eslint-disable-next-line no-control-regex
const INVISIBLE_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;
// Moitiés orphelines de caractères à deux unités : Postgres les refuse dans un champ jsonb.
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Texte propre et borné : sans caractères invisibles, espaces repliés, accents unifiés, coupé sur un caractère entier. */
export function normalizeEvidenceText(input: string | null | undefined, max: number): string {
  if (!input) return "";
  const cleaned = input
    .replace(LONE_SURROGATE_RE, "�")
    .replace(INVISIBLE_RE, "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(cleaned);
  return chars.length <= max ? cleaned : chars.slice(0, max).join("").trim();
}

export function buildPageEvidence(page: CrawledPage, renderMode: RenderMode): PageEvidence {
  const f = page.facts;
  const h1All = f.headings.filter((h) => h.level === 1);
  const heading = (h: { level: number; text: string }) => ({ level: h.level, text: normalizeEvidenceText(h.text, EVIDENCE_LIMITS.headingText) });
  return {
    version: EVIDENCE_VERSION,
    url: normalizeEvidenceText(page.finalUrl, EVIDENCE_LIMITS.url),
    title: f.title === null ? null : normalizeEvidenceText(f.title, EVIDENCE_LIMITS.title),
    h1: h1All.slice(0, EVIDENCE_LIMITS.h1Max).map((h) => normalizeEvidenceText(h.text, EVIDENCE_LIMITS.headingText)),
    h1Count: h1All.length,
    outline: f.headings.slice(0, EVIDENCE_LIMITS.outlineMax).map(heading),
    outlineTotal: f.headings.length,
    textExcerpt: normalizeEvidenceText(f.text.slice(0, EVIDENCE_LIMITS.excerpt * 4), EVIDENCE_LIMITS.excerpt),
    wordCount: f.wordCount,
    htmlSha256: page.htmlSha256 ?? null,
    htmlBytes: page.htmlBytes.decoded,
    truncated: page.truncated,
    renderMode,
    jsAppSuspected: f.looksLikeJsApp,
    javascriptExecuted: false,
  };
}

export function renderModeOf(c: Pick<SiteCapture, "snapshot" | "browser">): RenderMode {
  if (c.snapshot) return "local_snapshot";
  return c.browser.ok ? "static_html_browser_no_js" : "static_html";
}
