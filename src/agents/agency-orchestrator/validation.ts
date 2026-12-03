import { z } from "zod";
import { JOB_STEPS } from "@/core/jobs";
import { APPROVAL_DECISIONS, INCIDENT_SOURCES, INCIDENT_STATUSES, ROLES, SEVERITIES } from "./types";

const uuid = z.string().uuid();
const reasonText = (min: number, max: number) => z.string().trim().min(min, `Au moins ${min} caractères.`).max(max);
export const dispatchSchema = z.object({
  step: z.enum(JOB_STEPS), businessId: uuid, priority: z.coerce.number().int().min(1).max(9).default(5), reason: reasonText(5, 500),
  afterDispatchId: uuid.optional(), confirm: z.literal("yes"),
});
export const relaunchSchema = z.object({ jobId: uuid, reason: reasonText(5, 500), confirm: z.literal("yes") });
export const jobControlSchema = z.object({ jobId: uuid, reason: reasonText(5, 500), confirm: z.literal("yes") });
export const decisionSchema = z.object({
  type: z.enum(["build_review", "outreach_message", "quote_version", "handoff", "spec_version"]), objectId: uuid, version: z.string().min(4).max(200),
  decision: z.enum(APPROVAL_DECISIONS), reason: z.string().trim().max(1000).optional().transform((v) => (v ? v : undefined)), confirm: z.literal("yes"),
}).refine((d) => d.decision === "approved" || d.decision === "released" || (d.reason?.length ?? 0) >= 5, { message: "Un motif est exigé (5 caractères).", path: ["reason"] });
export const incidentCreateSchema = z.object({ title: reasonText(3, 200), detail: z.string().trim().max(2000).optional(), severity: z.enum(SEVERITIES), step: z.enum(JOB_STEPS).optional() });
export const incidentActionSchema = z.object({ incidentId: uuid, body: z.string().trim().max(1000).optional() });
export const incidentResolveSchema = z.object({ incidentId: uuid, note: reasonText(5, 1000) });
export const incidentAssignSchema = z.object({ incidentId: uuid, assignee: z.union([uuid, z.literal("")]) });
export const incidentCommentSchema = z.object({ incidentId: uuid, body: reasonText(2, 2000) });
export const memberSchema = z.object({ userId: uuid, displayName: reasonText(2, 120), role: z.enum(ROLES), active: z.enum(["true", "false"]).transform((v) => v === "true") });
export const incidentFilterSchema = z.object({
  status: z.enum(INCIDENT_STATUSES).optional(), severity: z.enum(SEVERITIES).optional(), source: z.enum(INCIDENT_SOURCES).optional(), q: z.string().trim().max(100).optional(),
});
export const periodSchema = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
