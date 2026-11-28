/** Pages importantes pour l'audit (contact, présentation, services, mentions légales), repérées par leur lien. */
export const KEY_PAGE_PATTERNS: { kind: "contact" | "about" | "services" | "legal" | "privacy"; re: RegExp; priority: number }[] = [
  { kind: "contact", re: /(contact|nous[- ]contacter|nous[- ]joindre)/i, priority: 0 },
  { kind: "about", re: /(a[- ]?propos|qui[- ]sommes|about|notre[- ]histoire|pr[eé]sentation|entreprise)/i, priority: 1 },
  { kind: "services", re: /(services?|prestations?|activit[eé]s|produits?|menu|carte|tarifs?|offres?)/i, priority: 2 },
  { kind: "legal", re: /(mentions?[- ]l[eé]gales?|legal|cgv|cgu|conditions)/i, priority: 3 },
  { kind: "privacy", re: /(confidentialit|privacy|donn[eé]es[- ]personnelles|cookies?)/i, priority: 4 },
];

export function keyPageKind(text: string, href: string): (typeof KEY_PAGE_PATTERNS)[number]["kind"] | null {
  for (const p of KEY_PAGE_PATTERNS) if (p.re.test(text) || p.re.test(href)) return p.kind;
  return null;
}
