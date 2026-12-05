import type { ResendConfig } from "./config";
import { httpError, realFetch, request, type FetchLike } from "./http";
import { QuotaExhaustedError, type QuotaGuard } from "./quota";
import { RESEND_DAY } from "./rules";
import { validateOutgoing, type EmailSender, type OutgoingEmail, type SendOutcome } from "@/workspace/email-sender";

/**
 * Émetteur Resend (offre GRATUITE : 100 e-mails/jour, 3 000/mois, quotas incluant envois ET réceptions, selon la documentation Resend : à reconfirmer).
 *
 * POLITIQUE DU FOURNISSEUR : l'Acceptable Use Policy de Resend interdit la prospection à froid, les listes achetées et les contacts collectés,
 * et exige un consentement. Cet émetteur REFUSE donc toute base d'envoi « prospecting » (`allowsColdOutreach = false`) : il ne sert qu'aux messages avec
 * consentement (réponses aux personnes qui ont écrit, accord préalable). Envoyer de la prospection à froid avec Resend exposerait le compte à une suspension.
 *
 * Il n'est construit que si EMAIL_SENDING_ENABLED=true, EMAIL_PROVIDER=resend et tous les prérequis sont présents. Il n'est branché à aucun bouton ni à aucune tâche :
 * aucun envoi réel n'est possible depuis l'interface. Les tests injectent un faux `fetch`.
 */
const ENDPOINT = "https://api.resend.com/emails";

export class ResendEmailSender implements EmailSender {
  readonly name = "resend";
  readonly canSend = true;
  readonly allowsColdOutreach = false;
  constructor(private readonly cfg: ResendConfig, private readonly guard: QuotaGuard, private readonly fetchImpl: FetchLike = realFetch, private readonly timeoutMs = 10_000) {}

  async send(mail: OutgoingEmail): Promise<SendOutcome> {
    if (!this.cfg.enabled || !this.cfg.apiKey) return { ok: false, reason: "disabled", detail: "L'envoi Resend n'est pas activé." };
    if ((mail.basis ?? "prospecting") !== "consent") return { ok: false, reason: "policy", detail: "Resend interdit la prospection à froid (politique d'utilisation) : seul un message avec consentement peut être envoyé par ce fournisseur." };
    const problems = validateOutgoing(mail);
    if (problems.length > 0) return { ok: false, reason: "invalid", detail: problems.join(" ; ") };
    try {
      await this.guard.reserve(RESEND_DAY, 1); // jour ET mois : lève avant tout appel
    } catch (e) {
      if (e instanceof QuotaExhaustedError) return { ok: false, reason: "quota", detail: e.message };
      throw e;
    }
    const body = {
      from: mail.from, to: [mail.to], reply_to: mail.replyTo, subject: mail.subject,
      text: `${mail.text}\n\n--\n${mail.postalAddress}\nSe désabonner : ${mail.unsubscribeUrl}`,
      headers: { "List-Unsubscribe": `<${mail.unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    };
    let res;
    try {
      res = await request(this.fetchImpl, ENDPOINT, { method: "POST", headers: { authorization: `Bearer ${this.cfg.apiKey}`, "content-type": "application/json", "idempotency-key": mail.idempotencyKey }, body: JSON.stringify(body) }, this.timeoutMs);
    } catch (e) {
      return { ok: false, reason: "provider_error", detail: (e as Error).message };
    }
    if (res.ok) {
      const id = ((await res.json()) as { id?: string }).id;
      return id ? { ok: true, providerMessageId: id } : { ok: false, reason: "provider_error", detail: "Resend : réponse sans identifiant de message." };
    }
    // 429 : quota Resend atteint ou débit ; Resend ne met rien en file et ne réessaie pas : on ne réessaie pas non plus
    const err = httpError("Resend", res);
    return { ok: false, reason: res.status === 429 ? "quota" : "provider_error", detail: err.message };
  }
}

/** Émetteur Resend si (et seulement si) tout est activé et configuré ; sinon `null` (l'appelant garde l'émetteur désactivé). */
export function createResendSender(cfg: ResendConfig, guard: QuotaGuard, fetchImpl?: FetchLike): ResendEmailSender | null {
  return cfg.enabled ? new ResendEmailSender(cfg, guard, fetchImpl) : null;
}
