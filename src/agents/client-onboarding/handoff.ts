import { z } from "zod";
import { HANDOFF_CONTRACT_VERSION, type OnboardingHandoff } from "@/agents/sales-manager/handoff";

/**
 * Lecture du contrat `onboarding-handoff/1.0` produit par le Sales Manager. Le dossier est LU, jamais corrigé : s'il est incomplet ou d'une autre version,
 * l'accueil est refusé. Aucune valeur n'est inventée pour combler un champ absent.
 */
export { HANDOFF_CONTRACT_VERSION };
export type { OnboardingHandoff };

const nonEmpty = z.string().trim().min(1);
const schema = z.object({
  contract: z.literal(HANDOFF_CONTRACT_VERSION),
  opportunityId: z.string().uuid(),
  businessId: z.string().uuid(),
  client: z.object({
    companyName: nonEmpty, contactName: z.string().nullable(), sector: z.string().nullable(),
    channels: z.array(z.object({ channel: nonEmpty, value: nonEmpty })).min(1),
  }),
  quote: z.object({
    versionId: z.string().uuid(), number: nonEmpty, version: z.number().int().min(1), contentHash: z.string().regex(/^[0-9a-f]{64}$/), currency: z.string().length(3),
    total: z.number().int().positive(), validatedAt: z.string().nullable(), acceptedAt: z.string().nullable(), acceptedBy: z.string().nullable(),
  }),
  services: z.array(z.object({ code: z.string().nullable(), label: nonEmpty, quantity: z.number().positive(), unitAmount: z.number().int().min(0), billing: z.string(), lineTotal: z.number().int() })).min(1),
  brief: z.object({
    projectType: nonEmpty, siteGoal: nonEmpty, pageCount: z.number().int().min(1), languages: z.array(nonEmpty).min(1), features: z.array(z.string()),
    specialNeeds: z.string().nullable(), deadline: z.string().nullable(), budget: z.unknown().nullable(), urgency: z.string().nullable(),
  }),
  money: z.object({ currency: z.string().length(3), total: z.number().int().positive(), depositBps: z.number().int().min(5000).max(10000), depositRequired: z.number().int().positive(), depositConfirmed: z.number().int().min(0), balanceRemaining: z.number().int().min(0), fullyPaid: z.boolean() }),
  technicalRequirements: z.object({ packageHint: z.enum(["static", "dynamic"]), basis: z.string(), notes: z.array(z.string()) }),
  humanValidation: z.object({ required: z.literal(true), status: z.enum(["pending", "validated"]), validatedAt: z.string().nullable() }),
});

export type ParsedHandoff = { ok: true; dossier: OnboardingHandoff } | { ok: false; reasons: string[] };

export function parseHandoff(raw: unknown): ParsedHandoff {
  const r = schema.safeParse(raw);
  if (r.success) return { ok: true, dossier: r.data as unknown as OnboardingHandoff };
  return { ok: false, reasons: r.error.issues.map((i) => `${i.path.join(".") || "dossier"} : ${i.message}`).slice(0, 12) };
}
