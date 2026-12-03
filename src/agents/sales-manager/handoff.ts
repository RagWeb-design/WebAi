import { hashInput } from "@/core/jobs";
import { assess } from "./qualification";
import { summarize, type PaymentSummary } from "./payments";
import type { BlockerRow, Requirement, QuoteVersion, SalesStatus, PaymentRow, DecisionRow } from "./types";

/**
 * Contrat de transfert Sales Manager → Client Onboarding (agent 8, non construit). Ce module PRÉPARE le dossier ; un humain le valide.
 * Il ne crée aucun compte Vercel ou Supabase, n'achète aucun domaine, ne déploie rien : ce sont des tâches du futur agent, après validation.
 */
export const HANDOFF_CONTRACT_VERSION = "onboarding-handoff/1.0";

export interface OnboardingHandoff {
  contract: typeof HANDOFF_CONTRACT_VERSION;
  opportunityId: string;
  businessId: string;
  client: { companyName: string; contactName: string | null; channels: { channel: string; value: string }[]; sector: string | null };
  quote: { versionId: string; number: string; version: number; contentHash: string; currency: string; total: number; validatedAt: string | null; acceptedAt: string | null; acceptedBy: string | null };
  services: { code: string | null; label: string; quantity: number; unitAmount: number; billing: string; lineTotal: number }[];
  brief: {
    projectType: string; siteGoal: string; pageCount: number; languages: string[]; features: string[]; specialNeeds: string | null; deadline: string | null;
    budget: unknown | null; urgency: string | null;
  };
  money: { currency: string; total: number; depositBps: number; depositRequired: number; depositConfirmed: number; balanceRemaining: number; fullyPaid: boolean };
  technicalRequirements: {
    /** Déduit du type de projet et des fonctionnalités confirmées : à confirmer par l'onboarding, jamais une décision d'infrastructure. */
    packageHint: "static" | "dynamic";
    basis: string;
    notes: string[];
  };
  humanValidation: { required: true; status: "pending" | "validated"; validatedAt: string | null };
}

export interface HandoffInput {
  opportunity: { id: string; businessId: string; status: SalesStatus; currency: string; depositBps: number; acceptedQuoteVersionId: string | null };
  requirements: readonly Requirement[];
  version: QuoteVersion | null;
  decision: DecisionRow | null;
  payments: readonly PaymentRow[];
  blockers: readonly BlockerRow[];
}

const DYNAMIC_TYPES = new Set(["ecommerce", "booking", "hotel"]);
const DYNAMIC_FEATURE = /(r[ée]servation|paiement en ligne|compte client|espace client|base de donn[ée]es|panier|commande|connexion|authentification)/i;

export interface HandoffResult { ready: boolean; reasons: string[]; dossier: OnboardingHandoff | null; hash: string | null; summary: PaymentSummary | null }

/** Construit le dossier et dit pourquoi il n'est pas transmissible. Aucune valeur n'est inventée : seules les informations CONFIRMÉES sont reprises. */
export function buildHandoff(i: HandoffInput): HandoffResult {
  const reasons: string[] = [];
  const v = i.version;
  if (!v || !i.opportunity.acceptedQuoteVersionId || v.id !== i.opportunity.acceptedQuoteVersionId) reasons.push("Le devis accepté n'est pas enregistré.");
  if (!i.decision || i.decision.decision !== "accepted") reasons.push("L'accord commercial (acceptation du client) n'est pas enregistré.");
  else if (v && v.contentHash !== i.decision.contentHash) reasons.push("L'acceptation ne porte pas sur la version exacte du devis.");
  const summary = v ? summarize(v.total, v.depositBps, i.payments) : null;
  if (!summary || !summary.depositConfirmed) reasons.push("L'acompte d'au moins 50 % n'est pas confirmé par un humain.");
  const a = assess(i.requirements);
  if (a.missingForHandoff.length > 0) reasons.push(`Informations nécessaires non confirmées : ${a.missingForHandoff.join(", ")}.`);
  const open = i.blockers.filter((b) => b.status === "open");
  if (open.length > 0) reasons.push(`Points bloquants ouverts : ${open.map((b) => b.label).join(" ; ")}.`);
  if (!["deposit_confirmed", "ready_for_onboarding", "balance_expected", "paid_in_full"].includes(i.opportunity.status)) reasons.push(`Statut de l'opportunité insuffisant (${i.opportunity.status}).`);
  if (reasons.length > 0 || !v || !summary || !i.decision) return { ready: false, reasons, dossier: null, hash: null, summary };

  const val = (f: string) => i.requirements.find((r) => r.current && r.field === f && r.status === "confirmed")?.value ?? null;
  const features = (val("features") as string[] | null) ?? [];
  const pt = val("project_type") as string;
  const dynamic = DYNAMIC_TYPES.has(pt) || features.some((f) => DYNAMIC_FEATURE.test(f));
  const dossier: OnboardingHandoff = {
    contract: HANDOFF_CONTRACT_VERSION,
    opportunityId: i.opportunity.id,
    businessId: i.opportunity.businessId,
    client: { companyName: v.client.companyName, contactName: v.client.contactName, channels: v.client.channels, sector: v.client.sector },
    quote: { versionId: v.id, number: v.number, version: v.version, contentHash: v.contentHash!, currency: v.currency, total: v.total, validatedAt: v.validatedAt, acceptedAt: i.decision.occurredAt, acceptedBy: i.decision.decidedByName },
    services: v.lines.filter((l) => l.kind === "item").map((l) => ({ code: l.itemCode, label: l.label, quantity: l.quantity, unitAmount: l.unitAmount, billing: l.billing, lineTotal: l.lineTotal })),
    brief: {
      projectType: pt, siteGoal: String(val("site_goal")), pageCount: Number(val("page_count")), languages: (val("languages") as string[]) ?? [], features,
      specialNeeds: (val("special_needs") as string | null) ?? null, deadline: (val("deadline") as string | null) ?? null, budget: val("budget"), urgency: (val("urgency") as string | null) ?? null,
    },
    money: { currency: v.currency, total: v.total, depositBps: v.depositBps, depositRequired: summary.depositRequired, depositConfirmed: summary.confirmedPaid, balanceRemaining: summary.remaining, fullyPaid: summary.fullyPaid },
    technicalRequirements: {
      packageHint: dynamic ? "dynamic" : "static",
      basis: dynamic ? `Type de projet « ${pt} » ou fonctionnalités confirmées nécessitant des données dynamiques.` : "Aucune fonctionnalité confirmée nécessitant une base de données.",
      notes: [
        "Déduit des informations confirmées : l'onboarding le confirme avant tout provisionnement.",
        "Aucun compte, domaine, hébergement ni déploiement n'a été créé par le Sales Manager.",
        ...(summary.fullyPaid ? [] : [`Solde restant à confirmer avant la mise en ligne finale et la livraison : ${summary.remaining} (unités mineures, ${v.currency}).`]),
      ],
    },
    humanValidation: { required: true, status: "pending", validatedAt: null },
  };
  return { ready: true, reasons: [], dossier, hash: hashInput(dossier), summary };
}

/** Empreinte des ENTRÉES (idempotence) : un dossier inchangé ne crée pas de doublon. */
export const handoffSourceHash = (d: OnboardingHandoff): string => hashInput({ c: d.contract, q: d.quote.contentHash, m: d.money, b: d.brief, cl: d.client });
