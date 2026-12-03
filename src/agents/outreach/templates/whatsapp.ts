import { CLAIMS } from "./claims";
import { demoLine, observationBlock, optOut, solutionLine, type Slots } from "./fragments";
import type { ChannelTemplates } from "./index";

const hello = (s: Slots) => `Bonjour, ici ${s.sender} (${s.agency}). Je m'adresse à l'équipe de ${s.name}.`;
const join = (...p: (string | null)[]) => p.filter((x): x is string => !!x).join("\n\n");
const first = (s: Slots, n: number): Slots => ({ ...s, observation: s.observation.slice(0, n) });

/** WhatsApp : messages courts, ton direct, sans mise en forme lourde, un seul appel à l'action. */
export const whatsapp: ChannelTemplates = {
  first_approach: {
    short: { body: (s) => join(hello(s), observationBlock(first(s, 1), "inline"), s.demo === "none" ? solutionLine("short") : null, demoLine(s, "short"), "Puis-je vous en dire plus ?", optOut("other")) },
    professional: { body: (s) => join(hello(s), observationBlock(first(s, 2), "list"), solutionLine("full"), demoLine(s, "full"), "Puis-je vous la présenter ? Une simple réponse suffit.", optOut("other")) },
  },
  demo_presentation: {
    short: { body: (s) => join(hello(s), `Je vous écris au sujet de la démonstration de site que j'ai préparée pour ${s.name}.`, demoLine(s, "short"), "Souhaitez-vous la voir ?", optOut("other")) },
    professional: {
      body: (s) => join(hello(s), `Je vous écris au sujet de la démonstration de site que j'ai préparée pour ${s.name}. Elle ne reprend que des informations publiques et confirmées ; ce qui ne l'est pas a été laissé de côté. ${CLAIMS.nothing_published}`, demoLine(s, "full"), CLAIMS.no_commitment, "Souhaitez-vous que je vous la présente ?", optOut("other")),
    },
  },
  follow_up: {
    short: { body: (s) => join(`Bonjour, ici ${s.sender} (${s.agency}). Je me permets de revenir vers vous suite à mon message du ${s.priorSentDate}.`, demoLine(s, "short"), "Si ce n'est pas le moment, aucun souci.", optOut("other")) },
    professional: {
      body: (s) => join(`Bonjour, ici ${s.sender} (${s.agency}). Je me permets de revenir vers vous, pour ${s.name}, suite à mon message du ${s.priorSentDate}.`, observationBlock(first(s, 1), "inline"), demoLine(s, "full"), "Si ce n'est pas le moment, aucun souci : n'hésitez pas à me le dire.", optOut("other")),
    },
  },
  info_reply: {
    professional: {
      body: (s) => join(`Bonjour, ici ${s.sender} (${s.agency}). Merci pour votre message.`, `Voici comment cela se passe :\n1. Je vous présente une démonstration. ${CLAIMS.no_commitment}\n2. Si elle vous plaît, vous me donnez votre accord. ${CLAIMS.no_advance}\n3. Ensuite seulement, nous convenons ensemble de la suite. ${CLAIMS.ownership}`, CLAIMS.conditions_on_request, "Souhaitez-vous que je vous présente la démonstration ?", optOut("other")),
    },
  },
  refusal_reply: {
    short: { body: (s) => join(`Bonjour, ici ${s.sender} (${s.agency}). Merci de m'avoir répondu : je respecte votre décision et je ne vous solliciterai plus à ce sujet.`, `Bonne continuation à toute l'équipe de ${s.name}.`) },
  },
};
