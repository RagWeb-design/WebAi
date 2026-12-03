import type { Channel, Kind, Variant } from "../types";
import { custom } from "./custom";
import { email } from "./email";
import type { Slots } from "./fragments";
import { sms } from "./sms";
import { whatsapp } from "./whatsapp";

export type { Slots } from "./fragments";
export interface Template {
  subject?: (s: Slots) => string;
  body: (s: Slots) => string;
}
export type ChannelTemplates = Partial<Record<Kind, Partial<Record<Variant, Template>>>>;

/** Modèles par canal : chaque canal a ses propres textes, longueurs et règles. Changer un modèle change la version (donc l'empreinte d'un brouillon). */
export const TEMPLATES: Record<Channel, ChannelTemplates> = { whatsapp, email, sms, custom };
export const TEMPLATE_VERSION = "1.0.0";

/** Variantes proposées par canal et par objet. */
export const PLAN: Record<Channel, Record<Kind, Variant[]>> = {
  whatsapp: { first_approach: ["short", "professional"], demo_presentation: ["short", "professional"], follow_up: ["short", "professional"], info_reply: ["professional"], refusal_reply: ["short"] },
  email: { first_approach: ["professional", "detailed"], demo_presentation: ["professional"], follow_up: ["short", "professional"], info_reply: ["professional", "detailed"], refusal_reply: ["short"] },
  sms: { first_approach: ["short"], demo_presentation: ["short"], follow_up: ["short"], info_reply: ["short"], refusal_reply: ["short"] },
  custom: { first_approach: ["detailed"], demo_presentation: ["detailed"], follow_up: ["professional"], info_reply: ["detailed"], refusal_reply: ["short"] },
};

/** Limite de caractères par canal (miroir du catalogue `agency.outreach_channels`, vérifié par les tests). */
export const MAX_CHARS: Record<Channel, number> = { whatsapp: 1000, email: 4000, sms: 320, custom: 6000 };
