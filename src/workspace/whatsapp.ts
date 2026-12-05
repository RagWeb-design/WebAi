import { normalizePhone } from "@/agents/prospector/normalize";

/**
 * Liens WhatsApp « cliquer pour discuter » (mode Afrique). WebAI n'ENVOIE RIEN : le lien ouvre WhatsApp avec le message prérempli, et
 * l'utilisateur relit puis envoie lui-même. Fonctions pures.
 */
export const MAX_PREFILL_CHARS = 1500;

/**
 * Champs encore à compléter dans un message (« {{VOTRE_NOM}} »). Outreach en laisse quand l'identité de l'expéditeur n'est pas configurée
 * (il n'invente jamais un nom) et REFUSE de valider un tel message : on n'ouvre donc pas WhatsApp avec un message à trous.
 */
export const findPlaceholders = (text: string | null | undefined): string[] => [...new Set((text ?? "").match(/\{\{[^{}]{1,60}\}\}/g) ?? [])];

export type WhatsAppLink = { ok: true; phone: string; digits: string; url: string; truncated: boolean } | { ok: false; reason: string };

/** Numéro international (E.164) à partir d'une saisie, ou `null`. */
export function toInternationalPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return normalizePhone(raw.trim());
}

export function buildWhatsAppLink(rawPhone: string | null | undefined, message: string): WhatsAppLink {
  if (!rawPhone || rawPhone.trim() === "") return { ok: false, reason: "Aucun numéro de téléphone enregistré pour cette entreprise." };
  const phone = toInternationalPhone(rawPhone);
  if (!phone) return { ok: false, reason: "Le numéro enregistré n'est pas un numéro international valide." };
  const text = message.trim();
  if (text === "") return { ok: false, reason: "Le message est vide : préparez-le d'abord." };
  const truncated = text.length > MAX_PREFILL_CHARS;
  const body = truncated ? `${text.slice(0, MAX_PREFILL_CHARS - 1)}…` : text;
  const digits = phone.slice(1);
  return { ok: true, phone, digits, truncated, url: `https://wa.me/${digits}?text=${encodeURIComponent(body)}` };
}
