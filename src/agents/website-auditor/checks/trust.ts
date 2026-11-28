import type { CrawledPage, SiteCapture } from "../capture";
import { normalizePhone } from "../../prospector/normalize";
import type { CheckOutcome, Confidence, Finding } from "../types";

/**
 * Confiance et informations commerciales.
 *
 * Règle centrale : l'ABSENCE d'une information n'est une preuve de défaut que si elle a pu être vérifiée.
 * Page rendue par JavaScript, pages importantes non explorées (limite, robots.txt) : le contrôle est « unknown »,
 * donc exclu du calcul, au lieu d'être transformé en mauvaise note.
 */

const PHONE_RE = /(?:(?:\+|00)\s?\d{2,3}[\s.\-]?)?\(?\d{2,3}\)?(?:[\s.\-]?\d{2,3}){3,4}/g;
const GN_LOCAL_RE = /\b6\d{2}[\s.\-]?\d{2}[\s.\-]?\d{2}[\s.\-]?\d{2}\b/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]{2,}/;
const ADDRESS_RE = /\b(rue|avenue|av\.|boulevard|bd\.?|route|quartier|commune|carrefour|immeuble|b\.?p\.?\s?\d|derri[eè]re|pr[eè]s (?:de|du)|face (?:à|au)|km\s?\d)\b/i;
const SERVICES_RE = /\b(services?|prestations?|nos activit[eé]s|activit[eé]s|menu|carte|produits?|offres?|tarifs?|r[eé]alisations|sp[eé]cialit[eé]s|soins|consultations?|formations?|cat[eé]gories|boutique|chambres?|solutions)\b/i;
const ABOUT_RE = /(à propos|a propos|qui sommes[- ]nous|notre histoire|notre entreprise|pr[eé]sentation|about|l'entreprise|notre [eé]quipe)/i;
const LEGAL_RE = /(mentions?\s+l[eé]gales?|legal notice|\bcgv\b|\bcgu\b|conditions g[eé]n[eé]rales|conditions d'utilisation)/i;
const PRIVACY_RE = /(confidentialit[eé]|donn[eé]es personnelles|privacy|cookies?|rgpd)/i;
const TESTIMONIAL_RE = /(t[eé]moignages?|avis (?:de nos )?clients?|ils nous (?:font|ont fait) confiance|testimonials?|reviews?|clients satisfaits|ce que disent)/i;

const pagesOf = (c: SiteCapture): CrawledPage[] => (c.home ? [c.home, ...c.pages] : []);

export function extractPhones(text: string): string[] {
  const found = new Set<string>();
  for (const m of [...(text.match(PHONE_RE) ?? []), ...(text.match(GN_LOCAL_RE) ?? [])]) {
    const n = normalizePhone(m.trim());
    if (n) found.add(n);
  }
  return [...found];
}

export function trustChecks(c: SiteCapture): CheckOutcome[] {
  const out: CheckOutcome[] = [];
  const home = c.home;
  if (!home) return out;
  const pages = pagesOf(c);
  const allText = pages.map((p) => p.facts.text).join(" \n ");
  const allLinks = pages.flatMap((p) => p.facts.links);
  const jsApp = home.facts.looksLikeJsApp;
  // Vérifiable = contenu lisible dans le HTML ET aucune page de contact/à propos laissée de côté
  const contentVerifiable = !jsApp && home.facts.wordCount >= 30;
  const keyPagesComplete = c.unexploredKeyPages.length === 0;
  const add = (o: Omit<CheckOutcome, "category">) => out.push({ category: "trust", ...o });
  const absent = (id: string, weight: number, verifiable: boolean, severity: Finding["severity"], title: string, evidence: string, recommendation: string, confidence: Confidence = "medium") =>
    add(verifiable ? { id, weight, status: "fail", finding: { severity, title, evidence, recommendation, confidence } } : { id, weight, status: "unknown" });

  // HTTPS
  if (c.detection.https === null) add({ id: "trust.https", weight: 14, status: "unknown" });
  else if (c.detection.https) add({ id: "trust.https", weight: 14, status: "pass" });
  else add({ id: "trust.https", weight: 14, status: "fail", finding: { severity: "critical", title: "Site non sécurisé (HTTP)", confidence: "high",
    evidence: `La page d'accueil est servie en clair (${c.detection.finalUrl ?? c.detection.url}). Les navigateurs affichent « Non sécurisé ».`, recommendation: "Installer un certificat HTTPS et rediriger tout le trafic HTTP vers HTTPS." } });

  // Téléphone
  const phones = extractPhones(allText + " " + pages.flatMap((p) => p.facts.telLinks).join(" "));
  const telNormalized = pages.flatMap((p) => p.facts.telLinks.map((t) => normalizePhone(decodeURIComponent(t))).filter((x): x is string => x !== null));
  const allPhones = [...new Set([...phones, ...telNormalized])];
  if (allPhones.length > 0) add({ id: "trust.phone", weight: 16, status: "pass" });
  else absent("trust.phone", 16, contentVerifiable && keyPagesComplete, "major", "Aucun numéro de téléphone visible",
    "Aucun numéro de téléphone n'a été trouvé sur les pages analysées.", "Afficher le numéro en haut de page, cliquable sur mobile (lien tel:).");

  // Adresse
  const hasPostal = pages.some((p) => p.facts.structuredDataTypes.some((t) => /PostalAddress|LocalBusiness|Organization/i.test(t)) || p.facts.hasAddressElement);
  if (hasPostal || ADDRESS_RE.test(allText)) add({ id: "trust.address", weight: 12, status: "pass" });
  else absent("trust.address", 12, contentVerifiable && keyPagesComplete, "major", "Aucune adresse visible",
    "Aucune adresse physique n'a été repérée sur les pages analysées.", "Indiquer l'adresse complète et un plan d'accès (confiance des clients locaux).");

  // Moyen de contact : e-mail, formulaire, WhatsApp ou téléphone
  const whatsapp = allLinks.some((l) => /(wa\.me|api\.whatsapp\.com|whatsapp:\/\/|web\.whatsapp\.com)/i.test(l.href));
  const email = pages.some((p) => p.facts.mailtoLinks.length > 0) || EMAIL_RE.test(allText);
  const contactForm = pages.some((p) => p.facts.forms.some((f) => f.hasTextarea || f.inputTypes.includes("email") || f.inputTypes.includes("tel")));
  if (email || contactForm || whatsapp || allPhones.length > 0) add({ id: "trust.contact_method", weight: 10, status: "pass" });
  else absent("trust.contact_method", 10, contentVerifiable && keyPagesComplete, "major", "Aucun moyen de contact",
    "Ni e-mail, ni formulaire, ni WhatsApp, ni téléphone n'ont été trouvés.", "Proposer au moins un formulaire de contact et un bouton WhatsApp.");

  // Formulaire (information pour le rapport, intégré au contrôle ci-dessus)
  // WhatsApp (optionnel : une absence est un simple conseil)
  if (whatsapp) add({ id: "trust.whatsapp", weight: 8, status: "pass" });
  else if (contentVerifiable && keyPagesComplete) add({ id: "trust.whatsapp", weight: 8, status: "partial", finding: { severity: "minor", title: "Pas de bouton WhatsApp", confidence: "medium",
    evidence: "Aucun lien WhatsApp (wa.me) n'a été trouvé.", recommendation: "Ajouter un bouton WhatsApp : c'est le canal de contact le plus utilisé par les clients locaux." } });
  else add({ id: "trust.whatsapp", weight: 8, status: "unknown" });

  // Présentation de l'entreprise
  const aboutHeading = pages.some((p) => p.facts.headings.some((h) => ABOUT_RE.test(h.text))) || allLinks.some((l) => ABOUT_RE.test(l.text));
  if (aboutHeading || home.facts.wordCount >= 150) add({ id: "trust.presentation", weight: 10, status: "pass" });
  else absent("trust.presentation", 10, contentVerifiable && keyPagesComplete, "minor", "Entreprise peu présentée",
    "Aucune section de présentation de l'entreprise n'a été repérée.", "Ajouter une page « À propos » : qui vous êtes, depuis quand, votre zone d'intervention.");

  // Services
  const servicesSeen = pages.some((p) => p.facts.headings.some((h) => SERVICES_RE.test(h.text))) || allLinks.some((l) => (l.inNav || l.inFooter) && SERVICES_RE.test(l.text));
  if (servicesSeen) add({ id: "trust.services", weight: 10, status: "pass" });
  else absent("trust.services", 10, contentVerifiable && keyPagesComplete, "major", "Services peu visibles",
    "Aucune rubrique de services, de produits ou de carte n'a été repérée.", "Présenter clairement ce que vous proposez, avec des titres et des listes.");

  // Mentions légales et confidentialité : leurs liens se trouvent normalement sur la page d'accueil (pied de page)
  const legal = allLinks.some((l) => LEGAL_RE.test(l.text) || LEGAL_RE.test(l.href));
  if (legal) add({ id: "trust.legal", weight: 7, status: "pass" });
  else absent("trust.legal", 7, contentVerifiable, "minor", "Mentions légales introuvables",
    "Aucun lien vers des mentions légales ou des conditions générales.", "Ajouter une page de mentions légales (identité de l'entreprise, contact).");
  const privacy = allLinks.some((l) => PRIVACY_RE.test(l.text) || PRIVACY_RE.test(l.href));
  if (privacy) add({ id: "trust.privacy", weight: 4, status: "pass" });
  else absent("trust.privacy", 4, contentVerifiable, "minor", "Politique de confidentialité introuvable",
    "Aucun lien vers une politique de confidentialité.", "Ajouter une politique de confidentialité, surtout si un formulaire collecte des données.", "low");

  // Témoignages et éléments de réassurance : souvent sur une page non explorée
  if (TESTIMONIAL_RE.test(allText) || pages.some((p) => p.facts.headings.some((h) => TESTIMONIAL_RE.test(h.text)))) add({ id: "trust.testimonials", weight: 5, status: "pass" });
  else absent("trust.testimonials", 5, contentVerifiable && keyPagesComplete && pages.length >= 2, "minor", "Pas de témoignages visibles",
    "Aucun témoignage ni avis client n'a été repéré sur les pages analysées.", "Afficher 2 à 3 avis de clients réels pour rassurer les visiteurs.", "low");

  // Cohérence avec les données déjà connues du prospect : seulement si les deux existent
  if (c.subject.phoneE164 && allPhones.length > 0) {
    if (allPhones.includes(c.subject.phoneE164)) add({ id: "trust.consistency", weight: 4, status: "pass" });
    else add({ id: "trust.consistency", weight: 4, status: "partial", finding: { severity: "info", title: "Numéro du site différent de la fiche publique", confidence: "medium",
      evidence: "Le téléphone affiché sur le site ne correspond pas à celui de la fiche publique de l'entreprise.", recommendation: "Vérifier lequel est à jour avant de contacter l'entreprise." } });
  } else add({ id: "trust.consistency", weight: 4, status: "unknown" });

  return out;
}
