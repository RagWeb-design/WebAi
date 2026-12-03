import { randomUUID } from "node:crypto";
import { CommandCenterAdmin } from "@/agents/agency-orchestrator/admin";
import { Orchestrator } from "@/agents/agency-orchestrator/orchestrator";
import { OrchestratorRepository } from "@/agents/agency-orchestrator/repository";
import { hashInput, type JobStep } from "@/core/jobs";
import { getDevDb } from "@/db/dev";
import { asRole } from "@/db/role-client";

/**
 * Démonstration HORS LIGNE du centre de contrôle : données entièrement FICTIVES, aucun trafic externe, aucun message, aucun paiement.
 *   npm run demo:command-center            (à lancer APRÈS « npm run demo:onboarding » pour avoir des projets et des paiements fictifs ; serveur Next arrêté)
 *   npm run demo:command-center -- observer   (rend l'identité déclarée « observateur » pour vérifier les restrictions d'affichage)
 * Elle ne fait que ce que font les runners : démarrer et terminer des tâches. Aucun agent n'est exécuté.
 */
async function main(): Promise<void> {
  const mode = process.argv[2] ?? "seed";
  const { db, adminUserId } = await getDevDb();
  const admin = new CommandCenterAdmin(asRole(db, "app_admin", { adminUserId }), adminUserId);

  if (mode === "observer") {
    const other = (await db.query<{ user_id: string }>("select user_id from agency.cmd_members where role = 'super_admin' and user_id <> $1 and active limit 1", [adminUserId])).rows[0];
    if (!other) throw new Error("Aucun autre super administrateur : exécutez d'abord la démonstration sans argument.");
    await new CommandCenterAdmin(asRole(db, "app_admin", { adminUserId: other.user_id }), other.user_id).saveMember({ userId: adminUserId, displayName: "Observateur (démonstration)", role: "observer", active: true });
    process.stdout.write("L'identité déclarée est maintenant « observateur ».\n");
    await db.close(); return;
  }

  const me = await admin.me();
  if (!me.bootstrapped) await admin.bootstrap("Direction (démonstration)");
  const second = (await db.query<{ n: number }>("select count(*)::int n from agency.cmd_members where user_id <> $1", [adminUserId])).rows[0]!.n;
  if (second === 0) {
    const id = randomUUID();
    await db.query("insert into agency.admins (user_id) values ($1)", [id]);
    await admin.saveMember({ userId: id, displayName: "Responsable technique (démonstration)", role: "super_admin", active: true });
  }
  if ((await db.query<{ n: number }>("select count(*)::int n from agency.businesses where name like 'Démo CC %'")).rows[0]!.n > 0) {
    process.stdout.write("Données de démonstration déjà présentes : rien à faire.\n"); await db.close(); return;
  }

  const biz = async (name: string): Promise<string> => (await db.query<{ id: string }>(
    "insert into agency.businesses (source, source_id, name, normalized_name, sector) values ('fixture', $2, $1, lower($1), 'restaurant') returning id", [name, `demo-cc-${randomUUID()}`])).rows[0]!.id;
  const enqueue = async (step: JobStep, businessId: string): Promise<string> => {
    const key = `demo-cc-${randomUUID()}`;
    return (await db.query<{ id: string }>("select agency.enqueue_job($1, $2::uuid, null, '{}'::jsonb, $3, $4, 2) id", [step, businessId, key, hashInput({ key })])).rows[0]!.id;
  };
  const start = async (id: string) => { await db.query("update agency.jobs set status = 'running', attempts = attempts + 1, locked_by = 'demo-worker', lease_until = now() + interval '5 minutes' where id = $1", [id]); };
  const finish = async (id: string, outcome: "done" | "transient" | "permanent" | "needs_human", msg = "Échec fictif") => {
    if (outcome === "done") await db.query("select agency.complete_job($1::uuid)", [id]);
    else await db.query("select agency.fail_job($1::uuid, $2, $3, make_interval(secs => 0))", [id, outcome, msg]);
  };

  const a = await biz("Démo CC Maquis du Port"); const b = await biz("Démo CC Boutique Aïcha"); const c = await biz("Démo CC Garage Kaloum");
  const ok = await enqueue("audit", a); await start(ok); await finish(ok, "done");
  const fail = await enqueue("research", b); await start(fail); await finish(fail, "transient", "Délai dépassé en lisant le site (fictif)"); await start(fail); await finish(fail, "transient", "Délai dépassé en lisant le site (fictif)");
  const human = await enqueue("audit", c); await start(human); await finish(human, "needs_human", "Le site demande une connexion : un humain doit décider (fictif)");
  const held = await enqueue("audit", c);
  await admin.holdJob(held, "Suspendue pour la démonstration");
  await admin.requestDispatch({ step: "audit", businessId: a, priority: 3, reason: "Nouvel audit demandé pour la démonstration" }).catch(() => undefined);

  const r = await new Orchestrator(new OrchestratorRepository(asRole(db, "app_prospecting"))).tick({ workerId: "demo-command-center" });
  process.stdout.write(`Démonstration prête : ouvrez /command-center (${r.skipped ? "passe ignorée" : `${r.monitoring.opened} incident(s) ouvert(s)`} ; aucun envoi, aucun paiement, aucune infrastructure).\n`);
  await db.close();
}
main().catch((e) => { process.stderr.write(`${(e as Error).stack ?? e}\n`); process.exit(1); });
