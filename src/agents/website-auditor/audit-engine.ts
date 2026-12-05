import { createHash } from "node:crypto";
import { classifyWebPresence } from "../prospector/normalize";
import type { BrowserAnalyzer } from "./browser";
import type {
  BrowserOutcome, CrawledPage, DetectionErrorKind, DetectionResult, LinkCheckResult, PsiResult, SiteCapture,
} from "./capture";
import { buildPageEvidence, renderModeOf } from "./evidence";
import { linkRootFindings, positiveVerdictBlock } from "./finding-roots";
import { parseHtml, resolveWebUrl } from "./html";
import { keyPageKind } from "./keypages";
import type { PsiProvider } from "./psi";
import { EMPTY_ROBOTS, blocksEntireSite, isAllowed, parseRobots, type RobotsPolicy } from "./robots";
import type { FetchFailure, FetchResult, SafeFetcher, SnapshotProvenance } from "./safe-fetch";
import {
  PRIORITY_FORMULA_VERSION, RUBRIC_VERSION, classify, commercialPriority, overallScore, scoreCategories, sortFindings,
  type OverallScore,
} from "./scoring";
import type { AuditSubject, CategoryId, CategoryResult, Classification, Confidence, Finding, PriorityResult, ScreenshotRef } from "./types";

/**
 * Moteur d'audit d'UN prospect : observe (réseau borné et sûr), puis calcule (fonctions pures).
 * Il ne touche pas à la base de données : il reçoit un sujet et rend un rapport.
 */

export type FetcherLike = Pick<SafeFetcher, "fetch" | "checkDestination" | "userAgent">;

export interface EngineOptions {
  /** Pages explorées au total, accueil compris. */
  maxPages: number;
  maxLinkChecks: number;
  maxStylesheets: number;
  /** Budget de temps de toute l'analyse. Les étapes facultatives sont sautées au-delà. */
  totalTimeoutMs: number;
  browserTimeoutMs: number;
  maxHtmlBytes: number;
}

export const DEFAULT_ENGINE_OPTIONS: EngineOptions = {
  maxPages: 4, maxLinkChecks: 12, maxStylesheets: 4, totalTimeoutMs: 90_000, browserTimeoutMs: 45_000, maxHtmlBytes: 2_000_000,
};

export interface EngineDeps {
  fetcher: FetcherLike;
  browser: BrowserAnalyzer;
  psi?: PsiProvider | null;
  options?: Partial<EngineOptions>;
  /** Clé de stockage des captures d'écran (identifiant de tâche : une reprise réécrit les mêmes fichiers). */
  screenshotKey: string;
  now?: () => number;
}

export interface AuditReport {
  rubricVersion: string;
  priorityFormulaVersion: string;
  url: string | null;
  detection: DetectionResult;
  categories: Record<CategoryId, CategoryResult>;
  overall: OverallScore;
  classification: Classification;
  findings: Finding[];
  priority: PriorityResult;
  technical: Record<string, unknown>;
  screenshots: ScreenshotRef[];
  limitations: string[];
  confidence: Confidence;
  durationMs: number;
}

/** Limites AFFICHÉES dans tout rapport produit à partir d'un instantané importé (aucune connexion n'a eu lieu). */
export const SNAPSHOT_LIMITATIONS = [
  "MODE INSTANTANÉ LOCAL : le contenu analysé a été importé depuis des fichiers capturés par l'utilisateur (navigateur ou script lancé sur son téléphone) ; aucune connexion réseau n'a été faite par les agents.",
  "Non vérifiable dans ce mode : disponibilité du site, DNS, redirections réelles, certificat et HTTPS (SSL/TLS), temps de réponse, compression, mise en cache, poids réel de la page et des ressources, liens cassés, rendu visuel et affichage mobile.",
] as const;

const TRANSIENT_KINDS = new Set<DetectionErrorKind>(["dns_temporary", "timeout", "connection_reset", "network_error"]);

const emptyDetection = (over: Partial<DetectionResult>): DetectionResult => ({
  status: "no_website", url: null, finalUrl: null, httpStatus: null, redirectChain: [], errorKind: null, errorDetail: null, https: null, tls: null, timings: null,
  transient: false, ...over,
});

function decodeBody(body: Buffer, contentType: string): string {
  const head = body.subarray(0, 2048).toString("latin1");
  const label = (/charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ?? "utf-8").toLowerCase();
  try {
    return new TextDecoder(label).decode(body);
  } catch {
    return body.toString("utf8");
  }
}

const sameSite = (a: URL, b: URL) => a.hostname.replace(/^www\./, "") === b.hostname.replace(/^www\./, "");

function failureDetection(url: string, f: FetchFailure): DetectionResult {
  // Mode instantané local : une ressource non importée est INCONNUE. Jamais « introuvable », « injoignable » ni « cassée ».
  if (f.kind === "not_imported") {
    return emptyDetection({ status: "blocked_destination", url, finalUrl: f.url, errorKind: "not_imported", errorDetail: "snapshot_not_imported", transient: false });
  }
  const blocked = f.kind === "blocked_destination" || f.kind === "invalid_url";
  const kind: DetectionErrorKind = blocked ? (f.kind === "invalid_url" ? "invalid_url" : "blocked_destination") : (f.kind as DetectionErrorKind);
  return emptyDetection({
    status: blocked ? "blocked_destination" : "unreachable", url, finalUrl: f.url, redirectChain: f.chain, errorKind: kind, errorDetail: f.detail ?? f.message,
    transient: TRANSIENT_KINDS.has(kind),
  });
}

export async function auditSubject(subject: AuditSubject, deps: EngineDeps): Promise<AuditReport> {
  const opts = { ...DEFAULT_ENGINE_OPTIONS, ...deps.options };
  const now = deps.now ?? Date.now;
  const started = now();
  const limitations: string[] = [];
  const timeLeft = () => opts.totalTimeoutMs - (now() - started);
  const fetcher = deps.fetcher;

  const emptyCapture = (detection: DetectionResult): SiteCapture => ({
    subject, detection, home: null, pages: [], robots: { fetched: false, status: null, policy: EMPTY_ROBOTS }, sitemap: { checked: false, exists: null },
    linkCheck: { checked: 0, broken: [], skippedReason: null }, stylesheets: { checked: 0, mediaQueries: 0 }, browser: { ok: false, reason: "skipped", message: "Aucune page à analyser." },
    psi: null, limitations, unexploredKeyPages: [],
  });

  // A. Détection : pas d'URL = aucun appel réseau
  if (!subject.websiteUrl) {
    const social = subject.facebookUrl !== null;
    const detection = emptyDetection({ status: social ? "social_only" : "no_website", url: subject.facebookUrl });
    return finish(emptyCapture(detection), started, now, [
      {
        id: "detection.no_website", category: "detection", severity: "major", confidence: "medium",
        title: social ? "Aucun site : seulement une page de réseau social" : "Aucun site Internet détecté",
        evidence: social
          ? "La seule présence en ligne connue est une page Facebook, qui n'est pas un site (visibilité limitée dans Google, pas de contrôle de l'image, pas de domaine propre)."
          : "Aucun site n'apparaît dans les données collectées sur cette entreprise. Cela ne prouve pas qu'il n'en existe pas : à vérifier avant tout contact.",
        recommendation: "Proposer la création d'un site vitrine avec domaine propre, bouton WhatsApp et fiche de contact.",
      },
    ], {});
  }

  const url = subject.websiteUrl;

  // robots.txt : on respecte ses règles avant toute lecture de page
  let robotsUrl: URL;
  try {
    robotsUrl = new URL("/robots.txt", url);
  } catch {
    const detection = emptyDetection({ status: "unreachable", url, errorKind: "invalid_url", errorDetail: "URL invalide" });
    return finish(emptyCapture(detection), started, now, detectionFindings(detection), {});
  }
  let robots: SiteCapture["robots"] = { fetched: false, status: null, policy: EMPTY_ROBOTS };
  const snapshotFiles: NonNullable<SiteCapture["snapshot"]>["files"] = [];
  const noteSnapshot = (url: string, p: SnapshotProvenance | undefined) => {
    if (p) snapshotFiles.push({ url, file: p.file, sha256: p.sha256, capturedAt: p.capturedAt });
  };
  const rb = await fetcher.fetch(robotsUrl.toString(), { maxBytes: 200_000, accept: "text/plain,*/*;q=0.5" });
  if (rb.ok) {
    noteSnapshot(rb.finalUrl, rb.snapshot);
    robots = { fetched: true, status: rb.status, policy: rb.status === 200 && !rb.contentType.includes("html") ? parseRobots(decodeBody(rb.body, rb.contentType)) : EMPTY_ROBOTS };
  } else if (rb.kind === "blocked_destination" || rb.kind === "invalid_url") {
    const detection = failureDetection(url, rb);
    return finish(emptyCapture(detection), started, now, detectionFindings(detection), {});
  }
  const homeUrl = new URL(url);
  if (!isAllowed(robots.policy, fetcher.userAgent, homeUrl.pathname || "/")) {
    const detection = emptyDetection({ status: "blocked_robots", url, errorKind: "robots_disallow", errorDetail: "robots.txt interdit l'accès à la page d'accueil" });
    return finish({ ...emptyCapture(detection), robots }, started, now, [{
      id: "detection.blocked_robots", category: "detection", severity: "info", confidence: "high", title: "Analyse non effectuée : accès interdit par le site",
      evidence: "Le fichier robots.txt du site interdit l'exploration à notre robot. Cette interdiction est respectée et n'est PAS un défaut du site.",
      recommendation: "Faire examiner ce site manuellement si l'entreprise reste une cible.",
    }], {});
  }

  // Page d'accueil
  const home = await fetcher.fetch(url, { maxBytes: opts.maxHtmlBytes });
  if (!home.ok) {
    const detection = failureDetection(url, home);
    return finish({ ...emptyCapture(detection), robots }, started, now, detectionFindings(detection), {});
  }
  const finalUrl = new URL(home.finalUrl);
  const presence = classifyWebPresence(home.finalUrl);
  const snapshotMode = home.egress === "snapshot";
  noteSnapshot(home.finalUrl, home.snapshot);
  // En mode instantané : ni HTTPS, ni TLS, ni délai, ni chaîne de redirections n'ont été OBSERVÉS (l'URL d'un fichier importé ne prouve rien du transport).
  const baseDetection: DetectionResult = {
    status: "reachable", url, finalUrl: home.finalUrl, httpStatus: home.status, redirectChain: snapshotMode ? [] : home.chain, errorKind: null, errorDetail: null,
    https: snapshotMode ? null : finalUrl.protocol === "https:", tls: snapshotMode ? null : (home.tls ?? null), timings: snapshotMode ? null : home.timings, transient: false,
  };
  if (presence.websiteUrl === null) {
    // le domaine renvoie vers une page de réseau social : pas de site propre
    return finish({ ...emptyCapture({ ...baseDetection, status: "social_only" }), robots }, started, now, [{
      id: "detection.redirects_to_social", category: "detection", severity: "major", confidence: "high", title: "L'adresse renvoie vers un réseau social",
      evidence: `${url} redirige vers ${home.finalUrl} : pas de site propre.`, recommendation: "Proposer un vrai site sur ce nom de domaine.",
    }], {});
  }
  if (home.status >= 400) {
    const kind: DetectionErrorKind = home.status >= 500 ? "http_5xx" : "http_4xx";
    const detection: DetectionResult = { ...baseDetection, status: "http_error", errorKind: kind, errorDetail: `HTTP ${home.status}`, transient: [429, 502, 503, 504].includes(home.status) };
    return finish({ ...emptyCapture(detection), robots }, started, now, detectionFindings(detection), {});
  }
  if (!/html|xhtml/.test(home.contentType) && home.contentType !== "") {
    const detection: DetectionResult = { ...baseDetection, status: "not_html", errorKind: "not_html", errorDetail: home.contentType };
    return finish({ ...emptyCapture(detection), robots }, started, now, [{
      id: "detection.not_html", category: "detection", severity: "info", confidence: "high", title: "L'adresse ne sert pas une page web",
      evidence: `Le contenu reçu est de type « ${home.contentType} ».`, recommendation: "Vérifier l'adresse du site avec l'entreprise.",
    }], {});
  }

  const homePage = toPage(home, decodeBody(home.body, home.contentType));
  if (snapshotMode) limitations.push(...SNAPSHOT_LIMITATIONS);
  if (home.egress === "proxy") {
    limitations.push("Mode proxy : le certificat HTTPS du site n'est pas observable (interception TLS par le proxy de sortie) et les adresses IP contactées ne sont pas validées localement (liste d'hôtes fermée). Aucun constat sur le certificat n'est établi.");
  }
  if (home.truncated) limitations.push(`Page d'accueil tronquée à ${Math.round(opts.maxHtmlBytes / 1024)} Ko : analyse partielle.`);

  // Pages importantes (contact, à propos, services, mentions) : au plus maxPages - 1, robots.txt respecté
  const pages: CrawledPage[] = [];
  const unexploredKeyPages: string[] = [];
  const candidates = pickKeyPages(homePage, finalUrl);
  for (const c of candidates) {
    const important = c.kind === "contact" || c.kind === "about" || c.kind === "services";
    if (pages.length >= opts.maxPages - 1 || timeLeft() < 20_000 || !isAllowed(robots.policy, fetcher.userAgent, new URL(c.url).pathname)) {
      if (important) unexploredKeyPages.push(c.url);
      continue;
    }
    const r = await fetcher.fetch(c.url, { maxBytes: 1_500_000 });
    if (r.ok && r.status < 400 && /html/.test(r.contentType)) {
      pages.push(toPage(r, decodeBody(r.body, r.contentType)));
      noteSnapshot(r.finalUrl, r.snapshot);
    } else if (important) unexploredKeyPages.push(c.url);
  }
  if (unexploredKeyPages.length > 0) {
    limitations.push(snapshotMode
      ? `${unexploredKeyPages.length} page(s) importante(s) repérée(s) mais NON importée(s) (${unexploredKeyPages.join(", ")}) : leur contenu est inconnu, l'absence d'informations n'y est pas prouvée.`
      : `${unexploredKeyPages.length} page(s) importante(s) non explorée(s) (limite de ${opts.maxPages} pages ou accès refusé) : l'absence d'informations n'y est pas prouvée.`);
  }

  // Sitemap, liens, feuilles de style
  const sitemap = await checkSitemap(fetcher, robots.policy, finalUrl, timeLeft() > 15_000, noteSnapshot);
  // Mode instantané : aucun lien n'est vérifié (il faudrait contacter le site) et une page non importée n'est jamais « cassée ».
  const linkCheck = snapshotMode ? skippedLinks("mode instantané local : aucune connexion, l'état des liens est inconnu")
    : timeLeft() > 20_000 ? await checkLinks(fetcher, robots.policy, [homePage, ...pages], finalUrl, opts.maxLinkChecks) : skippedLinks("budget de temps épuisé");
  if (linkCheck.skippedReason) limitations.push(`Liens non vérifiés : ${linkCheck.skippedReason}.`);
  const stylesheets = snapshotMode ? inlineStylesOnly(homePage) : timeLeft() > 15_000 ? await checkStylesheets(fetcher, homePage, finalUrl, opts.maxStylesheets) : { checked: 0, mediaQueries: 0 };

  // Rendu navigateur (JavaScript désactivé, requêtes servies par le client sécurisé)
  let browser: BrowserOutcome;
  if (snapshotMode) browser = { ok: false, reason: "disabled", message: "mode instantané local : aucun rendu navigateur (aucune feuille de style ni image importée)" };
  else if (timeLeft() < 10_000) browser = { ok: false, reason: "skipped", message: "Budget de temps épuisé." };
  else {
    const scriptUrls = homePage.facts.scripts.flatMap((s) => (s.src ? [resolveWebUrl(s.src, home.finalUrl)?.toString() ?? ""] : [])).filter((u) => u !== "");
    browser = await withTimeout(
      deps.browser.analyze({ url: home.finalUrl, fetcher: fetcher as SafeFetcher, screenshotKey: deps.screenshotKey, scriptUrls, timeoutMs: Math.min(opts.browserTimeoutMs, timeLeft()) }),
      Math.min(opts.browserTimeoutMs, timeLeft()) + 2_000,
      { ok: false, reason: "timeout", message: "Délai de l'analyse du rendu dépassé." },
    );
  }
  if (!browser.ok) limitations.push(`Rendu navigateur indisponible (${browser.message}) : les critères d'affichage mobile et de design visuel ne sont pas évalués.`);

  // PageSpeed Insights : facultatif
  let psi: PsiResult | null = null;
  if (deps.psi && !snapshotMode && timeLeft() > 5_000) {
    try {
      psi = await deps.psi.run(home.finalUrl);
    } catch {
      limitations.push("PageSpeed Insights indisponible pour cette analyse.");
    }
  }

  const capture: SiteCapture = { subject, detection: baseDetection, home: homePage, pages, robots, sitemap, linkCheck, stylesheets, browser, psi, limitations, unexploredKeyPages, ...(snapshotMode ? { snapshot: { files: snapshotFiles } } : {}) };
  const extra: Finding[] = [];
  if (baseDetection.redirectChain.length > 0 && !baseDetection.https && url.startsWith("https:")) {
    extra.push({ id: "detection.https_downgrade", category: "detection", severity: "major", confidence: "high", title: "Redirection vers une version non sécurisée",
      evidence: `${url} aboutit sur ${home.finalUrl} (HTTP).`, recommendation: "Servir toutes les pages en HTTPS." });
  }
  if (baseDetection.redirectChain.length >= 3) {
    extra.push({ id: "detection.redirect_chain", category: "detection", severity: "minor", confidence: "high", title: "Trop de redirections successives",
      evidence: `${baseDetection.redirectChain.length} redirections avant la page finale.`, recommendation: "Réduire à une redirection maximum." });
  }
  return finish(capture, started, now, extra, {
    pagesExplored: [homePage.finalUrl, ...pages.map((p) => p.finalUrl)],
    requestCount: (fetcher as unknown as { requestCount?: number }).requestCount ?? null,
  });
}

// ---------- assemblage du rapport ----------

function finish(capture: SiteCapture, started: number, now: () => number, extraFindings: Finding[], technicalExtra: Record<string, unknown>): AuditReport {
  const categories = scoreCategories(capture);
  const overall = overallScore(categories);
  // Une page rendue par JavaScript n'est pas vérifiable sans l'exécuter (ce que l'auditeur ne fait jamais) : confiance faible.
  if (capture.home?.facts.looksLikeJsApp && overall.confidence !== "low") overall.confidence = "low";
  // Mode instantané : le transport (HTTPS, délais, disponibilité) n'est pas observé, la confiance ne peut pas être « élevée ».
  if (capture.snapshot && overall.confidence === "high") overall.confidence = "medium";
  // ... et un verdict POSITIF ne peut pas être attribué : HTTPS, performance, mobile et disponibilité ne sont pas vérifiables.
  if (capture.snapshot && overall.score !== null && overall.score >= 70 && overall.confidence !== "low") {
    overall.confidence = "low";
    capture.limitations.push("Mode instantané local : verdict positif non attribué (HTTPS, performance, affichage mobile et disponibilité ne peuvent pas être vérifiés sans connexion).");
  }
  if (overall.score !== null && overall.confidence === "low" && overall.score >= 70) {
    capture.limitations.push("Trop peu de critères vérifiables pour confirmer que ce site est bon : verdict positif non attribué (analyse jugée impossible).");
  }
  if (overall.score === null && capture.home) {
    capture.limitations.push("Éléments vérifiables insuffisants pour attribuer une note globale : analyse jugée impossible, le site n'est pas noté comme mauvais.");
  }
  const wordCount = capture.home?.facts.wordCount ?? null;
  // Les constats dérivés d'un même fait sont reliés (aucun n'est retiré) pour ne pas compter plusieurs fois un même problème.
  const findings = linkRootFindings(sortFindings([...extraFindings, ...Object.values(categories).flatMap((c) => c.findings)]), wordCount);
  const classification = classify(capture.detection, overall.score, findings, overall.confidence, wordCount);
  const blocked = positiveVerdictBlock(findings, wordCount);
  if (blocked !== null && overall.score !== null && overall.score >= 70 && overall.confidence !== "low") capture.limitations.push(blocked);
  // Un verdict « analyse impossible » n'est jamais accompagné d'une note : la note calculée est conservée à titre d'information technique.
  const withheldScore = classification === "UNREACHABLE" || classification === "NO_WEBSITE" ? overall.score : null;
  if (withheldScore !== null) overall.score = null;
  const priority = commercialPriority({ classification, detection: capture.detection, findings, subject: capture.subject });
  const b = capture.browser;
  const technical: Record<string, unknown> = {
    detection: capture.detection,
    robots: { fetched: capture.robots.fetched, status: capture.robots.status, present: capture.robots.policy.present, blocksEntireSite: blocksEntireSite(capture.robots.policy) },
    sitemap: capture.sitemap,
    linkCheck: { checked: capture.linkCheck.checked, broken: capture.linkCheck.broken, skippedReason: capture.linkCheck.skippedReason },
    stylesheets: capture.stylesheets,
    pages: capture.home ? [capture.home, ...capture.pages].map((p) => ({ url: p.finalUrl, status: p.status, words: p.facts.wordCount, htmlBytes: p.htmlBytes.decoded, htmlSha256: p.htmlSha256 ?? null, ttfbMs: p.timings?.ttfbMs ?? null })) : [],
    browser: b.ok
      ? { ok: true, loadMs: b.result.loadMs, resourceCount: b.result.resources.length, totalBytes: b.result.resources.reduce((a, r) => a + r.bytes, 0), blockedRequests: b.result.blockedRequests,
          viewports: b.result.viewports.map((v) => ({ label: v.label, width: v.width, scrollWidth: v.scrollWidth, horizontalOverflow: v.horizontalOverflow })) }
      : { ok: false, reason: b.reason, message: b.message },
    psi: capture.psi,
    ...(capture.home ? { evidence: buildPageEvidence(capture.home, renderModeOf(capture)) } : {}),
    javascriptExecuted: false,
    ...(capture.snapshot ? { snapshot: { mode: "local_snapshot", files: capture.snapshot.files } } : {}),
    limitations: capture.limitations,
    ...(withheldScore !== null ? { withheldScore } : {}),
    ...technicalExtra,
  };
  return {
    rubricVersion: RUBRIC_VERSION, priorityFormulaVersion: PRIORITY_FORMULA_VERSION, url: capture.detection.url, detection: capture.detection, categories, overall,
    classification, findings, priority, technical, screenshots: b.ok ? b.result.screenshots : [], limitations: capture.limitations, confidence: overall.confidence,
    durationMs: now() - started,
  };
}

function detectionFindings(d: DetectionResult): Finding[] {
  const url = d.url ?? "";
  const make = (id: string, title: string, evidence: string, recommendation: string, severity: Finding["severity"] = "critical", confidence: Confidence = "high"): Finding[] =>
    [{ id: `detection.${id}`, category: "detection", severity, title, evidence, recommendation, confidence }];
  if (d.errorDetail === "snapshot_not_imported") {
    return make("snapshot_not_imported", "Page non importée dans l'instantané local", `${url} n'a pas été importée : son contenu est INCONNU (ce n'est pas un constat sur le site, qui n'a pas été contacté).`, "Importer la ressource manquante depuis le navigateur, puis relancer l'analyse.", "info", "high");
  }
  // Échec de la SORTIE réseau de l'environnement (proxy) : jamais présenté comme un défaut du site
  if (d.errorDetail?.startsWith("egress_")) {
    const denied = d.errorDetail === "egress_denied";
    return make(
      denied ? "egress_denied" : "egress_failed", "Analyse impossible depuis cet environnement",
      denied
        ? `Le proxy de sortie de l'environnement n'autorise pas l'accès à ${url} (politique réseau) : le site n'a PAS été contacté et n'est pas jugé mauvais.`
        : `Le proxy de sortie de l'environnement n'a pas pu joindre ${url} (${d.errorDetail}) : ce n'est pas un constat sur le site.`,
      denied ? "Autoriser explicitement cet hôte dans l'environnement réseau, ou lancer l'analyse depuis un environnement à accès direct." : "Réessayer plus tard.", "info", "high",
    );
  }
  switch (d.errorKind) {
    case "dns_not_found": return make("dns_not_found", "Nom de domaine introuvable", `Le domaine de ${url} n'existe plus ou n'est pas configuré (DNS).`, "Reconfigurer ou remplacer le domaine : le site est actuellement invisible.", "critical", "medium");
    case "dns_temporary": return make("dns_temporary", "DNS temporairement indisponible", "La résolution du nom de domaine a échoué temporairement. Le site n'est pas jugé mauvais.", "Réessayer l'analyse plus tard.", "info", "low");
    case "ssl_error": return make("ssl_error", "Certificat de sécurité invalide", `Le certificat HTTPS de ${url} est invalide, expiré ou ne correspond pas au domaine (${d.errorDetail}). Les navigateurs affichent un avertissement bloquant.`, "Renouveler ou corriger le certificat HTTPS en priorité.");
    case "connection_refused": return make("connection_refused", "Serveur hors service", `Le serveur de ${url} refuse les connexions.`, "Remettre le site en ligne ou changer d'hébergement.");
    case "connection_reset": return make("connection_reset", "Connexion interrompue", "Le serveur a coupé la connexion. Cela peut être temporaire.", "Réessayer l'analyse plus tard.", "info", "low");
    case "timeout": return make("timeout", "Le site ne répond pas à temps", `Aucune réponse de ${url} dans le délai imparti. Peut être temporaire : le site n'est pas jugé mauvais.`, "Réessayer l'analyse plus tard.", "info", "low");
    case "too_many_redirects": return make("redirect_loop", "Boucle de redirections", `${url} redirige en boucle : le site est inaccessible.`, "Corriger la configuration des redirections.");
    case "http_4xx": return make("http_error", "La page d'accueil renvoie une erreur", `${url} répond ${d.httpStatus} : la page n'existe pas ou est interdite.`, "Restaurer la page d'accueil ou corriger l'adresse déclarée.");
    case "http_5xx": return make("http_error", "Erreur serveur sur la page d'accueil", `${url} répond ${d.httpStatus} : le serveur est en panne ou mal configuré.`, "Réparer le serveur ou changer d'hébergement.", d.transient ? "major" : "critical", d.transient ? "medium" : "high");
    case "blocked_destination": return make("blocked_destination", "Destination non analysée", "L'adresse du site n'a pas été contactée : elle désigne une ressource interne ou non publique, refusée par la protection de l'auditeur.", "Vérifier l'adresse enregistrée pour ce prospect.", "info");
    case "invalid_url": return make("invalid_url", "Adresse de site invalide", `L'adresse enregistrée (${url}) n'est pas une URL web valide.`, "Corriger l'adresse du site de ce prospect.", "info");
    default: return make("network_error", "Site injoignable", `${url} n'a pas pu être contacté (${d.errorDetail ?? "erreur réseau"}).`, "Réessayer l'analyse plus tard.", "info", "low");
  }
}

// ---------- étapes d'observation ----------

function toPage(r: Extract<FetchResult, { ok: true }>, html: string): CrawledPage {
  return { url: r.url, finalUrl: r.finalUrl, status: r.status, facts: parseHtml(html), headers: r.headers, truncated: r.truncated, htmlBytes: r.bytes, htmlSha256: createHash("sha256").update(r.body).digest("hex"), timings: r.timings, ...(r.snapshot ? { snapshot: r.snapshot } : {}) };
}

function pickKeyPages(home: CrawledPage, base: URL): { kind: NonNullable<ReturnType<typeof keyPageKind>>; url: string }[] {
  const seen = new Set<string>([base.toString().replace(/\/$/, "")]);
  const byKind = new Map<string, string>();
  for (const l of home.facts.links) {
    const u = resolveWebUrl(l.href, home.finalUrl);
    if (!u || !sameSite(u, base)) continue;
    const key = u.toString().replace(/\/$/, "");
    if (seen.has(key)) continue;
    const kind = keyPageKind(l.text, u.pathname);
    if (kind && !byKind.has(kind)) byKind.set(kind, u.toString());
  }
  const order = ["contact", "about", "services", "legal", "privacy"] as const;
  return order.flatMap((k) => (byKind.has(k) ? [{ kind: k, url: byKind.get(k)! }] : []));
}

async function checkSitemap(fetcher: FetcherLike, robots: RobotsPolicy, site: URL, enabled: boolean, note: (url: string, p: SnapshotProvenance | undefined) => void): Promise<SiteCapture["sitemap"]> {
  if (!enabled) return { checked: false, exists: null };
  const declared = robots.sitemaps.map((s) => resolveWebUrl(s, site.toString())).find((u): u is URL => u !== null && sameSite(u, site));
  const target = declared ?? new URL("/sitemap.xml", site);
  const r = await fetcher.fetch(target.toString(), { maxBytes: 300_000, accept: "application/xml,text/xml,*/*;q=0.5" });
  if (!r.ok) return r.kind === "blocked_destination" ? { checked: true, exists: false } : { checked: false, exists: null }; // « non importé » : inconnu, jamais « absent »
  note(r.finalUrl, r.snapshot);
  return { checked: true, exists: r.status === 200 && /<(urlset|sitemapindex)[\s>]/i.test(r.body.toString("utf8", 0, 4000)) };
}

const skippedLinks = (reason: string): LinkCheckResult => ({ checked: 0, broken: [], skippedReason: reason });

async function checkLinks(fetcher: FetcherLike, robots: RobotsPolicy, pages: CrawledPage[], site: URL, max: number): Promise<LinkCheckResult> {
  const fetched = new Set(pages.map((p) => p.finalUrl.replace(/\/$/, "")));
  const targets: URL[] = [];
  const seen = new Set<string>();
  for (const p of pages) {
    for (const l of p.facts.links) {
      const u = resolveWebUrl(l.href, p.finalUrl);
      if (!u || !sameSite(u, site)) continue; // les liens externes ne sont jamais contactés : pas de requêtes vers des tiers
      const key = u.toString().replace(/\/$/, "");
      if (seen.has(key) || fetched.has(key)) continue;
      seen.add(key);
      if (isAllowed(robots, fetcher.userAgent, u.pathname)) targets.push(u);
    }
  }
  if (targets.length === 0) return skippedLinks("aucun lien interne à vérifier");
  const broken: LinkCheckResult["broken"] = [];
  let checked = 0;
  for (const u of targets.slice(0, max)) {
    let r = await fetcher.fetch(u.toString(), { method: "HEAD", maxBytes: 1024 });
    if (r.ok && [403, 405, 501].includes(r.status)) r = await fetcher.fetch(u.toString(), { maxBytes: 4096 }); // certains serveurs refusent HEAD
    if (!r.ok) {
      if (r.kind === "blocked_destination" || r.kind === "dns_temporary" || r.kind === "timeout") continue; // non concluant
      checked++;
      broken.push({ url: u.toString(), status: null, kind: r.kind });
    } else {
      checked++;
      if (r.status >= 400) broken.push({ url: u.toString(), status: r.status, kind: null });
    }
  }
  return { checked, broken, skippedReason: targets.length > max ? `${targets.length - max} lien(s) non vérifié(s) (limite de ${max})` : null };
}

/** Mode instantané : seules les feuilles de style INLINE (présentes dans le HTML importé) sont lues ; les feuilles externes ne sont pas importées. */
function inlineStylesOnly(page: CrawledPage): SiteCapture["stylesheets"] {
  const media = page.facts.inlineStyleBlocks.reduce((a, b) => a + (b.match(/@media[^{]*\(\s*(?:min|max)-width/gi) ?? []).length, 0);
  return { checked: page.facts.inlineStyleBlocks.length > 0 ? 1 : 0, mediaQueries: media };
}

async function checkStylesheets(fetcher: FetcherLike, page: CrawledPage, site: URL, max: number): Promise<SiteCapture["stylesheets"]> {
  let checked = 0;
  let media = 0;
  const countMedia = (css: string) => (css.match(/@media[^{]*\(\s*(?:min|max)-width/gi) ?? []).length;
  if (page.facts.inlineStyleBlocks.length > 0) {
    checked++;
    media += page.facts.inlineStyleBlocks.reduce((a, b) => a + countMedia(b), 0);
  }
  for (const href of page.facts.stylesheets.slice(0, max)) {
    const u = resolveWebUrl(href, site.toString());
    if (!u) continue;
    const r = await fetcher.fetch(u.toString(), { maxBytes: 400_000, accept: "text/css,*/*;q=0.5", pace: false });
    if (r.ok && r.status === 200) {
      checked++;
      media += countMedia(r.body.toString("utf8"));
    }
  }
  return { checked, mediaQueries: media };
}

async function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([p.catch((e): T => ({ ok: false, reason: "error", message: `Erreur du navigateur : ${(e as Error).message.split("\n")[0]}` }) as unknown as T), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Vrai si le résultat peut changer avec un nouvel essai : l'orchestrateur réessaie avant de conclure. */
export function isTransientOutcome(report: Pick<AuditReport, "detection">): boolean {
  return report.detection.transient;
}
