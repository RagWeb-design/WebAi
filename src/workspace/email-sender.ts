/**
 * Port d'envoi d'e-mails. AUCUN envoi réel n'existe dans WebAI : l'implémentation par défaut refuse tout (`DisabledEmailSender`).
 * Un connecteur de fournisseur ne sera ajouté qu'après décision et autorisation explicites. Les tests utilisent `RecordingEmailSender`
 * (double en mémoire : ne sort jamais du processus).
 */
export interface OutgoingEmail {
  to: string;
  from: string;
  replyTo: string;
  subject: string;
  text: string;
  /** Lien public de désinscription (obligatoire pour la prospection). */
  unsubscribeUrl: string;
  /** Adresse postale de l'agence, ajoutée au pied de page. */
  postalAddress: string;
  /** Clé d'idempotence : un même envoi ne part jamais deux fois. */
  idempotencyKey: string;
  /** Base d'envoi : `consent` (réponse à une demande, accord préalable) ou `prospecting` (première approche, défaut). Certains fournisseurs interdisent la seconde. */
  basis?: "consent" | "prospecting";
}

export type SendOutcome = { ok: true; providerMessageId: string } | { ok: false; reason: "disabled" | "invalid" | "duplicate" | "quota" | "policy" | "provider_error"; detail: string };

export interface EmailSender {
  readonly name: string;
  readonly canSend: boolean;
  /** Faux si la politique d'utilisation du fournisseur interdit la prospection à froid : `send` refuse alors toute base « prospecting ». */
  readonly allowsColdOutreach: boolean;
  send(mail: OutgoingEmail): Promise<SendOutcome>;
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const PLACEHOLDER = /\{\{[^{}]+\}\}/;

/** Problèmes empêchant un envoi de prospection ; liste vide = e-mail complet. */
export function validateOutgoing(m: OutgoingEmail): string[] {
  const p: string[] = [];
  if (!EMAIL.test(m.to)) p.push("adresse du destinataire invalide");
  if (!EMAIL.test(m.from)) p.push("adresse d'expédition invalide");
  if (!EMAIL.test(m.replyTo)) p.push("adresse de réponse invalide");
  if (m.subject.trim() === "") p.push("objet vide");
  if (m.text.trim() === "") p.push("message vide");
  if (PLACEHOLDER.test(m.subject) || PLACEHOLDER.test(m.text)) p.push("le message contient encore des champs à compléter");
  if (!/^https:\/\//.test(m.unsubscribeUrl)) p.push("lien de désinscription (https) absent");
  if (m.postalAddress.trim() === "") p.push("adresse postale de l'agence absente");
  if (m.idempotencyKey.trim() === "") p.push("clé d'idempotence absente");
  return p;
}

/** Implémentation par défaut : refuse tout envoi. */
export class DisabledEmailSender implements EmailSender {
  readonly name = "disabled";
  readonly canSend = false;
  readonly allowsColdOutreach = false;
  async send(): Promise<SendOutcome> {
    return { ok: false, reason: "disabled", detail: "L'envoi d'e-mails est désactivé : aucun fournisseur n'est connecté." };
  }
}

/** Double de test : valide comme un vrai connecteur, mémorise en mémoire, n'envoie RIEN. */
export class RecordingEmailSender implements EmailSender {
  readonly name = "recording";
  readonly canSend = true;
  readonly allowsColdOutreach = true;
  readonly sent: OutgoingEmail[] = [];
  private readonly keys = new Set<string>();
  async send(mail: OutgoingEmail): Promise<SendOutcome> {
    const problems = validateOutgoing(mail);
    if (problems.length > 0) return { ok: false, reason: "invalid", detail: problems.join(" ; ") };
    if (this.keys.has(mail.idempotencyKey)) return { ok: false, reason: "duplicate", detail: "Cet envoi a déjà été effectué (clé d'idempotence)." };
    this.keys.add(mail.idempotencyKey);
    this.sent.push(mail);
    return { ok: true, providerMessageId: `test-${this.sent.length}` };
  }
}

/** Émetteur par défaut : refuse tout. L'émetteur Resend (src/integrations/resend.ts) n'est construit que par `createResendSender`, jamais ici. */
export const createEmailSender = (): EmailSender => new DisabledEmailSender();
