import { CHANNELS, OUTREACH_STATUSES, type AuditInput, type Channel, type ContactInput, type DemoInput, type DossierInput, type FactInput, type FindingInput, type Kind, type OutreachContext, type OutreachStatus, type Recipient } from "./types";

/**
 * Règles d'approche : fonctions PURES (aucune base, aucun réseau). La base SQL (migration 12) impose les mêmes règles — défense en profondeur ;
 * les tests comparent les deux (matrice complète des transitions).
 */

export type Actor = "agent" | "human";

/** Statuts que seul un humain peut poser. */
export const HUMAN_ONLY: ReadonlySet<OutreachStatus> = new Set<OutreachStatus>(["validated", "sent_manually", "reply_received", "interested", "refused", "do_not_contact", "converted"]);
/** Un prospect qui ne veut plus être contacté, ou déjà converti, ne change plus. */
export const FINAL: ReadonlySet<OutreachStatus> = new Set<OutreachStatus>(["do_not_contact", "converted"]);

const MATRIX: Record<OutreachStatus, readonly OutreachStatus[]> = {
  new: ["message_prepared", "awaiting_validation"],
  message_prepared: ["awaiting_validation", "new"],
  awaiting_validation: ["validated", "new", "message_prepared"],
  validated: ["sent_manually", "awaiting_validation", "new"],
  sent_manually: ["reply_received", "to_follow_up", "interested", "converted"],
  to_follow_up: ["awaiting_validation", "message_prepared", "reply_received", "interested", "converted"],
  reply_received: ["interested", "converted", "to_follow_up", "awaiting_validation"],
  interested: ["converted", "awaiting_validation", "to_follow_up", "reply_received"],
  refused: ["interested", "reply_received"],
  do_not_contact: [],
  converted: [],
};

/** Miroir exact de `agency.outreach_transition_allowed` (migration 12). */
export function canOutreachTransition(from: OutreachStatus, to: OutreachStatus, actor: Actor): { ok: boolean; reason?: string } {
  if (from === to) return { ok: false, reason: "Le statut est déjà celui-là." };
  if (FINAL.has(from)) return { ok: false, reason: `${from} est un état final.` };
  if (HUMAN_ONLY.has(to) && actor !== "human") return { ok: false, reason: `Seul un humain peut passer au statut ${to}.` };
  if (to === "refused" || to === "do_not_contact") return { ok: true };
  return MATRIX[from].includes(to) ? { ok: true } : { ok: false, reason: `Transition ${from} → ${to} interdite.` };
}

export function isOutreachStatus(v: string): v is OutreachStatus {
  return (OUTREACH_STATUSES as readonly string[]).includes(v);
}

// ---------- Qui peut être contacté, et pour quoi faire ----------

export interface Eligibility {
  ok: boolean;
  /** Code stable du blocage (journalisé, testé). */
  code?: string;
  reason?: string;
}

const PROSPECTING_KINDS: readonly Kind[] = ["first_approach", "demo_presentation", "follow_up"];
const BLOCK_TEXT: Record<string, string> = {
  suppressed: "Le prospect figure sur la liste de suppression : aucun message.",
  excluded: "Le prospect est exclu (opposition) : aucun message.",
  do_not_contact: "Le prospect a demandé à ne plus être contacté : aucun message.",
  converted: "Le prospect est déjà converti : pas de message de prospection.",
  refused: "Le prospect a refusé : aucun message de prospection ni relance (seule une réponse de courtoisie est possible).",
  no_refusal_to_answer: "Aucun refus enregistré : pas de réponse à un refus.",
  refusal_reply_already_sent: "Une réponse à ce refus a déjà été envoyée.",
  no_prior_contact: "Aucun premier message n'a été envoyé : une relance n'a pas d'objet.",
  max_followups_reached: "Le nombre maximal de relances de la campagne est atteint.",
  unknown_prospect: "Prospect introuvable.",
};

/** Un message de cet objet peut-il être préparé pour ce prospect ? Combine le verdict de la base et les prérequis propres à chaque objet. */
export function eligibility(ctx: OutreachContext, kind: Kind): Eligibility {
  if (ctx.blockedReason) return { ok: false, code: ctx.blockedReason, reason: BLOCK_TEXT[ctx.blockedReason] ?? `Bloqué (${ctx.blockedReason}).` };
  const sent = ctx.priorMessages.filter((m) => m.status === "sent_manually");
  const sentProspecting = sent.filter((m) => PROSPECTING_KINDS.includes(m.kind));
  const no = (code: string, reason: string): Eligibility => ({ ok: false, code, reason });
  switch (kind) {
    case "first_approach":
      if (sentProspecting.length > 0) return no("already_contacted", "Un premier message a déjà été envoyé : préparez une relance ou la présentation de la démonstration.");
      return { ok: true };
    case "demo_presentation":
      if (!ctx.demo || !ctx.demo.validated) return no("no_validated_demo", "Aucune démonstration validée par un humain : elle ne peut pas être présentée.");
      return { ok: true };
    case "follow_up":
      if (sentProspecting.length === 0) return no("no_prior_contact", BLOCK_TEXT["no_prior_contact"]!);
      if (ctx.followupsSent >= ctx.campaign.maxFollowups) return no("max_followups_reached", BLOCK_TEXT["max_followups_reached"]!);
      if (ctx.outreachStatus === "reply_received" || ctx.outreachStatus === "interested") return no("replied", "Le prospect a répondu : aucune relance automatique, une réponse humaine est attendue.");
      return { ok: true };
    case "info_reply":
      if (ctx.outreachStatus !== "reply_received" && ctx.outreachStatus !== "interested") return no("no_reply_to_answer", "Aucune réponse du prospect n'est enregistrée : rien à quoi répondre.");
      return { ok: true };
    case "refusal_reply":
      if (ctx.outreachStatus !== "refused") return no("no_refusal_to_answer", BLOCK_TEXT["no_refusal_to_answer"]!);
      return { ok: true };
  }
}

/** Statut d'approche à poser après la préparation de brouillons (acte d'agent permis), ou null si le statut reste inchangé. */
export function statusAfterDrafting(current: OutreachStatus): OutreachStatus | null {
  switch (current) {
    case "new": case "message_prepared": case "to_follow_up": case "reply_received": case "interested": return "awaiting_validation";
    default: return null; // validé, envoyé, refus… : l'agent ne touche pas au statut
  }
}

// ---------- Coordonnées ----------

const norm = (v: string) => v.replace(/[\s.-]/g, "").toLowerCase();

export interface RecipientChoice {
  recipient: Recipient | null;
  /** Pourquoi aucune coordonnée n'est utilisable pour ce canal. */
  reason: "none" | "opted_out" | "not_professional" | null;
}

/** Choisit la coordonnée du canal : professionnelle et publique, jamais désinscrite. Aucun canal n'est « connecté » : l'humain envoie lui-même. */
export function selectRecipient(channel: Channel, ctx: OutreachContext): RecipientChoice {
  if (channel === "custom") return { recipient: { kind: "none", contactId: null }, reason: null };
  const wanted: ContactInput["channel"][] = channel === "email" ? ["email"] : channel === "sms" ? ["phone"] : ["whatsapp", "phone"];
  const pool = wanted.flatMap((w) => ctx.contacts.filter((c) => c.channel === w));
  const optedOutValues = new Set(ctx.contacts.filter((c) => c.optedOut).map((c) => norm(c.value)));
  const usable = pool.find((c) => !c.optedOut && c.isPublicProfessional);
  if (usable) return { recipient: { kind: "contact", contactId: usable.id }, reason: null };
  if (channel !== "email" && ctx.prospect.phoneE164 && !optedOutValues.has(norm(ctx.prospect.phoneE164))) return { recipient: { kind: "business_phone", contactId: null }, reason: null };
  if (pool.some((c) => c.optedOut) || (channel !== "email" && ctx.prospect.phoneE164 && optedOutValues.has(norm(ctx.prospect.phoneE164)))) return { recipient: null, reason: "opted_out" };
  if (pool.length > 0) return { recipient: null, reason: "not_professional" };
  return { recipient: null, reason: "none" };
}

export const CHANNEL_LIST = CHANNELS;

// ---------- Constats utilisables ----------

const SEVERITY_WEIGHT: Record<FindingInput["severity"], number> = { critical: 3, major: 2, minor: 1, info: 0 };
const CONFIDENCE_WEIGHT: Record<FindingInput["confidence"], number> = { high: 1, medium: 0.7, low: 0 };

export interface FindingSelection {
  selected: FindingInput[];
  excluded: { id: string; reason: "limit" | "low_confidence" | "technical" | "info" }[];
}

/**
 * Constats que l'on peut AFFIRMER à un prospect : réellement constatés par l'Auditor, de gravité suffisante, de confiance suffisante, hors états techniques
 * de détection (injoignable, refus du proxy, page non importée…). Un audit « analyse impossible » ne fournit aucun constat. En mode instantané local, les constats
 * de performance et de HTTPS sont écartés (non vérifiables). Les plus graves d'abord ; ordre stable.
 */
export function selectFindings(audit: AuditInput | null, limit: number): FindingSelection {
  if (!audit || audit.classification === "UNREACHABLE") return { selected: [], excluded: [] };
  const excluded: FindingSelection["excluded"] = [];
  const pool: FindingInput[] = [];
  for (const f of audit.findings) {
    const technical = f.id.startsWith("detection.") && f.id !== "detection.no_website" && f.id !== "detection.redirects_to_social";
    if (technical || (audit.transportUnverified && (f.category === "performance" || f.id === "trust.https"))) excluded.push({ id: f.id, reason: "technical" });
    else if (f.severity === "info") excluded.push({ id: f.id, reason: "info" });
    else if (f.confidence === "low") excluded.push({ id: f.id, reason: "low_confidence" });
    else pool.push(f);
  }
  const score = (f: FindingInput) => SEVERITY_WEIGHT[f.severity] * CONFIDENCE_WEIGHT[f.confidence];
  pool.sort((a, b) => score(b) - score(a) || (a.id < b.id ? -1 : 1));
  const selected = pool.slice(0, Math.max(0, limit));
  for (const f of pool.slice(selected.length)) excluded.push({ id: f.id, reason: "limit" });
  return { selected, excluded };
}

// ---------- Faits utilisables ----------

export interface FactSelection {
  offers: FactInput[];
  sector: FactInput | null;
  excluded: { key: string; reason: "conflict" | "inferred" | "unknown" }[];
}

/** Seul un fait CONFIRMÉ, sans contradiction, peut être repris. Hypothèses et inconnues restent hors du message ; les contradictions ne sont jamais publiées. */
export function selectFacts(dossier: DossierInput | null): FactSelection {
  const out: FactSelection = { offers: [], sector: null, excluded: [] };
  if (!dossier) return out;
  for (const f of dossier.facts) {
    if (f.conflict || dossier.conflictKeys.includes(f.key)) { out.excluded.push({ key: f.key, reason: "conflict" }); continue; }
    if (f.status === "INFERRED") { out.excluded.push({ key: f.key, reason: "inferred" }); continue; }
    if (f.status === "UNKNOWN" || f.value === null || f.value.trim() === "") { out.excluded.push({ key: f.key, reason: "unknown" }); continue; }
    if ((f.key === "offer.service" || f.key === "offer.product") && !/\d/.test(f.value) && f.value.length <= 60) out.offers.push(f); // jamais un prix : les offres contenant un chiffre sont écartées
    if (f.key === "identity.sector") out.sector = f;
  }
  out.offers = out.offers.slice(0, 2);
  return out;
}

// ---------- Démonstration ----------

export type DemoMode = "none" | "available" | "exportable";
/** Une démonstration n'existe pour un message que si un humain l'a validée ; « exportable » si un export est actif (autorisation de partage en vigueur). */
export function demoMode(d: DemoInput | null): DemoMode {
  if (!d || !d.validated) return "none";
  return d.exportActive ? "exportable" : "available";
}

// ---------- Relances ----------

/** Échéance de la relance n°`seq` (1 = première) : envoi du dernier message + délai configuré de la campagne. Null au-delà des délais ou du maximum. */
export function followUpDueAt(sentAt: Date, delaysDays: number[], seq: number, maxFollowups: number): Date | null {
  if (seq < 1 || seq > maxFollowups || seq > delaysDays.length) return null;
  return new Date(sentAt.getTime() + delaysDays[seq - 1]! * 86_400_000);
}

export const isProspectingKind = (k: Kind) => PROSPECTING_KINDS.includes(k);
