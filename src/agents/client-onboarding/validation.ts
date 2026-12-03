import { z } from "zod";
import { CHANNELS, DECISIONS, DOC_KINDS, DOC_MIMES, INFO_KEYS, MAX_DOC_BYTES, PHASES, PRIORITIES, TASK_STATUSES, VALIDATION_KINDS } from "./types";

/**
 * Validations côté client et schémas des actes humains. RÈGLE : le silence du client n'est jamais une validation. Une décision n'existe que si elle est
 * explicite, attribuée à une personne nommée, sourcée (canal + preuve) et enregistrée par un humain.
 */
export const interpretSilence = (): { valid: false; decision: null; reason: string } => ({ valid: false, decision: null, reason: "Aucune réponse du client : ce n'est pas une validation." });

const txt = (min: number, max: number) => z.string().trim().min(min).max(max);
const optTxt = (max: number) => z.string().trim().max(max).optional().transform((v) => (v === "" || v === undefined ? undefined : v));

export const clientDecisionSchema = z.object({
  kind: z.enum(VALIDATION_KINDS), itemLabel: txt(1, 200), versionRef: txt(1, 200), specVersionId: z.string().uuid().optional(), decision: z.enum(DECISIONS),
  authorName: txt(2, 120), channel: z.enum(CHANNELS), evidence: txt(10, 2000), comment: optTxt(2000),
  occurredAt: z.coerce.date().optional(),
}).refine((v) => v.kind !== "spec" || v.specVersionId !== undefined, { message: "Une validation du cahier des charges désigne la version exacte." });
export type ClientDecisionInput = z.infer<typeof clientDecisionSchema>;

export const changeRequestSchema = z.object({ description: txt(3, 2000), requestedByName: txt(2, 120), channel: z.enum(CHANNELS) });
export const taskSchema = z.object({
  title: txt(3, 200), description: optTxt(4000), phase: z.enum(PHASES), priority: z.enum(PRIORITIES).default("normal"), ownerName: optTxt(120), dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  acceptance: z.array(txt(2, 300)).min(1).max(20), specRef: optTxt(60), changeRequestId: z.string().uuid().optional(), dependsOn: z.array(z.string().uuid()).max(20).default([]),
});
export const taskStatusSchema = z.object({ status: z.enum(TASK_STATUSES), blockedReason: optTxt(500) }).refine((v) => v.status !== "blocked" || !!v.blockedReason, { message: "Un motif de blocage est exigé." });
export const infoUpdateSchema = z.object({ key: z.enum(INFO_KEYS), value: txt(1, 4000), sourceKind: z.enum(["client_statement", "client_document", "human_entry"]), sourceRef: txt(3, 300), note: optTxt(500) });
export const notApplicableSchema = z.object({ key: z.enum(INFO_KEYS), reason: txt(5, 300) });
export const documentMetaSchema = z.object({ kind: z.enum(DOC_KINDS), infoItemId: z.string().uuid().optional(), note: optTxt(500) });

/** Contrôle d'un fichier déposé : type, taille et nom (le contenu n'est jamais interprété). */
export function checkUpload(f: { name: string; type: string; size: number }): string | null {
  if (!DOC_MIMES.includes(f.type as never)) return "Type de fichier non autorisé (PDF, PNG, JPEG, WebP, texte).";
  if (f.size < 1) return "Fichier vide.";
  if (f.size > MAX_DOC_BYTES) return "Fichier trop volumineux (5 Mo au plus).";
  if (f.name.trim() === "" || f.name.length > 200 || /[\\/\u0000-\u001f]/.test(f.name)) return "Nom de fichier invalide.";
  return null;
}
