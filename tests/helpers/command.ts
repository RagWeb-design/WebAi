import { randomUUID } from "node:crypto";
import { CommandCenterAdmin } from "@/agents/agency-orchestrator/admin";
import { Orchestrator } from "@/agents/agency-orchestrator/orchestrator";
import { CommandCenterRepository, OrchestratorRepository } from "@/agents/agency-orchestrator/repository";
import type { Role } from "@/agents/agency-orchestrator/types";
import { hashInput, type JobStep } from "@/core/jobs";
import { prospecting } from "./builder-db";
import { insertBusiness, roleClient, type TestDb } from "./db";

/** Données FICTIVES : aucun client, aucun paiement réel, aucun envoi. */
export const cmdRead = (db: TestDb) => new CommandCenterRepository(prospecting(db));
export const cmdOrch = (db: TestDb) => new OrchestratorRepository(prospecting(db));
export const cmdAdmin = (db: TestDb, userId: string = db.adminId) => new CommandCenterAdmin(roleClient(db, "app_admin", { adminUserId: userId }), userId);
export const cmdBrain = (db: TestDb) => new Orchestrator(cmdOrch(db));

/** L'humain déclaré du test devient super administrateur (amorçage). */
export async function bootstrapSuper(db: TestDb): Promise<CommandCenterAdmin> {
  const a = cmdAdmin(db);
  await a.bootstrap("Administrateur Test");
  return a;
}
/** Déclare un autre humain (dans agency.admins) puis lui donne un rôle, via le super administrateur. */
export async function addMember(db: TestDb, role: Role, name = `Membre ${role}`): Promise<CommandCenterAdmin> {
  const id = randomUUID();
  await db.query("insert into agency.admins (user_id) values ($1)", [id]);
  await cmdAdmin(db).saveMember({ userId: id, displayName: name, role, active: true });
  return cmdAdmin(db, id);
}
export async function enqueueRaw(db: TestDb, step: JobStep, businessId: string | null, key = `k-${randomUUID()}`, payload: Record<string, unknown> = {}): Promise<string | null> {
  const r = await db.query<{ id: string | null }>("select agency.enqueue_job($1, $2::uuid, null, $3::jsonb, $4, $5) id", [step, businessId, JSON.stringify(payload), key, hashInput({ key })]);
  return r.rows[0]!.id;
}
export const biz = (db: TestDb, name = "Maison Exemple", over: Record<string, unknown> = {}) => insertBusiness(db, { name, normalized_name: name.toLowerCase(), ...over });
/** Démarre une tâche PRÉCISE comme le ferait un runner (statut « en cours », une tentative de plus), pour des scénarios déterministes. */
export async function startJob(db: TestDb, id: string): Promise<void> {
  const r = await db.query("update agency.jobs set status = 'running', attempts = attempts + 1, locked_by = 'test-worker', lease_until = now() + interval '5 minutes' where id = $1 and status = 'queued' returning id", [id]);
  if (r.rows.length === 0) throw new Error("tâche non démarrable");
}
/** Démarre puis termine une tâche précise : réussie, ou en échec avec la classe d'erreur donnée (les essais restants la remettent en file). */
export async function runJob(db: TestDb, id: string, outcome: "done" | "transient" | "permanent" | "needs_human", message = "Échec de test"): Promise<void> {
  await startJob(db, id);
  const p = prospecting(db);
  if (outcome === "done") await p.query("select agency.complete_job($1::uuid)", [id]);
  else await p.query("select agency.fail_job($1::uuid, $2, $3, make_interval(secs => 0))", [id, outcome, message]);
}
export { prospecting };
