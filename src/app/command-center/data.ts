import { CommandCenterAdmin, ForbiddenError } from "@/agents/agency-orchestrator/admin";
import { can } from "@/agents/agency-orchestrator/policies";
import { CommandCenterRepository, OrchestratorRepository } from "@/agents/agency-orchestrator/repository";
import type { Actor, Permission } from "@/agents/agency-orchestrator/types";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";

/**
 * Accès aux données du centre de contrôle.
 *  - LECTURE : rôle `app_prospecting` (aucun droit d'écriture sur les modules).
 *  - ACTES HUMAINS : rôle `app_admin` avec l'identité DÉCLARÉE dans la base. Ce n'est PAS une authentification : tant qu'elle n'est pas construite,
 *    ne jamais exposer ce tableau de bord publiquement. Les rôles préparent cette authentification, ils ne la remplacent pas.
 */
export async function reader(): Promise<CommandCenterRepository> {
  const { db } = await getAppDb();
  return new CommandCenterRepository(asRole(db, "app_prospecting"));
}
export async function orchestratorRepo(): Promise<OrchestratorRepository> {
  const { db } = await getAppDb();
  return new OrchestratorRepository(asRole(db, "app_prospecting"));
}
export async function human(): Promise<CommandCenterAdmin> {
  const { db, adminUserId } = await getAppDb();
  const sender = { agencyName: process.env["OUTREACH_AGENCY_NAME"] ?? null, senderName: process.env["OUTREACH_SENDER_NAME"] ?? null };
  return new CommandCenterAdmin(asRole(db, "app_admin", { adminUserId }), adminUserId, sender);
}

export interface Session { admin: CommandCenterAdmin; read: CommandCenterRepository; me: Actor & { bootstrapped: boolean } }
export async function session(): Promise<Session> {
  const [admin, read] = await Promise.all([human(), reader()]);
  return { admin, read, me: await admin.me() };
}
export const allowed = (s: Session, p: Permission): boolean => can(s.me.role, p);

/** Une tentative interdite est consignée (historique) et signalée comme incident de sécurité. */
export async function reportForbidden(e: ForbiddenError, userId: string): Promise<void> {
  const repo = await orchestratorRepo();
  await repo.recordIncident({ fingerprint: `forbidden:${userId}:${e.permission}`, source: "forbidden_attempt", severity: "medium", title: `Opération refusée : droit « ${e.permission} » manquant`, detail: "Tentative d'une action sans le droit requis (refusée, rien n'a été modifié)." });
}
export { ForbiddenError };
