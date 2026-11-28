import type { SiteCapture } from "../capture";
import { blocksEntireSite } from "../robots";
import type { CheckOutcome } from "../types";

/**
 * Contrôles SEO TECHNIQUE, fondés uniquement sur ce que le site expose. Aucun positionnement Google n'est
 * affirmé : sans données de recherche réelles, il est impossible de le connaître.
 */
export function seoChecks(c: SiteCapture): CheckOutcome[] {
  const out: CheckOutcome[] = [];
  const home = c.home;
  if (!home) return out;
  const f = home.facts;
  const add = (o: Omit<CheckOutcome, "category">) => out.push({ category: "seo", ...o });

  // Titre
  const title = f.title?.trim() ?? "";
  if (title === "") {
    add({ id: "seo.title", weight: 18, status: "fail", finding: { severity: "major", title: "Balise title absente", confidence: "high",
      evidence: "La page d'accueil n'a pas de balise <title> (ou elle est vide).", recommendation: "Ajouter un titre unique de 30 à 60 caractères avec le métier et la ville." } });
  } else if (title.length < 10 || title.length > 70) {
    add({ id: "seo.title", weight: 18, status: "partial", finding: { severity: "minor", title: "Titre de page à ajuster", confidence: "high",
      evidence: `Le titre « ${title.slice(0, 80)} » fait ${title.length} caractères (idéal : 10 à 70).`, recommendation: "Rédiger un titre clair, de 30 à 60 caractères." } });
  } else add({ id: "seo.title", weight: 18, status: "pass" });

  // Meta description
  const desc = f.metaDescription?.trim() ?? "";
  if (desc === "") {
    add({ id: "seo.meta_description", weight: 14, status: "fail", finding: { severity: "major", title: "Meta description absente", confidence: "high",
      evidence: "Aucune balise meta description sur la page d'accueil.", recommendation: "Ajouter une description de 70 à 160 caractères qui donne envie de cliquer." } });
  } else if (desc.length < 50 || desc.length > 170) {
    add({ id: "seo.meta_description", weight: 14, status: "partial", finding: { severity: "minor", title: "Meta description à ajuster", confidence: "high",
      evidence: `La description fait ${desc.length} caractères (idéal : 50 à 170).`, recommendation: "Réécrire la description entre 70 et 160 caractères." } });
  } else add({ id: "seo.meta_description", weight: 14, status: "pass" });

  // H1 : une page rendue uniquement par JavaScript n'expose pas ses titres, on ne conclut pas
  const h1 = f.headings.filter((h) => h.level === 1);
  if (f.looksLikeJsApp && f.headings.length === 0) {
    add({ id: "seo.h1", weight: 12, status: "unknown", finding: { severity: "info", title: "Titres non vérifiables", confidence: "low",
      evidence: "Le contenu semble généré par JavaScript : les titres n'apparaissent pas dans le HTML reçu.", recommendation: "Vérifier manuellement que les moteurs de recherche voient bien le contenu." } });
  } else if (h1.length === 0) {
    add({ id: "seo.h1", weight: 12, status: "fail", finding: { severity: "major", title: "Aucun titre principal (H1)", confidence: "high",
      evidence: "La page n'a pas de balise <h1>.", recommendation: "Ajouter un unique H1 qui décrit l'activité de l'entreprise." } });
  } else if (h1.length > 1) {
    add({ id: "seo.h1", weight: 12, status: "partial", finding: { severity: "minor", title: "Plusieurs titres principaux (H1)", confidence: "high",
      evidence: `${h1.length} balises <h1> ont été trouvées.`, recommendation: "Garder un seul H1 par page et utiliser H2/H3 pour le reste." } });
  } else add({ id: "seo.h1", weight: 12, status: "pass" });

  // Hiérarchie des titres
  if (f.headings.length === 0) add({ id: "seo.heading_structure", weight: 6, status: "unknown" });
  else {
    let skips = 0;
    for (let i = 1; i < f.headings.length; i++) if (f.headings[i]!.level - f.headings[i - 1]!.level > 1) skips++;
    if (skips === 0 && (f.headings.some((h) => h.level === 2) || f.wordCount < 120)) add({ id: "seo.heading_structure", weight: 6, status: "pass" });
    else add({ id: "seo.heading_structure", weight: 6, status: "partial", finding: { severity: "minor", title: "Hiérarchie des titres incomplète", confidence: "medium",
      evidence: skips > 0 ? `${skips} saut(s) de niveau (ex. H1 puis H3).` : "Aucun sous-titre H2 pour structurer un contenu long.", recommendation: "Structurer le texte avec des H2 puis des H3, sans sauter de niveau." } });
  }

  // Attributs ALT (alt="" = image décorative : accepté)
  const informative = f.images.filter((i) => i.src !== "");
  if (informative.length === 0) add({ id: "seo.image_alt", weight: 12, status: "unknown" });
  else {
    const missing = informative.filter((i) => i.alt === null).length;
    const ratio = missing / informative.length;
    if (ratio <= 0.1) add({ id: "seo.image_alt", weight: 12, status: "pass" });
    else add({ id: "seo.image_alt", weight: 12, status: ratio <= 0.5 ? "partial" : "fail", finding: { severity: ratio > 0.5 ? "major" : "minor", title: "Images sans texte alternatif", confidence: "high",
      evidence: `${missing} image(s) sur ${informative.length} n'ont pas d'attribut alt.`, recommendation: "Décrire chaque image utile avec un attribut alt (accessibilité et référencement)." } });
  }

  // Canonical
  if (f.canonical === null) add({ id: "seo.canonical", weight: 5, status: "fail", finding: { severity: "minor", title: "Balise canonical absente", confidence: "high",
    evidence: "Aucune URL canonique déclarée.", recommendation: "Déclarer l'URL canonique pour éviter les doublons (avec/sans www, http/https)." } });
  else {
    let sameHost = true;
    try {
      sameHost = new URL(f.canonical, home.finalUrl).hostname.replace(/^www\./, "") === new URL(home.finalUrl).hostname.replace(/^www\./, "");
    } catch { sameHost = false; }
    add({ id: "seo.canonical", weight: 5, status: sameHost ? "pass" : "partial", ...(sameHost ? {} : { finding: { severity: "minor" as const, title: "Canonical vers un autre domaine", confidence: "medium" as const,
      evidence: `La canonical pointe vers ${f.canonical}.`, recommendation: "Vérifier que l'URL canonique désigne bien ce site." } }) });
  }

  // robots.txt
  if (!c.robots.fetched) add({ id: "seo.robots_txt", weight: 6, status: "unknown" });
  else if (!c.robots.policy.present) add({ id: "seo.robots_txt", weight: 6, status: "partial", finding: { severity: "info", title: "Pas de fichier robots.txt", confidence: "high",
    evidence: "Le site ne publie pas de robots.txt (les robots peuvent tout explorer).", recommendation: "Publier un robots.txt qui référence le sitemap." } });
  else add({ id: "seo.robots_txt", weight: 6, status: "pass" });

  // sitemap
  if (!c.sitemap.checked || c.sitemap.exists === null) add({ id: "seo.sitemap", weight: 6, status: "unknown" });
  else if (c.sitemap.exists) add({ id: "seo.sitemap", weight: 6, status: "pass" });
  else add({ id: "seo.sitemap", weight: 6, status: "partial", finding: { severity: "minor", title: "Sitemap.xml introuvable", confidence: "medium",
    evidence: "Aucun sitemap n'a été trouvé à l'emplacement habituel ni dans robots.txt.", recommendation: "Générer un sitemap.xml et le déclarer dans robots.txt." } });

  // Indexabilité apparente
  const noindexMeta = /noindex/i.test(f.metaRobots ?? "");
  const noindexHeader = /noindex/i.test(home.headers["x-robots-tag"] ?? "");
  const blocked = blocksEntireSite(c.robots.policy);
  if (noindexMeta || noindexHeader || blocked) {
    add({ id: "seo.indexability", weight: 11, status: "fail", finding: { severity: "critical", title: "Site apparemment non indexable", confidence: "high",
      evidence: noindexMeta ? "Une balise meta robots contient « noindex »." : noindexHeader ? "L'en-tête X-Robots-Tag contient « noindex »." : "robots.txt interdit l'exploration de tout le site.",
      recommendation: "Retirer l'interdiction d'indexation si le site doit apparaître dans les moteurs de recherche." } });
  } else add({ id: "seo.indexability", weight: 11, status: "pass" });

  // Liens cassés
  if (c.linkCheck.checked === 0) add({ id: "seo.broken_links", weight: 7, status: "unknown" });
  else {
    const ratio = c.linkCheck.broken.length / c.linkCheck.checked;
    if (c.linkCheck.broken.length === 0) add({ id: "seo.broken_links", weight: 7, status: "pass" });
    else add({ id: "seo.broken_links", weight: 7, status: ratio <= 0.1 ? "partial" : "fail", finding: { severity: ratio > 0.1 ? "major" : "minor", title: "Liens internes cassés", confidence: "high",
      evidence: `${c.linkCheck.broken.length} lien(s) sur ${c.linkCheck.checked} vérifiés : ${c.linkCheck.broken.slice(0, 3).map((b) => b.url).join(", ")}.`, recommendation: "Corriger ou supprimer les liens qui mènent à des erreurs." } });
  }

  // Langue
  if (f.lang === null) add({ id: "seo.lang", weight: 3, status: "fail", finding: { severity: "minor", title: "Langue de la page non déclarée", confidence: "high",
    evidence: "L'attribut lang est absent de la balise <html>.", recommendation: "Ajouter lang=\"fr\" sur la balise <html>." } });
  else add({ id: "seo.lang", weight: 3, status: "pass" });

  return out;
}
