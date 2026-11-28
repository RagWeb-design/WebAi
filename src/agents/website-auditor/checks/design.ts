import type { SiteCapture, ViewportMetrics } from "../capture";
import type { CheckOutcome } from "../types";

/**
 * Design et expérience utilisateur. HONNÊTETÉ : la « qualité visuelle » ne se mesure pas par une formule.
 * Ces contrôles sont des INDICATEURS OBJECTIFS (balisage moderne, structure, navigation, contraste, palette,
 * lisibilité, appels à l'action) ; la capture d'écran reste à regarder par un humain avant tout message.
 */

const CTA_RE = /(contact|devis|appel|rappel|r[eé]serv|commander|acheter|whatsapp|rendez-vous|rdv|inscri|essayer|demander|en savoir|d[eé]couvrir|nous [eé]crire|prendre)/i;
const SERVICES_RE = /\b(services?|prestations?|nos activit[eé]s|menu|carte|produits?|offres?|tarifs?|r[eé]alisations|sp[eé]cialit[eé]s|soins|consultations?|formations?|chambres?)\b/i;

const desktop = (c: SiteCapture): ViewportMetrics | null => (c.browser.ok ? (c.browser.result.viewports.find((v) => v.label === "desktop") ?? null) : null);

export function designChecks(c: SiteCapture): CheckOutcome[] {
  const out: CheckOutcome[] = [];
  const home = c.home;
  if (!home) return out;
  const f = home.facts;
  const add = (o: Omit<CheckOutcome, "category">) => out.push({ category: "design", ...o });
  const d = desktop(c);
  const jsApp = f.looksLikeJsApp;

  // Balisage moderne
  const deprecatedTags = Object.entries(f.deprecated).filter(([k]) => !k.startsWith("@"));
  const deprecatedTotal = Object.values(f.deprecated).reduce((a, b) => a + b, 0);
  const layoutTables = f.nestedTableCount > 0 || (f.tableCount >= 3 && f.landmarks.main === 0 && f.landmarks.section === 0);
  const issues: string[] = [];
  if (f.legacyPluginCount > 0) issues.push(`${f.legacyPluginCount} objet(s) Flash/Java obsolètes`);
  if (deprecatedTags.length > 0) issues.push(`balises obsolètes : ${deprecatedTags.map(([k, n]) => `<${k}> ×${n}`).join(", ")}`);
  if (layoutTables) issues.push("mise en page par tableaux imbriqués");
  if (!f.hasDoctype) issues.push("doctype absent (mode de compatibilité)");
  if (deprecatedTotal - deprecatedTags.reduce((a, [, n]) => a + n, 0) >= 5) issues.push("nombreux attributs de présentation obsolètes (bgcolor, align…)");
  if (jsApp) add({ id: "design.modern_markup", weight: 18, status: "unknown" });
  else if (issues.length === 0) add({ id: "design.modern_markup", weight: 18, status: "pass" });
  else {
    const severe = f.legacyPluginCount > 0 || layoutTables || issues.length >= 3;
    add({ id: "design.modern_markup", weight: 18, status: severe ? "fail" : "partial", finding: { severity: severe ? "major" : "minor", title: "Technologie de page obsolète", confidence: "high",
      evidence: issues.join(" ; ") + ".", recommendation: "Refondre la page avec un code moderne (HTML5, CSS adaptatif) : plus rapide, plus lisible, meilleure expérience sur téléphone." } });
  }

  // Structure sémantique
  if (jsApp) add({ id: "design.structure", weight: 10, status: "unknown" });
  else {
    const score = (f.landmarks.header > 0 ? 1 : 0) + (f.landmarks.nav > 0 ? 1 : 0) + (f.landmarks.main > 0 ? 1 : 0) + (f.landmarks.footer > 0 ? 1 : 0);
    const hasHeadings = f.headings.some((h) => h.level === 1) && f.headings.length >= 2;
    if (score >= 3 && hasHeadings) add({ id: "design.structure", weight: 10, status: "pass" });
    else if (score >= 2 || hasHeadings) add({ id: "design.structure", weight: 10, status: "partial", finding: { severity: "minor", title: "Structure de page peu claire", confidence: "medium",
      evidence: `Repères de structure trouvés : ${score}/4 (en-tête, menu, contenu principal, pied de page) ; ${f.headings.length} titre(s).`, recommendation: "Organiser la page en sections claires avec des titres hiérarchisés." } });
    else add({ id: "design.structure", weight: 10, status: "fail", finding: { severity: "major", title: "Hiérarchie de l'information absente", confidence: "medium",
      evidence: "Pas de repères de structure ni de titres : le texte n'est pas organisé.", recommendation: "Structurer le contenu : titre principal, sections, menu, pied de page." } });
  }

  // Navigation
  if (jsApp) add({ id: "design.navigation", weight: 12, status: "unknown" });
  else {
    const navLinks = f.links.filter((l) => l.inNav && l.text !== "");
    const headerish = navLinks.length > 0 ? navLinks.length : f.links.filter((l) => l.text !== "" && l.href !== "#").slice(0, 12).length;
    if (navLinks.length >= 3 && navLinks.length <= 12) add({ id: "design.navigation", weight: 12, status: "pass" });
    else if (navLinks.length > 12 || (navLinks.length === 0 && headerish >= 3)) add({ id: "design.navigation", weight: 12, status: "partial", finding: { severity: "minor", title: "Navigation à clarifier", confidence: "medium",
      evidence: navLinks.length > 12 ? `${navLinks.length} liens dans le menu : trop pour s'y retrouver.` : "Aucun menu de navigation balisé n'a été repéré.", recommendation: "Limiter le menu à 5-7 rubriques claires." } });
    else add({ id: "design.navigation", weight: 12, status: "fail", finding: { severity: "major", title: "Pas de menu de navigation", confidence: "medium",
      evidence: `Seulement ${navLinks.length} lien(s) de menu trouvé(s).`, recommendation: "Ajouter un menu visible vers Services, À propos et Contact." } });
  }

  // Contraste, palette, lisibilité : mesures du navigateur
  if (d && d.contrast.sampled >= 10) {
    const failRatio = d.contrast.failing / d.contrast.sampled;
    if (failRatio <= 0.1) add({ id: "design.contrast", weight: 14, status: "pass" });
    else add({ id: "design.contrast", weight: 14, status: failRatio <= 0.3 ? "partial" : "fail", finding: { severity: failRatio > 0.3 ? "major" : "minor", title: "Textes peu lisibles (contraste)", confidence: "medium",
      evidence: `${d.contrast.failing} texte(s) sur ${d.contrast.sampled} examinés ont un contraste insuffisant (< 4,5:1).`, recommendation: "Foncer le texte ou éclaircir le fond pour atteindre un contraste de 4,5:1." } });
  } else add({ id: "design.contrast", weight: 14, status: "unknown" });

  if (d && d.palette.distinctColors > 0) {
    const n = d.palette.distinctColors;
    if (n <= 8) add({ id: "design.palette", weight: 8, status: "pass" });
    else add({ id: "design.palette", weight: 8, status: n <= 14 ? "partial" : "fail", finding: { severity: "minor", title: "Palette de couleurs dispersée", confidence: "low",
      evidence: `${n} couleurs de texte et de fond distinctes sur la page d'accueil.`, recommendation: "Limiter la charte à 3 ou 4 couleurs cohérentes." } });
  } else add({ id: "design.palette", weight: 8, status: "unknown" });

  if (d && d.text.chars >= 200) {
    if (d.text.medianFontPx >= 15) add({ id: "design.readability", weight: 10, status: "pass" });
    else add({ id: "design.readability", weight: 10, status: d.text.medianFontPx >= 12.5 ? "partial" : "fail", finding: { severity: d.text.medianFontPx >= 12.5 ? "minor" : "major", title: "Texte trop petit", confidence: "medium",
      evidence: `Taille de texte médiane : ${d.text.medianFontPx.toFixed(1)} px sur ordinateur (recommandé : 16 px).`, recommendation: "Porter le texte courant à 16 px et espacer les lignes." } });
  } else add({ id: "design.readability", weight: 10, status: "unknown" });

  // Appels à l'action
  if (jsApp) add({ id: "design.cta", weight: 10, status: "unknown" });
  else {
    const cta = f.buttons.filter((b) => CTA_RE.test(b.text) && (b.tag !== "a" || b.href !== null));
    if (cta.length > 0 || (d?.ctaAboveFold ?? 0) > 0) add({ id: "design.cta", weight: 10, status: "pass" });
    else add({ id: "design.cta", weight: 10, status: "fail", finding: { severity: "major", title: "Aucun appel à l'action clair", confidence: "medium",
      evidence: "Aucun bouton ou lien d'action (contact, devis, réserver, WhatsApp…) n'a été repéré.", recommendation: "Ajouter un bouton visible « Nous contacter » ou « Demander un devis » dès le haut de page." } });
  }

  // Présentation des services
  if (jsApp) add({ id: "design.services", weight: 8, status: "unknown" });
  else if (f.headings.some((h) => SERVICES_RE.test(h.text)) || f.links.some((l) => l.inNav && SERVICES_RE.test(l.text))) add({ id: "design.services", weight: 8, status: "pass" });
  else add({ id: "design.services", weight: 8, status: "partial", finding: { severity: "minor", title: "Services peu mis en avant", confidence: "low",
    evidence: "Aucune section « services / produits / carte » n'est repérable depuis les titres ou le menu.", recommendation: "Dédier une section claire à ce que vous vendez." } });

  // Éléments visuels
  const imgs = f.images.filter((i) => i.src !== "");
  if (jsApp) add({ id: "design.visuals", weight: 5, status: "unknown" });
  else if (imgs.length >= 2) add({ id: "design.visuals", weight: 5, status: "pass" });
  else add({ id: "design.visuals", weight: 5, status: imgs.length === 1 ? "partial" : "fail", finding: { severity: "minor", title: "Peu d'éléments visuels", confidence: "medium",
    evidence: `${imgs.length} image(s) de contenu sur la page d'accueil.`, recommendation: "Ajouter des photos réelles de l'activité, des produits ou de l'équipe." } });

  // Richesse du contenu
  if (jsApp) add({ id: "design.content_depth", weight: 5, status: "unknown", finding: { severity: "info", title: "Page affichée par JavaScript", confidence: "low",
    evidence: "Le HTML reçu est presque vide : le contenu est construit par des scripts, que l'auditeur n'exécute volontairement pas.", recommendation: "Faire relire ce site manuellement : plusieurs critères n'ont pas pu être vérifiés." } });
  else if (f.wordCount >= 150) add({ id: "design.content_depth", weight: 5, status: "pass" });
  else add({ id: "design.content_depth", weight: 5, status: f.wordCount >= 50 ? "partial" : "fail", finding: { severity: "minor", title: "Contenu très court", confidence: "medium",
    evidence: `${f.wordCount} mots sur la page d'accueil.`, recommendation: "Développer la présentation de l'activité (150 mots au minimum)." } });

  return out;
}
