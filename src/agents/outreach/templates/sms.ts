import { demoLine, observationBlock, optOut, type Slots } from "./fragments";
import type { ChannelTemplates } from "./index";

const join = (...p: (string | null)[]) => p.filter((x): x is string => !!x).join(" ");
const first = (s: Slots): Slots => ({ ...s, observation: s.observation.slice(0, 1) });

/** SMS : 320 caractères au plus, une seule idée, un seul appel à l'action, mention STOP. Texte brut. */
export const sms: ChannelTemplates = {
  first_approach: { short: { body: (s) => join(`${s.agency} (${s.sender}) : bonjour ${s.name}.`, observationBlock(first(s), "inline"), demoLine(s, "short"), "Puis-je vous la présenter ?", optOut("sms")) } },
  demo_presentation: { short: { body: (s) => join(`${s.agency} (${s.sender}) : bonjour ${s.name}.`, demoLine(s, "short"), "La voir ?", optOut("sms")) } },
  follow_up: { short: { body: (s) => join(`${s.agency} (${s.sender}) : je reviens vers ${s.name} suite à mon message du ${s.priorSentDate}.`, demoLine(s, "short"), optOut("sms")) } },
  info_reply: { short: { body: (s) => join(`${s.agency} (${s.sender}) : merci de votre message. Je vous présente une démonstration sans engagement, puis nous voyons la suite si elle vous plaît. La voir ?`, optOut("sms")) } },
  refusal_reply: { short: { body: (s) => join(`${s.agency} (${s.sender}) : merci de votre réponse, je respecte votre décision et ne vous solliciterai plus à ce sujet.`) } },
};
