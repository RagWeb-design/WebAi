import { CLAIMS } from "./claims";
import { demoLine, observationBlock, offersLine, optOut, signature, solutionLine, type Slots } from "./fragments";
import type { ChannelTemplates } from "./index";

const para = (...p: (string | null)[]) => p.filter((x): x is string => !!x).join("\n\n");
const first = (s: Slots, n: number): Slots => ({ ...s, observation: s.observation.slice(0, n) });
const intro = (s: Slots) => `Bonjour,\n\nJe m'appelle ${s.sender} et je représente ${s.agency}, qui crée des sites web pour les entreprises locales. Je m'adresse à l'équipe de ${s.name}${s.city ? ` (${s.city})` : ""}.`;
const close = (s: Slots) => `Cordialement,\n${signature(s)}`;
const subjectFirst = (s: Slots) => (s.demo === "none" ? `À propos de la présence en ligne de ${s.name}` : `Une démonstration de site web pour ${s.name}`);

/** E-mail : objet explicite et honnête, présentation, observation sourcée, solution, démonstration, appel à l'action, désinscription, signature. */
export const email: ChannelTemplates = {
  first_approach: {
    professional: {
      subject: subjectFirst,
      body: (s) => para(intro(s), observationBlock(first(s, 2), "list"), solutionLine("full"), demoLine(s, "full"), "Puis-je vous la présenter lors d'un court échange ? Une simple réponse à ce message suffit.", optOut("other"), close(s)),
    },
    detailed: {
      subject: subjectFirst,
      body: (s) => para(intro(s), observationBlock(first(s, 3), "list"), offersLine(s), solutionLine("full"), `${CLAIMS.public_sources} ${CLAIMS.nothing_published}`, demoLine(s, "full"), `${CLAIMS.no_commitment} ${CLAIMS.no_advance} ${CLAIMS.ownership}`, CLAIMS.conditions_on_request, "Puis-je vous présenter cette démonstration lors d'un court échange (téléphone, WhatsApp ou rencontre) ? Une simple réponse à ce message suffit.", optOut("other"), close(s)),
    },
  },
  demo_presentation: {
    professional: {
      subject: (s) => `La démonstration de site préparée pour ${s.name}`,
      body: (s) => para(intro(s), `Je vous écris au sujet de la démonstration de site que j'ai préparée pour ${s.name}. Elle ne reprend que des informations publiques et confirmées ; ce qui ne l'est pas a été laissé de côté.`, demoLine(s, "full"), `${CLAIMS.no_commitment} ${CLAIMS.nothing_published}`, "Puis-je vous la présenter ? Une simple réponse suffit.", optOut("other"), close(s)),
    },
  },
  follow_up: {
    short: {
      subject: (s) => `Suite à mon message : ${s.name}`,
      body: (s) => para("Bonjour,", `Je me permets de revenir vers vous suite à mon message du ${s.priorSentDate}.`, demoLine(s, "short"), "Si ce n'est pas le moment, aucun souci.", optOut("other"), close(s)),
    },
    professional: {
      subject: (s) => `Suite à mon message : ${s.name}`,
      body: (s) => para("Bonjour,", `Je me permets de revenir vers vous, pour ${s.name}, suite à mon message du ${s.priorSentDate}.`, observationBlock(first(s, 1), "inline"), demoLine(s, "full"), "Si ce n'est pas le moment, aucun souci : n'hésitez pas à me le dire.", optOut("other"), close(s)),
    },
  },
  info_reply: {
    professional: {
      subject: (s) => `Votre demande d'information : ${s.name}`,
      body: (s) => para("Bonjour,", "Merci pour votre message. Voici comment cela se passe :", `1. Je vous présente une démonstration. ${CLAIMS.no_commitment}\n2. Si elle vous plaît, vous me donnez votre accord. ${CLAIMS.no_advance}\n3. Ensuite seulement, nous convenons ensemble de la suite. ${CLAIMS.ownership}`, CLAIMS.conditions_on_request, "Souhaitez-vous que je vous présente la démonstration ?", optOut("other"), close(s)),
    },
    detailed: {
      subject: (s) => `Votre demande d'information : ${s.name}`,
      body: (s) => para("Bonjour,", `Merci pour votre message, et pour l'intérêt que vous portez à cette proposition pour ${s.name}.`, `Voici comment cela se passe :\n1. Je vous présente une démonstration, préparée à partir d'informations publiques. ${CLAIMS.no_commitment}\n2. Si elle vous plaît, vous me donnez votre accord. ${CLAIMS.no_advance}\n3. Ensuite seulement, nous convenons ensemble de la suite. ${CLAIMS.ownership}`, `${CLAIMS.nothing_published} ${CLAIMS.conditions_on_request}`, "Souhaitez-vous que je vous présente la démonstration ? Je reste disponible pour toute question.", optOut("other"), close(s)),
    },
  },
  refusal_reply: {
    short: {
      subject: (s) => `Merci pour votre réponse : ${s.name}`,
      body: (s) => para("Bonjour,", "Merci de m'avoir répondu. Je respecte votre décision et je ne vous solliciterai plus à ce sujet.", `Bonne continuation à toute l'équipe de ${s.name}.`, close(s)),
    },
  },
};
