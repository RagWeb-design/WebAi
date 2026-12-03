import { CLAIMS } from "./claims";
import { demoLine, observationBlock, offersLine, optOut, signature, solutionLine, type Slots } from "./fragments";
import type { ChannelTemplates } from "./index";

const para = (...p: (string | null)[]) => p.filter((x): x is string => !!x).join("\n\n");
const first = (s: Slots, n: number): Slots => ({ ...s, observation: s.observation.slice(0, n) });

/** « Message commercial personnalisé » : texte libre et complet (courrier, message privé sur un réseau, présentation en main propre). L'humain choisit le support. */
export const custom: ChannelTemplates = {
  first_approach: {
    detailed: {
      body: (s) => para(`Bonjour,\n\nJe m'appelle ${s.sender} et je représente ${s.agency}. Nous créons des sites web pour les entreprises locales. Je m'adresse à l'équipe de ${s.name}${s.city ? ` (${s.city})` : ""}.`, observationBlock(first(s, 3), "list"), offersLine(s), solutionLine("full"), `${CLAIMS.public_sources} ${CLAIMS.nothing_published}`, demoLine(s, "full"), `${CLAIMS.no_commitment} ${CLAIMS.no_advance} ${CLAIMS.ownership}`, CLAIMS.conditions_on_request, "Puis-je vous présenter cette démonstration ? Une simple réponse suffit.", optOut("other"), `Cordialement,\n${signature(s)}`),
    },
  },
  demo_presentation: {
    detailed: {
      body: (s) => para(`Bonjour,\n\nJe vous écris au sujet de la démonstration de site que j'ai préparée pour ${s.name}.`, demoLine(s, "full"), `${CLAIMS.public_sources} ${CLAIMS.nothing_published} ${CLAIMS.no_commitment}`, "Puis-je vous la présenter ?", optOut("other"), `Cordialement,\n${signature(s)}`),
    },
  },
  follow_up: {
    professional: {
      body: (s) => para("Bonjour,", `Je me permets de revenir vers vous, pour ${s.name}, suite à mon message du ${s.priorSentDate}.`, observationBlock(first(s, 1), "inline"), demoLine(s, "full"), "Si ce n'est pas le moment, aucun souci : n'hésitez pas à me le dire.", optOut("other"), `Cordialement,\n${signature(s)}`),
    },
  },
  info_reply: {
    detailed: {
      body: (s) => para("Bonjour,", `Merci pour votre message au sujet de la proposition pour ${s.name}.`, `Voici comment cela se passe :\n1. Je vous présente une démonstration. ${CLAIMS.no_commitment}\n2. Si elle vous plaît, vous me donnez votre accord. ${CLAIMS.no_advance}\n3. Ensuite seulement, nous convenons ensemble de la suite. ${CLAIMS.ownership}`, CLAIMS.conditions_on_request, "Souhaitez-vous que je vous présente la démonstration ?", optOut("other"), `Cordialement,\n${signature(s)}`),
    },
  },
  refusal_reply: {
    short: { body: (s) => para("Bonjour,", "Merci de m'avoir répondu. Je respecte votre décision et je ne vous solliciterai plus à ce sujet.", `Bonne continuation à toute l'équipe de ${s.name}.`, `Cordialement,\n${signature(s)}`) },
  },
};
