import { createHash } from "node:crypto";
import { classifyWebPresence } from "../../prospector/normalize";
import { resolveWebUrl } from "../../website-auditor/html";
import { keyPageKind } from "../../website-auditor/keypages";
import { EMPTY_ROBOTS, isAllowed, parseRobots, type RobotsPolicy } from "../../website-auditor/robots";
import type { FetchFailure, FetchSuccess } from "../../website-auditor/safe-fetch";
import { SNAPSHOT_LIMITATIONS } from "../../website-auditor/audit-engine";
import { countColors, countFonts, extractPage, type PageRole } from "../extract";
import type { SourceRecord, SourceStatus } from "../types";
import { emptyOutput, type ProviderContext, type ProviderOutput, type ResearchProvider } from "./types";

/**
 * Site officiel de l'entreprise. Lecture sobre et respectueuse :
 *  - robots.txt respecté avant toute page ; un site qui nous l'interdit n'est PAS lu (et ce n'est jamais présenté comme un défaut) ;
 *  - toutes les requêtes passent par le client sécurisé (protection SSRF, tailles et délais bornés, pas de cookie) ;
 *  - le HTML est analysé comme une DONNÉE : rien n'est exécuté, aucune consigne trouvée dans une page n'est suivie ;
 *  - le nombre de pages est borné ; les pages importantes non lues sont signalées (l'absence d'information n'y est pas prouvée).
 */

const ROLE_BY_KIND: Record<string, PageRole> = { contact: "contact", about: "about", services: "services", legal: "legal", privacy: "other" };
const WANTED_KINDS = ["contact", "about", "services", "legal"];

export function decodeBody(body: Buffer, contentType: string): string {
  const head = body.subarray(0, 2048).toString("latin1");
  const label = (/charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ?? "utf-8").toLowerCase();
  try {
    return new TextDecoder(label).decode(body);
  } catch {
    return body.toString("utf8");
  }
}

const FAILURE_LABEL: Record<string, string> = {
  dns_not_found: "domaine introuvable", dns_temporary: "résolution DNS temporairement indisponible", ssl_error: "erreur de certificat de sécurité",
  connection_refused: "connexion refusée", connection_reset: "connexion interrompue", timeout: "délai dépassé", too_many_redirects: "trop de redirections",
  network_error: "erreur réseau", invalid_url: "adresse invalide", blocked_destination: "destination refusée par la protection réseau",
  not_imported: "ressource non importée dans l'instantané local (état inconnu)",
};

const sameSite = (a: URL, b: URL) => a.hostname.replace(/^www\./, "").toLowerCase() === b.hostname.replace(/^www\./, "").toLowerCase();
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function failureSource(ctx: ProviderContext, ref: string, url: string, f: FetchFailure, extra = ""): SourceRecord {
  const blocked = f.kind === "blocked_destination" || f.kind === "invalid_url";
  return {
    ref, provider: "website", kind: "official_website", url: /^https?:\/\//.test(url) ? url : null, title: null, fetchedAt: ctx.now().toISOString(), httpStatus: null,
    contentSha256: null, bytes: null, status: f.kind === "not_imported" ? "skipped" : blocked ? "blocked_destination" : "error", note: `${f.message}${f.detail ? ` (${f.detail})` : ""}${extra}`, reliability: 0.85,
  };
}

export const websiteProvider: ResearchProvider = {
  id: "website",
  label: "Site officiel",
  async run(ctx: ProviderContext): Promise<ProviderOutput> {
    const out = emptyOutput();
    const { subject, fetcher } = ctx;
    const timeLeft = () => ctx.deadline - Date.now();
    const rawUrl = subject.websiteUrl;
    if (!rawUrl) {
      out.limitations.push("Aucun site Internet connu pour cette entreprise : aucune page officielle à lire.");
      return out;
    }
    const presence = classifyWebPresence(rawUrl);
    if (presence.websiteUrl === null) {
      let host = "";
      try {
        host = new URL(rawUrl).hostname.toLowerCase();
      } catch {
        /* adresse invalide */
      }
      if (presence.facebookUrl !== null || /(^|\.)(facebook|instagram|linkedin|tiktok|youtube|twitter|x)\.com$|^(fb\.com|wa\.me)$/.test(host)) {
        out.limitations.push("L'adresse connue est une page de réseau social, pas un site : elle n'est pas explorée (aucune donnée n'est extraite des réseaux sociaux).");
      } else {
        // adresse sans domaine public (localhost, IP interne sans point…) : refusée AVANT tout contact, et consignée comme source refusée
        if (/^https?:\/\//i.test(rawUrl)) {
          out.sources.push({
            ref: ctx.allocRef(), provider: "website", kind: "official_website", url: rawUrl.slice(0, 500), title: null, fetchedAt: ctx.now().toISOString(), httpStatus: null,
            contentSha256: null, bytes: null, status: "blocked_destination", note: "Adresse non publique ou invalide : refusée avant tout contact.", reliability: 0.85,
          });
        }
        out.limitations.push("L'adresse du site n'est pas une adresse publique valide : aucune lecture (protection réseau).");
      }
      return out;
    }
    let home: URL;
    try {
      home = new URL(presence.websiteUrl);
    } catch {
      out.limitations.push("Adresse du site invalide : aucune lecture.");
      return out;
    }

    // --- robots.txt avant toute page ---
    let robots: RobotsPolicy = EMPTY_ROBOTS;
    const rb = await fetcher.fetch(new URL("/robots.txt", home).toString(), { maxBytes: 200_000, accept: "text/plain,*/*;q=0.5" });
    if (rb.ok) {
      if (rb.status === 200 && !rb.contentType.includes("html")) robots = parseRobots(decodeBody(rb.body, rb.contentType));
    } else if (rb.kind === "not_imported") {
      out.limitations.push("robots.txt non importé : les règles d'exploration du site sont INCONNUES (importer robots.txt avant toute analyse).");
    } else if (rb.kind === "blocked_destination" || rb.kind === "invalid_url") {
      out.sources.push(failureSource(ctx, ctx.allocRef(), home.toString(), rb));
      out.limitations.push("Destination refusée par la protection réseau : le site n'est pas contacté.");
      return out;
    }
    if (!isAllowed(robots, fetcher.userAgent, home.pathname || "/")) {
      out.sources.push({
        ref: ctx.allocRef(), provider: "website", kind: "official_website", url: home.toString(), title: null, fetchedAt: ctx.now().toISOString(), httpStatus: null, contentSha256: null,
        bytes: null, status: "blocked_robots", note: "Le fichier robots.txt du site interdit la lecture de cette page : respecté, aucune donnée collectée.", reliability: 0.85,
      });
      out.limitations.push("Le site interdit l'exploration automatique (robots.txt) : respecté. Les informations du site sont à obtenir autrement.");
      return out;
    }

    const known = { name: subject.prospectSource === "google_places" ? null : subject.name, city: subject.prospectSource === "google_places" ? null : subject.city };
    const allStyles: string[] = [];
    const readPage = (res: FetchSuccess, role: PageRole): SourceRecord | null => {
      const ref = ctx.allocRef();
      const finalUrl = res.finalUrl;
      const snap = res.snapshot;
      const base: Omit<SourceRecord, "status" | "note"> = {
        ref, provider: "website", kind: "official_website", url: finalUrl, title: null, fetchedAt: snap ? snap.capturedAt : ctx.now().toISOString(), httpStatus: res.status,
        contentSha256: sha256(res.body), bytes: res.bytes.decoded, reliability: 0.85,
      };
      // Provenance vérifiable : fichier brut importé, SHA-256 du fichier, capture par le navigateur de l'utilisateur (aucune connexion du projet)
      const snapNote = snap ? `Instantané local : ${snap.file} (SHA-256 ${snap.sha256}), capturé le ${snap.capturedAt} ${snap.capturedBy === "user-browser" ? "par le navigateur de l'utilisateur" : "par un script lancé par l'utilisateur sur son téléphone"}.` : null;
      if (res.status >= 400) {
        out.sources.push({ ...base, status: "error", note: `Réponse HTTP ${res.status}.${snapNote ? ` ${snapNote}` : ""}` });
        return null;
      }
      if (res.contentType !== "" && !/html|xhtml/.test(res.contentType)) {
        out.sources.push({ ...base, status: "not_html", note: `Contenu de type « ${res.contentType} » : ignoré.${snapNote ? ` ${snapNote}` : ""}` });
        return null;
      }
      const html = decodeBody(res.body, res.contentType);
      const page = extractPage(html, { pageUrl: finalUrl, role, knownName: known.name, knownCity: known.city, now: ctx.now() });
      const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, " ").trim() ?? null;
      out.sources.push({ ...base, title: title ? title.slice(0, 200) : null, status: "ok", note: [snapNote, res.truncated ? "Page tronquée à la taille maximale : lecture partielle." : null].filter((x) => x).join(" ") || null });
      if (res.truncated) out.limitations.push(`Page tronquée (${finalUrl}) : l'absence d'information dans la partie non lue n'est pas prouvée.`);
      for (const o of page.observations) out.observations.push({ ...o, sourceRef: ref });
      out.texts.push(page.text);
      for (const [hex, n] of Object.entries(page.colorCounts)) out.colorCounts[hex] = (out.colorCounts[hex] ?? 0) + n;
      for (const f of page.fonts) if (!out.fonts.includes(f)) out.fonts.push(f);
      allStyles.push(...page.stylesheets.map((h) => resolveWebUrl(h, finalUrl)?.toString() ?? "").filter((u) => u !== ""));
      links.push(...page.links.map((l) => ({ ...l, base: finalUrl })));
      return { ...base, status: "ok" as SourceStatus, note: null };
    };
    const links: { href: string; text: string; base: string }[] = [];

    // --- page d'accueil ---
    const homeRes = await fetcher.fetch(home.toString(), { maxBytes: ctx.limits.maxHtmlBytes });
    if (!homeRes.ok) {
      out.transient = ["timeout", "dns_temporary", "connection_reset", "network_error"].includes(homeRes.kind);
      out.sources.push(failureSource(ctx, ctx.allocRef(), home.toString(), homeRes));
      out.limitations.push(`Site injoignable (${FAILURE_LABEL[homeRes.kind] ?? homeRes.kind}) : les informations du site n'ont pas pu être lues.`);
      return out;
    }
    const finalHome = new URL(homeRes.finalUrl);
    if (classifyWebPresence(homeRes.finalUrl).websiteUrl === null) {
      out.sources.push({
        ref: ctx.allocRef(), provider: "website", kind: "official_website", url: homeRes.finalUrl, title: null, fetchedAt: ctx.now().toISOString(), httpStatus: homeRes.status,
        contentSha256: null, bytes: null, status: "skipped", note: "L'adresse redirige vers un réseau social : pas de site propre.", reliability: 0.85,
      });
      out.limitations.push("L'adresse du site redirige vers un réseau social : aucune lecture.");
      return out;
    }
    const snapshotMode = homeRes.egress === "snapshot";
    if (snapshotMode) out.limitations.push(SNAPSHOT_LIMITATIONS[0], "Mode instantané local : seules les pages importées sont lues ; tout le reste (autres pages, feuilles de style, images, polices) est INCONNU.");
    if (homeRes.egress === "proxy") out.limitations.push("Lecture par le proxy de sortie (liste d'hôtes fermée) : adresses IP non validées localement, certificat du site non observable.");
    if (homeRes.status === 429 || homeRes.status >= 500) out.transient = true; // erreur serveur : à retenter plus tard
    if (!readPage(homeRes, "home")) {
      out.limitations.push("La page d'accueil n'est pas exploitable (erreur HTTP ou contenu non HTML).");
      return out;
    }

    // --- pages importantes : contact, présentation, services, mentions légales ---
    const candidates = new Map<string, { url: URL; kind: string }>();
    for (const l of links.filter((x) => x.base === homeRes.finalUrl)) {
      const u = resolveWebUrl(l.href, l.base);
      const kind = u ? keyPageKind(l.text, u.pathname) : null;
      if (!u || !kind || !WANTED_KINDS.includes(kind) || !sameSite(u, finalHome) || u.pathname === finalHome.pathname) continue;
      const k = u.toString();
      if (!candidates.has(k)) candidates.set(k, { url: u, kind });
    }
    const order = (k: string) => WANTED_KINDS.indexOf(k);
    const ranked = [...candidates.values()].sort((a, b) => order(a.kind) - order(b.kind));
    let read = 0;
    for (const c of ranked) {
      if (read >= ctx.limits.maxPages - 1 || timeLeft() < 8_000 || !isAllowed(robots, fetcher.userAgent, c.url.pathname)) {
        if (c.kind !== "legal") out.unexplored.push(c.url.toString());
        continue;
      }
      const r = await fetcher.fetch(c.url.toString(), { maxBytes: 1_500_000 });
      if (r.ok && sameSite(new URL(r.finalUrl), finalHome)) {
        readPage(r, ROLE_BY_KIND[c.kind] ?? "other");
        read++;
      } else if (c.kind !== "legal") out.unexplored.push(c.url.toString());
    }
    if (out.unexplored.length > 0) {
      out.limitations.push(snapshotMode
        ? `${out.unexplored.length} page(s) importante(s) repérée(s) mais NON importée(s) : leur contenu est inconnu, l'absence d'information n'y est pas prouvée.`
        : `${out.unexplored.length} page(s) importante(s) non lue(s) (limite de pages, accès refusé ou erreur) : l'absence d'information n'y est pas prouvée.`);
    }

    // --- feuilles de style : couleurs et polices (même client sécurisé, sans pause de politesse) ---
    const homeRef = out.sources.find((s) => s.status === "ok")?.ref;
    const sheetUrls = snapshotMode ? [] : [...new Set(allStyles)].filter((u) => sameSite(new URL(u), finalHome)).slice(0, ctx.limits.maxStylesheets);
    if (snapshotMode && allStyles.length > 0) out.limitations.push("Feuilles de style externes non importées : les couleurs et polices de marque ne sont observées que dans le HTML importé (le reste est inconnu).");
    const sheetColors: Record<string, number> = { ...out.colorCounts };
    const sheetOf: Record<string, string> = {};
    for (const u of sheetUrls) {
      if (timeLeft() < 6_000) break;
      const r = await fetcher.fetch(u, { maxBytes: 400_000, accept: "text/css,*/*;q=0.5", pace: false });
      if (!r.ok || r.status !== 200) continue;
      const css = r.body.toString("utf8");
      const local: Record<string, number> = {};
      countColors(css, local);
      for (const [hex, n] of Object.entries(local)) {
        sheetColors[hex] = (sheetColors[hex] ?? 0) + n;
        sheetOf[hex] ??= u;
      }
      const fonts = new Set<string>(out.fonts);
      countFonts(css, fonts);
      out.fonts = [...fonts];
    }
    out.colorCounts = sheetColors;
    if (homeRef) {
      const top = Object.entries(sheetColors).filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 3);
      for (const [hex, n] of top) {
        out.observations.push({ key: "brand.colors", value: hex, sourceRef: homeRef, evidenceType: "stylesheet", snippet: `Couleur ${hex} utilisée ${n} fois dans ${sheetOf[hex] ?? "le style de la page"}` });
      }
    }
    return out;
  },
};
