import { CLAIMS, OPT_OUT } from "./claims";

/** Valeurs insérées dans les modèles. Tout ce qui est affirmé sur le prospect vient de `observation` et `offers`, établis et sourcés en amont. */
export interface Slots {
  name: string;
  city: string | null;
  agency: string;
  sender: string;
  /** Constats vérifiés, déjà formulés (une phrase chacun, sans point final). */
  observation: string[];
  /** Domaine du site observé, si les constats portent sur ce site. */
  site: string | null;
  /** Offres CONFIRMÉES (noms seulement : jamais de prix). */
  offers: string[];
  demo: "none" | "available" | "exportable";
  /** Date (jj/mm) du dernier message réellement envoyé, pour une relance. */
  priorSentDate: string | null;
}

export const optOut = (channel: "sms" | "other") => (channel === "sms" ? OPT_OUT.sms : OPT_OUT.default);

export const signature = (s: Slots) => `${s.sender}, ${s.agency}`;

/** Introduction des constats : honnête sur ce qui a été consulté. */
export function observationLead(s: Slots): string | null {
  if (s.observation.length === 0) return null;
  return s.site ? `En consultant votre site (${s.site}), j'ai relevé` : `En consultant les informations publiques de votre entreprise, j'ai relevé`;
}

export function observationBlock(s: Slots, style: "inline" | "list"): string | null {
  const lead = observationLead(s);
  if (!lead) return null;
  if (s.observation.length === 1 || style === "inline") return `${lead} : ${s.observation.join(" ; ")}.`;
  return `${lead} :\n${s.observation.map((o) => `- ${o}`).join("\n")}`;
}

export const solutionLine = (kind: "short" | "full"): string =>
  kind === "short"
    ? "Nous créons des sites web simples et professionnels pour les entreprises locales."
    : "Nous concevons des sites web professionnels pour les entreprises locales : clairs, adaptés au téléphone, avec vos coordonnées bien visibles. Un site de ce type peut faciliter la prise de contact avec vos clients.";

export function demoLine(s: Slots, style: "short" | "full"): string {
  if (s.demo === "none") return style === "short" ? "Si cela vous intéresse, je peux vous préparer une démonstration." : `Si cela vous intéresse, je peux vous préparer une démonstration pour ${s.name}. ${CLAIMS.no_commitment}`;
  const base = style === "short" ? "J'ai préparé une démonstration de ce que pourrait être votre site." : `J'ai préparé une démonstration de ce que pourrait être le site de ${s.name}, à partir d'informations publiques. Elle est présentée comme une proposition non officielle, que vous n'avez pas encore approuvée.`;
  return s.demo === "exportable" ? `${base} Je peux vous l'envoyer ou vous la montrer lors d'un échange.` : `${base} Je peux vous la présenter.`;
}

export const offersLine = (s: Slots): string | null => (s.offers.length === 0 ? null : `J'ai noté votre offre (${s.offers.join(", ")}) dans vos informations publiques.`);
