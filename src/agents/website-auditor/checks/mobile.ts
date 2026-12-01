import type { SiteCapture, ViewportMetrics } from "../capture";
import type { CheckOutcome } from "../types";

/** Adaptation aux téléphones. Les mesures de mise en page viennent du navigateur (capture réelle du rendu). */

const mobileViewport = (c: SiteCapture): ViewportMetrics | null => (c.browser.ok ? (c.browser.result.viewports.find((v) => v.label === "mobile") ?? null) : null);

export function mobileChecks(c: SiteCapture): CheckOutcome[] {
  const out: CheckOutcome[] = [];
  const home = c.home;
  if (!home) return out;
  const f = home.facts;
  const m = mobileViewport(c);
  const add = (o: Omit<CheckOutcome, "category">) => out.push({ category: "mobile", ...o });

  // Balise viewport
  if (f.viewport === null) add({ id: "mobile.viewport", weight: 20, status: "fail", finding: { severity: "critical", title: "Balise viewport absente", confidence: "high",
    evidence: "Sans balise meta viewport, les téléphones affichent la page en version bureau, réduite et illisible.", recommendation: "Ajouter <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"> et adapter la mise en page." } });
  else if (!/width\s*=\s*device-width/i.test(f.viewport)) add({ id: "mobile.viewport", weight: 20, status: "partial", finding: { severity: "minor", title: "Viewport mal configuré", confidence: "high",
    evidence: `Valeur actuelle : « ${f.viewport} ».`, recommendation: "Utiliser width=device-width, initial-scale=1." } });
  else add({ id: "mobile.viewport", weight: 20, status: "pass" });

  // Débordement horizontal
  if (!m) add({ id: "mobile.no_overflow", weight: 25, status: "unknown" });
  else if (!m.horizontalOverflow) add({ id: "mobile.no_overflow", weight: 25, status: "pass" });
  else add({ id: "mobile.no_overflow", weight: 25, status: "fail", finding: { severity: "major", title: "Défilement horizontal sur mobile", confidence: "high",
    evidence: `À 375 px de large, la page mesure ${m.scrollWidth} px (${m.overflowingElements} élément(s) dépassent). Le visiteur doit faire glisser la page latéralement.`, recommendation: "Remplacer les largeurs fixes par des largeurs relatives (max-width: 100%) et un menu adapté." } });

  // Lisibilité du texte
  if (!m || m.text.chars < 150) add({ id: "mobile.text", weight: 15, status: "unknown" });
  else {
    const smallRatio = m.text.smallChars / m.text.chars;
    if (smallRatio <= 0.1) add({ id: "mobile.text", weight: 15, status: "pass" });
    else add({ id: "mobile.text", weight: 15, status: smallRatio <= 0.4 ? "partial" : "fail", finding: { severity: smallRatio > 0.4 ? "major" : "minor", title: "Texte trop petit sur mobile", confidence: "medium",
      evidence: `${Math.round(smallRatio * 100)} % du texte est affiché sous 14 px sur un écran de 375 px.`, recommendation: "Utiliser au moins 16 px pour le texte courant sur mobile." } });
  }

  // Zones tactiles
  if (!m || m.interactive.total < 3) add({ id: "mobile.tap_targets", weight: 15, status: "unknown" });
  else {
    const smallRatio = m.interactive.small / m.interactive.total;
    if (smallRatio <= 0.15) add({ id: "mobile.tap_targets", weight: 15, status: "pass" });
    else add({ id: "mobile.tap_targets", weight: 15, status: smallRatio <= 0.4 ? "partial" : "fail", finding: { severity: smallRatio > 0.4 ? "major" : "minor", title: "Boutons et liens trop petits au doigt", confidence: "medium",
      evidence: `${m.interactive.small} élément(s) cliquables sur ${m.interactive.total} font moins de 32 px de côté.`, recommendation: "Agrandir les zones cliquables (minimum 44 × 44 px) et les espacer." } });
  }

  // Images adaptées
  if (!m || m.images.total === 0) add({ id: "mobile.images", weight: 10, status: "unknown" });
  else if (m.images.widerThanViewport === 0) add({ id: "mobile.images", weight: 10, status: "pass" });
  else add({ id: "mobile.images", weight: 10, status: "fail", finding: { severity: "major", title: "Images plus larges que l'écran", confidence: "high",
    evidence: `${m.images.widerThanViewport} image(s) dépassent la largeur d'un écran de téléphone.`, recommendation: "Appliquer max-width: 100% et height: auto aux images, avec des tailles adaptées (srcset)." } });

  // Navigation mobile
  if (!m) add({ id: "mobile.navigation", weight: 10, status: "unknown" });
  else if (m.nav.menuToggle || (m.nav.visibleLinks >= 2 && m.nav.visibleLinks <= 6) || m.nav.hasNavElement) add({ id: "mobile.navigation", weight: 10, status: "pass" });
  else add({ id: "mobile.navigation", weight: 10, status: "partial", finding: { severity: "minor", title: "Menu mobile peu identifiable", confidence: "low",
    evidence: "Ni bouton de menu (hamburger) ni liste de liens compacte n'ont été détectés à 375 px.", recommendation: "Proposer un menu adapté au mobile, simple et accessible au pouce." } });

  // Interface responsive : règles @media dans les feuilles de style lisibles
  if (c.stylesheets.checked === 0 && f.inlineStyleBlocks.length === 0) add({ id: "mobile.responsive_css", weight: 5, status: "unknown" });
  else if (c.stylesheets.mediaQueries > 0) add({ id: "mobile.responsive_css", weight: 5, status: "pass" });
  // Instantané local : les feuilles de style externes ne sont pas importées → l'absence de règles @media n'y est PAS prouvée
  else if (c.snapshot && f.stylesheets.length > 0) add({ id: "mobile.responsive_css", weight: 5, status: "unknown" });
  else add({ id: "mobile.responsive_css", weight: 5, status: "partial", finding: { severity: "minor", title: "Aucune règle responsive détectée", confidence: "low",
    evidence: `${c.stylesheets.checked} feuille(s) de style lue(s) : aucune règle @media de largeur.`, recommendation: "Ajouter des règles @media pour adapter la mise en page aux petits écrans." } });

  return out;
}
