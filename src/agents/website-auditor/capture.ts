import type { DocFacts } from "./html";
import type { RedirectHop, SnapshotProvenance } from "./safe-fetch";
import type { RobotsPolicy } from "./robots";
import type { AuditSubject, ScreenshotRef } from "./types";

/** Tout ce qui a été OBSERVÉ sur un site. Les contrôles ne lisent que cette structure : ils n'ont aucun accès réseau. */

export type DetectionStatus =
  | "no_website" // aucune URL connue
  | "social_only" // une page Facebook seulement : pas un site
  | "reachable" // la page d'accueil répond (2xx)
  | "http_error" // 4xx ou 5xx sur la page d'accueil
  | "unreachable" // DNS, SSL, refus, coupure, délai
  | "blocked_robots" // robots.txt nous interdit l'accès : non analysé
  | "blocked_destination" // destination refusée par la protection SSRF
  | "not_html"; // l'URL ne sert pas une page web

export type DetectionErrorKind =
  | "dns_not_found" | "dns_temporary" | "ssl_error" | "connection_refused" | "connection_reset" | "timeout"
  | "too_many_redirects" | "network_error" | "invalid_url" | "blocked_destination" | "http_4xx" | "http_5xx" | "robots_disallow" | "not_html" | "not_imported";

export interface DetectionResult {
  status: DetectionStatus;
  /** URL de départ (celle des données du prospect). */
  url: string | null;
  finalUrl: string | null;
  httpStatus: number | null;
  redirectChain: RedirectHop[];
  errorKind: DetectionErrorKind | null;
  errorDetail: string | null;
  https: boolean | null;
  tls: { protocol: string | null; authorized: boolean; validTo: string | null } | null;
  timings: { ttfbMs: number; totalMs: number } | null;
  /** Une erreur qui peut disparaître seule : justifie un nouvel essai avant de conclure. */
  transient: boolean;
}

export interface CrawledPage {
  url: string;
  finalUrl: string;
  status: number;
  facts: DocFacts;
  headers: Record<string, string>;
  truncated: boolean;
  htmlBytes: { transferred: number; decoded: number };
  /** SHA-256 (hexadécimal) du HTML reçu après décompression : preuve que l'analyse porte bien sur ce contenu. */
  htmlSha256?: string;
  /** Null en mode instantané local (aucune mesure réseau). */
  timings: { ttfbMs: number; totalMs: number } | null;
  /** Provenance du fichier importé (mode instantané local uniquement). */
  snapshot?: SnapshotProvenance;
}

export interface ViewportMetrics {
  label: "mobile" | "tablet" | "desktop";
  width: number;
  height: number;
  scrollWidth: number;
  clientWidth: number;
  horizontalOverflow: boolean;
  overflowingElements: number;
  text: { chars: number; smallChars: number; medianFontPx: number };
  interactive: { total: number; small: number };
  images: { total: number; widerThanViewport: number; oversized: { src: string; naturalWidth: number; renderedWidth: number }[] };
  nav: { visibleLinks: number; menuToggle: boolean; hasNavElement: boolean };
  palette: { distinctColors: number };
  contrast: { sampled: number; failing: number };
  ctaAboveFold: number;
}

export interface ResourceEntry {
  url: string;
  type: "document" | "stylesheet" | "script" | "image" | "font" | "media" | "other";
  status: number;
  bytes: number;
  contentType: string;
  cacheControl: string | null;
  compressed: boolean;
}

export interface BrowserResult {
  viewports: ViewportMetrics[];
  resources: ResourceEntry[];
  loadMs: number;
  screenshots: ScreenshotRef[];
  blockedRequests: number;
}

export type BrowserOutcome =
  | { ok: true; result: BrowserResult }
  | { ok: false; reason: "disabled" | "unavailable" | "timeout" | "error" | "skipped"; message: string };

export interface PsiResult {
  performanceScore: number | null; // 0 à 100
  lcpMs: number | null;
  cls: number | null;
  tbtMs: number | null;
  fieldDataAvailable: boolean;
}

export interface LinkCheckResult {
  checked: number;
  broken: { url: string; status: number | null; kind: string | null }[];
  skippedReason: string | null;
}

/** Mode instantané local : le contenu vient de fichiers importés, jamais du réseau. Les contrôles réseau/TLS/performance sont alors « inconnus ». */
export interface SnapshotInfo {
  /** Fichiers importés ayant servi à l'analyse (provenance vérifiable). */
  files: { url: string; file: string; sha256: string; capturedAt: string }[];
}

export interface SiteCapture {
  subject: AuditSubject;
  /** Présent uniquement en mode instantané local. */
  snapshot?: SnapshotInfo;
  detection: DetectionResult;
  home: CrawledPage | null;
  pages: CrawledPage[]; // pages supplémentaires explorées (hors accueil)
  robots: { fetched: boolean; status: number | null; policy: RobotsPolicy };
  sitemap: { checked: boolean; exists: boolean | null };
  linkCheck: LinkCheckResult;
  /** Nombre d'occurrences `@media` (largeur) dans les feuilles de style lisibles. */
  stylesheets: { checked: number; mediaQueries: number };
  browser: BrowserOutcome;
  psi: PsiResult | null;
  /** Limites rencontrées (budget de pages, délai global…), exposées dans le rapport. */
  limitations: string[];
  /** Pages importantes repérées mais non explorées (limite de pages ou robots.txt). */
  unexploredKeyPages: string[];
}
