"use client";

import { MessageCircle } from "lucide-react";
import { logWhatsAppOpened } from "@/app/assistant/actions";

/**
 * « Contacter sur WhatsApp » : un VRAI lien (wa.me, nouvel onglet) avec le message prérempli. WebAI n'envoie rien : l'utilisateur relit
 * le message dans WhatsApp puis l'envoie lui-même. Au clic, WebAI enregistre seulement que WhatsApp a été ouvert.
 */
export function WhatsAppButton({ href, businessId, messageId, name }: { href: string; businessId: string; messageId: string; name: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Contacter ${name} sur WhatsApp (nouvel onglet)`}
      onClick={() => { void logWhatsAppOpened(businessId, messageId).catch(() => undefined); }}
      className="btn btn-primary btn-sm whitespace-nowrap"
    >
      <MessageCircle size={15} aria-hidden />
      Contacter sur WhatsApp
    </a>
  );
}
