import { channelForCountry } from "./zones";

/**
 * Préparation d'une campagne e-mail (hors Afrique) : QUI peut être contacté, et à quel rythme. Fonctions pures.
 * Ce module ne SEND rien. Il protège la réputation du domaine expéditeur : adresses valides, aucun doublon, aucune personne opposée,
 * volume quotidien plafonné, peu de messages par domaine destinataire et par jour. L'envoi lui-même exige un fournisseur d'envoi connecté
 * et l'activation explicite de la campagne (voir docs/WORKSPACE.md).
 */

/** Volume quotidien par défaut, volontairement prudent pour un domaine d'envoi récent. Configurable. */
export const DEFAULT_DAILY_LIMIT = 40;
export const DEFAULT_MAX_PER_DOMAIN_PER_DAY = 2;
export const MAX_DAILY_LIMIT = 500;

export interface Recipient { businessId: string; name: string; email: string | null; countryCode: string | null; suppressed?: boolean; optedOut?: boolean }
export type ExclusionReason = "no_email" | "invalid_format" | "duplicate" | "opted_out" | "whatsapp_zone" | "unqualified_zone";
export const EXCLUSION_LABEL: Record<ExclusionReason, string> = {
  no_email: "Aucune adresse e-mail connue", invalid_format: "Adresse e-mail invalide", duplicate: "Doublon (même adresse déjà dans la campagne)",
  opted_out: "Opposition ou exclusion enregistrée", whatsapp_zone: "Zone Afrique : contact par WhatsApp manuel", unqualified_zone: "Pays absent ou inconnu : zone à qualifier",
};

export interface EmailPlan {
  eligible: { businessId: string; name: string; email: string; day: number }[];
  excluded: { businessId: string; name: string; reason: ExclusionReason }[];
  days: number;
  dailyLimit: number;
}

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/** Vérifie le FORMAT (pas l'existence de la boîte, qu'aucun contrôle local ne peut prouver). */
export function isValidEmail(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const e = raw.trim();
  if (e.length > 254 || e.includes("..") || e.startsWith(".")) return false;
  const [local, domain] = e.split("@");
  if (!local || !domain || local.length > 64 || local.endsWith(".")) return false;
  const tld = domain.split(".").pop() ?? "";
  return EMAIL_RE.test(e) && /^[A-Za-z]{2,}$/.test(tld);
}

export const normalizeEmail = (raw: string): string => raw.trim().toLowerCase();
const domainOf = (email: string) => email.slice(email.indexOf("@") + 1);

export function planEmailCampaign(recipients: readonly Recipient[], opts: { dailyLimit?: number; maxPerDomainPerDay?: number } = {}): EmailPlan {
  const dailyLimit = Math.max(1, Math.min(MAX_DAILY_LIMIT, Math.floor(opts.dailyLimit ?? DEFAULT_DAILY_LIMIT)));
  const perDomain = Math.max(1, Math.floor(opts.maxPerDomainPerDay ?? DEFAULT_MAX_PER_DOMAIN_PER_DAY));
  const excluded: EmailPlan["excluded"] = [];
  const seen = new Set<string>();
  const accepted: { businessId: string; name: string; email: string }[] = [];
  for (const r of recipients) {
    const ex = (reason: ExclusionReason) => excluded.push({ businessId: r.businessId, name: r.name, reason });
    if (r.suppressed || r.optedOut) { ex("opted_out"); continue; }
    const channel = channelForCountry(r.countryCode);
    if (channel.kind === "unqualified") { ex("unqualified_zone"); continue; }
    if (channel.channel === "whatsapp_manual") { ex("whatsapp_zone"); continue; }
    if (!r.email || r.email.trim() === "") { ex("no_email"); continue; }
    if (!isValidEmail(r.email)) { ex("invalid_format"); continue; }
    const email = normalizeEmail(r.email);
    if (seen.has(email)) { ex("duplicate"); continue; }
    seen.add(email);
    accepted.push({ businessId: r.businessId, name: r.name, email });
  }
  // répartition : au plus `dailyLimit` messages par jour, au plus `perDomain` par domaine et par jour
  const days: { count: number; domains: Map<string, number> }[] = [];
  const eligible: EmailPlan["eligible"] = [];
  for (const a of accepted) {
    const d = domainOf(a.email);
    let day = 0;
    for (;; day++) {
      const slot = (days[day] ??= { count: 0, domains: new Map() });
      if (slot.count < dailyLimit && (slot.domains.get(d) ?? 0) < perDomain) { slot.count++; slot.domains.set(d, (slot.domains.get(d) ?? 0) + 1); break; }
    }
    eligible.push({ ...a, day: day + 1 });
  }
  return { eligible, excluded, days: days.length, dailyLimit };
}
