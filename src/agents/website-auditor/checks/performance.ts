import type { ResourceEntry, SiteCapture } from "../capture";
import type { CheckOutcome } from "../types";

/**
 * Performance. Les mesures sont prises DEPUIS NOTRE SERVEUR, sans exécuter les scripts du site : elles estiment
 * le poids et le délai réseau, pas l'expérience exacte d'un visiteur en Guinée. Les Core Web Vitals ne sont
 * disponibles que si l'intégration PageSpeed Insights a été activée explicitement.
 */

const kb = (n: number) => Math.round(n / 1024);
const mb = (n: number) => (n / 1_048_576).toFixed(1);

export function performanceChecks(c: SiteCapture): CheckOutcome[] {
  const out: CheckOutcome[] = [];
  const home = c.home;
  if (!home) return out;
  const add = (o: Omit<CheckOutcome, "category">) => out.push({ category: "performance", ...o });
  const res: ResourceEntry[] | null = c.browser.ok ? c.browser.result.resources : null;

  // Temps de réponse du serveur
  const ttfb = home.timings?.ttfbMs ?? null;
  // Mode instantané local : ni délai ni en-têtes de transport n'ont été observés → INCONNU (jamais « pass » ni « fail »)
  if (c.snapshot || ttfb === null) add({ id: "perf.ttfb", weight: 15, status: "unknown" });
  else if (ttfb <= 800) add({ id: "perf.ttfb", weight: 15, status: "pass" });
  else add({ id: "perf.ttfb", weight: 15, status: ttfb <= 1800 ? "partial" : "fail", finding: { severity: ttfb > 1800 ? "major" : "minor", title: "Serveur lent à répondre", confidence: "medium",
    evidence: `Le serveur met ${ttfb} ms à répondre (mesuré depuis notre serveur ; objectif : moins de 800 ms).`, recommendation: "Changer d'hébergement ou activer un cache : un site lent fait fuir les visiteurs." } });

  // Compression du HTML
  const enc = (home.headers["content-encoding"] ?? "").toLowerCase();
  if (c.snapshot) add({ id: "perf.compression", weight: 8, status: "unknown" });
  else if (/gzip|br|deflate/.test(enc) || home.htmlBytes.decoded < 15_000) add({ id: "perf.compression", weight: 8, status: "pass" });
  else add({ id: "perf.compression", weight: 8, status: "fail", finding: { severity: "minor", title: "Page non compressée", confidence: "high",
    evidence: `La page de ${kb(home.htmlBytes.decoded)} Ko est envoyée sans compression (gzip ou brotli).`, recommendation: "Activer la compression sur le serveur : jusqu'à 70 % de données en moins." } });

  // Poids total
  if (!res) {
    for (const [id, weight] of [["perf.page_weight", 20], ["perf.requests", 10], ["perf.heavy_images", 17], ["perf.modern_formats", 5], ["perf.caching", 5]] as const) add({ id, weight, status: "unknown" });
  } else {
    const total = res.reduce((a, r) => a + r.bytes, 0);
    if (total <= 1_572_864) add({ id: "perf.page_weight", weight: 20, status: "pass" });
    else add({ id: "perf.page_weight", weight: 20, status: total <= 3_145_728 ? "partial" : "fail", finding: { severity: total > 3_145_728 ? "major" : "minor", title: "Page trop lourde", confidence: "high",
      evidence: `${mb(total)} Mo téléchargés pour afficher la page d'accueil (${res.length} requêtes). Sur une connexion mobile, c'est long et coûteux en data.`, recommendation: "Compresser les images et retirer les ressources inutiles (objectif : moins de 1,5 Mo)." } });

    if (res.length <= 50) add({ id: "perf.requests", weight: 10, status: "pass" });
    else add({ id: "perf.requests", weight: 10, status: res.length <= 90 ? "partial" : "fail", finding: { severity: "minor", title: "Trop de requêtes", confidence: "high",
      evidence: `${res.length} fichiers sont demandés pour afficher la page.`, recommendation: "Regrouper les fichiers CSS/JS et assembler les petites images." } });

    const images = res.filter((r) => r.type === "image");
    const heavy = images.filter((r) => r.bytes > 400 * 1024);
    const desktop = c.browser.ok ? c.browser.result.viewports.find((v) => v.label === "desktop") : undefined;
    const oversized = (desktop?.images.oversized ?? []).filter((o) => (images.find((r) => r.url === o.src)?.bytes ?? 0) > 150 * 1024);
    const heavyCount = new Set([...heavy.map((h) => h.url), ...oversized.map((o) => o.src)]).size;
    if (heavyCount === 0) add({ id: "perf.heavy_images", weight: 17, status: "pass" });
    else add({ id: "perf.heavy_images", weight: 17, status: heavyCount === 1 ? "partial" : "fail", finding: { severity: heavyCount > 1 ? "major" : "minor", title: "Images trop lourdes", confidence: "high",
      evidence: `${heavyCount} image(s) trop lourdes ou surdimensionnées : ${heavy.slice(0, 2).map((h) => `${h.url.split("/").pop()} (${kb(h.bytes)} Ko)`).join(", ") || "voir rapport"}.`, recommendation: "Redimensionner les images à leur taille d'affichage et utiliser WebP : gain majeur sur mobile." } });

    const raster = images.filter((r) => /jpe?g|png|gif/.test(r.contentType));
    const modern = images.filter((r) => /webp|avif|svg/.test(r.contentType));
    if (raster.length + modern.length < 3) add({ id: "perf.modern_formats", weight: 5, status: "unknown" });
    else if (modern.length / (raster.length + modern.length) >= 0.3) add({ id: "perf.modern_formats", weight: 5, status: "pass" });
    else add({ id: "perf.modern_formats", weight: 5, status: "partial", finding: { severity: "info", title: "Formats d'image anciens", confidence: "medium",
      evidence: `${raster.length} image(s) en JPEG/PNG/GIF, ${modern.length} en format moderne.`, recommendation: "Convertir les photos en WebP ou AVIF." } });

    const assets = res.filter((r) => ["stylesheet", "script", "image", "font"].includes(r.type) && r.status === 200);
    if (assets.length < 4) add({ id: "perf.caching", weight: 5, status: "unknown" });
    else {
      const cached = assets.filter((a) => a.cacheControl !== null && /max-age=([1-9]\d*)|immutable/i.test(a.cacheControl)).length / assets.length;
      if (cached >= 0.6) add({ id: "perf.caching", weight: 5, status: "pass" });
      else add({ id: "perf.caching", weight: 5, status: cached >= 0.3 ? "partial" : "fail", finding: { severity: "minor", title: "Mise en cache insuffisante", confidence: "medium",
        evidence: `${Math.round(cached * 100)} % des fichiers ont une durée de cache.`, recommendation: "Configurer des en-têtes Cache-Control pour que les visiteurs ne retéléchargent pas tout à chaque visite." } });
    }
  }

  // Ressources bloquant l'affichage
  const blockingScripts = home.facts.scripts.filter((s) => s.src !== null && s.inHead && !s.async && !s.defer && !s.module).length;
  const blocking = blockingScripts + Math.max(0, home.facts.stylesheets.length - 3);
  if (blocking <= 1) add({ id: "perf.render_blocking", weight: 12, status: "pass" });
  else add({ id: "perf.render_blocking", weight: 12, status: blocking <= 3 ? "partial" : "fail", finding: { severity: blocking > 3 ? "major" : "minor", title: "Ressources bloquant l'affichage", confidence: "high",
    evidence: `${blockingScripts} script(s) bloquants dans l'en-tête et ${home.facts.stylesheets.length} feuille(s) de style retardent l'apparition de la page.`, recommendation: "Ajouter defer ou async aux scripts et regrouper les feuilles de style." } });

  // Temps de chargement : PageSpeed Insights si activé, sinon estimation réseau
  if (c.psi && c.psi.performanceScore !== null) {
    const s = c.psi.performanceScore;
    if (s >= 90) add({ id: "perf.load_time", weight: 8, status: "pass" });
    else add({ id: "perf.load_time", weight: 8, status: s >= 50 ? "partial" : "fail", finding: { severity: s < 50 ? "major" : "minor", title: "Score PageSpeed Insights faible", confidence: "high",
      evidence: `PageSpeed Insights (mobile) : ${s}/100${c.psi.lcpMs !== null ? ` ; LCP ${(c.psi.lcpMs / 1000).toFixed(1)} s` : ""}${c.psi.cls !== null ? ` ; CLS ${c.psi.cls.toFixed(2)}` : ""}.`, recommendation: "Suivre les recommandations de PageSpeed Insights pour accélérer l'affichage mobile." } });
  } else if (c.browser.ok) {
    const t = c.browser.result.loadMs;
    if (t <= 3000) add({ id: "perf.load_time", weight: 8, status: "pass" });
    else add({ id: "perf.load_time", weight: 8, status: t <= 6000 ? "partial" : "fail", finding: { severity: t > 6000 ? "major" : "minor", title: "Chargement lent", confidence: "low",
      evidence: `Chargement réseau estimé à ${(t / 1000).toFixed(1)} s, sans exécution des scripts du site (estimation depuis notre serveur).`, recommendation: "Alléger la page et accélérer le serveur." } });
  } else add({ id: "perf.load_time", weight: 8, status: "unknown" });

  return out;
}
