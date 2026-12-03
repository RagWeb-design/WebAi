import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashInput } from "@/core/jobs";
import { errorOf, newTestDb, roleClient, type TestDb } from "./helpers/db";
import { addMember, biz, bootstrapSuper, enqueueRaw, prospecting } from "./helpers/command";
import type { CommandCenterAdmin } from "@/agents/agency-orchestrator/admin";
import { acceptedDeal, confirmedPayment } from "./helpers/commercial";

/** Données FICTIVES. Un humain (rôle app_admin) ne peut ni créer, ni voir, ni modifier une tâche `provision`, même acompte confirmé. */
let db: TestDb;
let sup: CommandCenterAdmin;
beforeAll(async () => { db = await newTestDb(); sup = await bootstrapSuper(db); });
afterAll(async () => { await db.close(); });

const admin = () => roleClient(db, "app_admin", { adminUserId: db.adminId });
const production = () => roleClient(db, "app_production");

/** Une tâche `provision` légitimement en file (acompte confirmé), créée par le rôle de production. */
async function provisionJob(): Promise<string> {
  const b = await biz(db, `Client ${randomUUID().slice(0, 6)}`);
  const deal = await acceptedDeal(db, b);
  await confirmedPayment(db, deal, 500_000);
  const key = `prov-${randomUUID()}`;
  const r = await production().query<{ id: string }>("select agency.enqueue_job('provision', $1, null, '{}'::jsonb, $2, $3) id", [b, key, hashInput({ key })]);
  return r.rows[0]!.id;
}

describe("Command Center : un humain n'atteint jamais `provision`", () => {
  it("le rôle de production crée la tâche (acompte confirmé) ; un humain ne la voit pas", async () => {
    const id = await provisionJob();
    expect((await production().query("select 1 from agency.jobs where id = $1", [id])).rows).toHaveLength(1);
    expect((await admin().query("select 1 from agency.jobs where id = $1", [id])).rows).toHaveLength(0);
    expect((await admin().query("select 1 from agency.jobs where step = 'provision'")).rows).toHaveLength(0);
  });
  it("un humain ne crée aucune tâche : ni `provision` (acompte confirmé ou non), ni une autre étape", async () => {
    const b = await biz(db, "Sans acompte");
    const deal = await acceptedDeal(db, b);
    const insert = (step: string) => admin().query("select agency.enqueue_job($1, $2, null, '{}'::jsonb, $3, $4)", [step, b, `h-${randomUUID()}`, "a".repeat(64)]);
    expect(await errorOf(() => insert("provision"))).toMatch(/permission denied|row-level security/i);
    await confirmedPayment(db, deal, 500_000);                         // acompte maintenant confirmé : la garde financière serait satisfaite…
    expect(await errorOf(() => insert("provision"))).toMatch(/permission denied|row-level security/i);   // …mais le droit de création n'existe pas
    expect(await errorOf(() => insert("audit"))).toMatch(/permission denied|row-level security/i);
    expect(await errorOf(() => admin().query("insert into agency.jobs (step, idempotency_key, input_hash) values ('provision', 'x-direct', $1)", ["b".repeat(64)]))).toMatch(/permission denied|row-level security/i);
  });
  it("un humain ne modifie, n'annule, ne suspend, ne réclame ni ne termine une tâche `provision`", async () => {
    const id = await provisionJob();
    for (const sql of [
      "update agency.jobs set status = 'cancelled' where id = $1 returning id",
      "update agency.jobs set status = 'done' where id = $1 returning id",
      "update agency.jobs set payload = '{\"cible\":\"autre\"}'::jsonb where id = $1 returning id",
      "update agency.jobs set available_at = 'infinity' where id = $1 returning id",
    ]) {
      const r = await admin().query(sql, [id]);          // la RLS filtre la ligne : aucune ligne renvoyée (donc modifiée), aucune erreur
      expect(r.rows, sql).toHaveLength(0);
    }
    expect((await admin().query("select * from agency.claim_job(array['provision'], 'humain')")).rows).toHaveLength(0);
    const after = (await production().query<{ status: string; payload: unknown }>("select status, payload from agency.jobs where id = $1", [id])).rows[0]!;
    expect(after.status).toBe("queued");
    expect(after.payload).toEqual({});
  });
  it("un humain ne peut pas faire basculer une tâche existante vers `provision`", async () => {
    const b = await biz(db, "Bascule");
    const id = await enqueueRaw(db, "audit", b);
    expect(await errorOf(() => admin().query("update agency.jobs set step = 'provision' where id = $1", [id]))).toMatch(/réécrit|row-level security|permission denied/i);
    expect((await prospecting(db).query<{ step: string }>("select step from agency.jobs where id = $1", [id])).rows[0]!.step).toBe("audit");
  });
});

describe("Command Center : les autres actions humaines sur la file restent possibles", () => {
  it("annuler, suspendre et reprendre une tâche ordinaire (droit tasks.control) fonctionnent encore", async () => {
    const b = await biz(db, "Ordinaire");
    const held = (await enqueueRaw(db, "audit", b))!;
    await sup.holdJob(held, "Suspension de contrôle");
    expect((await prospecting(db).query<{ available_at: string }>("select available_at::text from agency.jobs where id = $1", [held])).rows[0]!.available_at).toMatch(/infinity/);
    await sup.releaseJob(held);
    await sup.cancelJob(held, "Annulation de contrôle");
    expect((await prospecting(db).query<{ status: string }>("select status from agency.jobs where id = $1", [held])).rows[0]!.status).toBe("cancelled");
  });
  it("un membre sans droit tasks.control ne peut toujours rien sur une tâche ordinaire", async () => {
    const observer = await addMember(db, "observer");
    const id = (await enqueueRaw(db, "audit", await biz(db, "Observée")))!;
    await expect(observer.cancelJob(id, "Sans droit")).rejects.toThrow();
  });
  it("la relance d'une tâche `provision` est introuvable pour un humain (et refusée par les règles)", async () => {
    const id = await provisionJob();
    await expect(sup.relaunch(id, "Tentative interdite")).rejects.toThrow(/introuvable/i);
  });
});
