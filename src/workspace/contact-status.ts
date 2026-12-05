import type { OutreachStatus } from "@/agents/outreach/types";

/**
 * Statuts de contact WhatsApp affichés dans la liste de prospection. Ils sont DÉRIVÉS de ce que WebAI sait réellement :
 * statut d'approche (déclaré par un humain), existence d'un message, ouverture du lien WhatsApp (événement enregistré).
 * WebAI ne sait JAMAIS si un message a été envoyé : « Contacté manuellement » est la déclaration de l'utilisateur.
 */
export const WA_STATUSES = ["to_prepare", "prepared", "whatsapp_opened", "contacted_manually", "reply_received", "no_reply", "to_follow_up"] as const;
export type WaStatus = (typeof WA_STATUSES)[number];

export const WA_STATUS_LABEL: Record<WaStatus, string> = {
  to_prepare: "Message à préparer", prepared: "Message préparé", whatsapp_opened: "WhatsApp ouvert", contacted_manually: "Contacté manuellement",
  reply_received: "Réponse reçue", no_reply: "Sans réponse", to_follow_up: "À relancer",
};
export const WA_STATUS_HINT: Record<WaStatus, string> = {
  to_prepare: "Aucun message n'a encore été rédigé.",
  prepared: "Un message est prêt : ouvrez WhatsApp pour le relire et l'envoyer.",
  whatsapp_opened: "WhatsApp a été ouvert depuis WebAI ; l'envoi n'est pas confirmé.",
  contacted_manually: "Déclaré envoyé par vous.",
  reply_received: "Une réponse a été enregistrée.",
  no_reply: "Envoyé il y a plus de 7 jours, sans réponse enregistrée.",
  to_follow_up: "Une relance est à faire.",
};

/** Délai au-delà duquel un message déclaré envoyé, sans réponse enregistrée, est considéré « sans réponse ». */
export const NO_REPLY_AFTER_DAYS = 7;

export interface WaInput {
  outreachStatus: OutreachStatus | null;
  hasWhatsAppMessage: boolean;
  /** Date de la dernière ouverture du lien WhatsApp depuis WebAI (événement), s'il y en a eu. */
  openedAt: Date | null;
  /** Date à laquelle l'utilisateur a déclaré avoir envoyé le message. */
  sentAt: Date | null;
  now: Date;
}

/** Prospects que l'on ne doit plus contacter (refus, opposition) : exclus de la liste de prospection. */
export const isExcluded = (s: OutreachStatus | null): boolean => s === "refused" || s === "do_not_contact";

export function deriveWaStatus(i: WaInput): WaStatus {
  const s = i.outreachStatus;
  if (s === "reply_received" || s === "interested" || s === "converted") return "reply_received";
  if (s === "to_follow_up") return "to_follow_up";
  if (s === "sent_manually") {
    if (i.sentAt && i.now.getTime() - i.sentAt.getTime() > NO_REPLY_AFTER_DAYS * 86_400_000) return "no_reply";
    return "contacted_manually";
  }
  if (i.openedAt) return "whatsapp_opened";
  if (i.hasWhatsAppMessage || s === "message_prepared" || s === "awaiting_validation" || s === "validated") return "prepared";
  return "to_prepare";
}
