import type { Finding } from "./types";

/**
 * Faits racines : plusieurs constats peuvent n'être que les CONSÉQUENCES d'un même fait.
 * Exemple : une page de 25 mots sans titre ni menu déclenche « pas de H1 », « pas de menu », « structure absente »,
 * « aucun appel à l'action » : c'est UN problème (page quasi vide), pas quatre.
 *
 * Règles :
 *  - aucun constat n'est supprimé ni modifié : le rapport garde le détail de chacun ;
 *  - un constat dérivé reçoit seulement `rootId` (identifiant du constat principal) ;
 *  - la priorité commerciale et les seuils de classification comptent un fait racine et ses dérivés pour UN problème ;
 *  - un problème indépendant (balise title, méta-description, HTTPS…) n'est jamais regroupé.
 */

/** Constat principal « contenu très court » : il existe dès que la page a moins de 150 mots. */
export const THIN_PAGE_ROOT = "design.content_depth";
/** En dessous, la page est quasi vide (le contrôle de contenu la juge déjà « non conforme »). */
export const THIN_PAGE_WORDS = 50;
/** À partir de ce nombre de problèmes graves DISTINCTS, aucun verdict positif (GOOD, EXCELLENT) n'est attribué. */
export const MAX_DISTINCT_SERIOUS_FOR_POSITIVE = 3;

/** Constats qui résultent de l'absence de contenu : sans texte, il n'y a ni titre, ni menu, ni bouton, ni coordonnées à trouver. */
const THIN_PAGE_MEMBERS: ReadonlySet<string> = new Set([
  "design.navigation", "design.structure", "design.cta", "design.visuals", "design.services",
  "seo.h1", "seo.heading_structure",
  "trust.phone", "trust.address", "trust.contact_method", "trust.services", "trust.presentation",
]);

/** « Aucun moyen de contact » contient « aucun téléphone » : le second n'est qu'un cas particulier du premier. */
const CONTAINED_IN: Readonly<Record<string, string>> = { "trust.phone": "trust.contact_method" };

const isSerious = (f: Pick<Finding, "severity">) => f.severity === "critical" || f.severity === "major";

/** Renvoie une copie des constats où les constats dérivés portent `rootId`. Fonction pure : l'entrée n'est pas modifiée. */
export function linkRootFindings(findings: readonly Finding[], wordCount: number | null): Finding[] {
  const present = new Set(findings.map((f) => f.id));
  const thinActive = wordCount !== null && wordCount < THIN_PAGE_WORDS && findings.some((f) => f.id === THIN_PAGE_ROOT && f.severity !== "info");
  const parentOf = (id: string): string | null => {
    if (thinActive && THIN_PAGE_MEMBERS.has(id)) return THIN_PAGE_ROOT;
    const contained = CONTAINED_IN[id];
    return contained !== undefined && present.has(contained) ? contained : null;
  };
  const rootOf = (id: string): string | null => {
    let current = id;
    for (let hops = 0; hops < 5; hops++) {
      const parent = parentOf(current);
      if (parent === null) return current === id ? null : current;
      current = parent;
    }
    return current === id ? null : current;
  };
  return findings.map((f) => {
    const root = rootOf(f.id);
    return root === null || root === f.id ? { ...f } : { ...f, rootId: root };
  });
}

/** Nombre de problèmes graves (critiques ou majeurs) DISTINCTS : un fait racine et ses dérivés comptent pour un. */
export function countDistinctSerious(findings: readonly Finding[]): number {
  const roots = new Set(findings.flatMap((f) => (f.rootId ? [f.rootId] : [])));
  const keys = new Set<string>();
  findings.forEach((f, i) => {
    if (!isSerious(f)) return;
    // sans lien, chaque constat compte à part (même si deux constats portaient le même identifiant)
    keys.add(f.rootId ?? (roots.has(f.id) ? f.id : `own:${i}`));
  });
  return keys.size;
}

/**
 * Raison pour laquelle un verdict positif (GOOD, EXCELLENT) ne peut pas être attribué, ou null.
 *  - page quasi vide : moins de 50 mots ET au moins deux constats graves qui en découlent. Une page courte mais bien
 *    construite (titre, menu, appel à l'action présents) n'est pas concernée ;
 *  - trop de problèmes graves distincts (3 ou plus).
 */
export function positiveVerdictBlock(findings: readonly Finding[], wordCount: number | null): string | null {
  if (wordCount !== null && wordCount < THIN_PAGE_WORDS) {
    const derived = findings.filter((f) => f.rootId === THIN_PAGE_ROOT && isSerious(f)).length;
    if (derived >= 2) return `Page quasi vide (${wordCount} mot(s), ${derived} constats graves qui en découlent) : verdict positif non attribué.`;
  }
  const distinct = countDistinctSerious(findings);
  if (distinct >= MAX_DISTINCT_SERIOUS_FOR_POSITIVE) return `${distinct} problèmes distincts majeurs ou critiques : verdict positif non attribué.`;
  return null;
}
