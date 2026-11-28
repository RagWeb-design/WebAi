import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hashInput } from "@/core/jobs";
import { errorOf, insertBusiness, newTestDb, type TestDb } from "./helpers/db";

let db: TestDb;
beforeAll(async () => {
  db = await newTestDb();
});
beforeEach(async () => {
  await db.query("delete from agency.jobs"); // chaque test part d'une file vide
});
afterAll(async () => {
  await db.close();
});

const enqueue = async (step: string, key: string, business: string | null = null, max = 3) =>
  (
    await db.query<{ id: string | null }>("select agency.enqueue_job($1, $2, null, '{}'::jsonb, $3, $4, $5) as id", [
      step,
      business,
      key,
      hashInput({ key }),
      max,
    ])
  ).rows[0]!.id;

const claim = async (steps: string[], worker = "w1") =>
  (await db.as("app_prospecting", () => db.query<{ id: string; status: string; attempts: number; locked_by: string }>("select * from agency.claim_job($1::text[], $2)", [steps, worker]))).rows;

const jobState = async (id: string) =>
  (await db.query<{ status: string; attempts: number; error_class: string | null }>("select status, attempts, error_class from agency.jobs where id = $1", [id])).rows[0]!;

describe("file de tâches : idempotence", () => {
  it("ne met pas deux fois en file la même clé, tant que la tâche est en file, en cours ou terminée", async () => {
    const key = `idem-${randomUUID()}`;
    const first = await enqueue("discover", key);
    expect(first).toBeTruthy();
    expect(await enqueue("discover", key)).toBeNull(); // en file

    const [job] = await claim(["discover"]);
    expect(job?.id).toBe(first);
    expect(await enqueue("discover", key)).toBeNull(); // en cours

    await db.query("select agency.complete_job($1)", [first]);
    expect(await enqueue("discover", key)).toBeNull(); // terminée : jamais rejouée
  });

  it("permet de relancer une tâche échouée avec la même clé", async () => {
    const key = `retry-${randomUUID()}`;
    const id = (await enqueue("audit", key, null, 1))!;
    await claim(["audit"]);
    await db.query("select agency.fail_job($1, 'permanent', 'entrée invalide')", [id]);
    expect((await jobState(id)).status).toBe("failed");
    expect(await enqueue("audit", key)).toBeTruthy();
  });
});

describe("file de tâches : réclamation", () => {
  it("réclame une tâche à la fois, la plus ancienne d'abord, uniquement parmi les étapes demandées", async () => {
    const a = (await enqueue("research", `q-${randomUUID()}`))!;
    const b = (await enqueue("research", `q-${randomUUID()}`))!;
    await enqueue("build_demo", `q-${randomUUID()}`);

    const first = await claim(["research"]);
    expect(first).toHaveLength(1);
    expect(first[0]!.id).toBe(a);
    expect(first[0]).toMatchObject({ status: "running", attempts: 1, locked_by: "w1" });

    const second = await claim(["research"], "w2");
    expect(second.map((j) => j.id)).toEqual([b]);
    expect(await claim(["research"])).toEqual([]);
  });

  it("ne réclame pas une tâche dont la date de disponibilité n'est pas atteinte", async () => {
    const id = (await enqueue("follow_up", `later-${randomUUID()}`))!;
    await db.query("update agency.jobs set available_at = now() + interval '1 hour' where id = $1", [id]);
    expect(await claim(["follow_up"])).toEqual([]);
    await db.query("update agency.jobs set available_at = now() where id = $1", [id]);
    expect((await claim(["follow_up"])).map((j) => j.id)).toEqual([id]);
  });
});

describe("file de tâches : échecs et reprise", () => {
  it("remet en file une erreur transitoire tant qu'il reste des essais, puis échoue", async () => {
    const id = (await enqueue("draft_outreach", `tr-${randomUUID()}`, null, 2))!;
    await claim(["draft_outreach"]);
    await db.query("select agency.fail_job($1, 'transient', 'réseau', interval '0 seconds')", [id]);
    expect(await jobState(id)).toMatchObject({ status: "queued", attempts: 1, error_class: "transient" });

    await claim(["draft_outreach"]);
    await db.query("select agency.fail_job($1, 'transient', 'réseau', interval '0 seconds')", [id]);
    expect(await jobState(id)).toMatchObject({ status: "failed", attempts: 2 }); // essais épuisés
  });

  it("n'insiste pas sur une erreur permanente et signale une erreur à traiter par un humain", async () => {
    const perm = (await enqueue("audit", `pm-${randomUUID()}`))!;
    await claim(["audit"]);
    await db.query("select agency.fail_job($1, 'permanent', 'x')", [perm]);
    expect((await jobState(perm)).status).toBe("failed");

    const human = (await enqueue("audit", `hm-${randomUUID()}`))!;
    await claim(["audit"]);
    await db.query("select agency.fail_job($1, 'needs_human', 'secteur ambigu')", [human]);
    expect((await jobState(human)).status).toBe("needs_human");
  });

  it("remet en file les tâches dont le bail a expiré (travailleur interrompu), sans toucher aux autres", async () => {
    const dead = (await enqueue("purge_demo", `dead-${randomUUID()}`))!;
    const alive = (await enqueue("purge_demo", `alive-${randomUUID()}`))!;
    await claim(["purge_demo"], "mort");
    await claim(["purge_demo"], "vivant");
    await db.query("update agency.jobs set lease_until = now() - interval '1 minute' where id = $1", [dead]);

    const n = (await db.query<{ n: number }>("select agency.requeue_expired_jobs() as n")).rows[0]!.n;
    expect(n).toBe(1);
    expect((await jobState(dead)).status).toBe("queued");
    expect((await jobState(alive)).status).toBe("running");
  });

  it("n'expose jamais un travail « en cours » sans bail", async () => {
    const id = (await enqueue("research", `lease-${randomUUID()}`))!;
    expect(await errorOf(() => db.query("update agency.jobs set status = 'running' where id = $1", [id]))).toMatch(/check/i);
  });
});

describe("effacement d'un prospect", () => {
  it("supprime ses tâches et reste possible malgré le journal en ajout seul (identifiants opaques conservés)", async () => {
    const biz = await insertBusiness(db);
    await enqueue("audit", `casc-${randomUUID()}`, biz);
    await db.query("select agency.log_event('x.test', $1, '{\"note\":\"sans donnée personnelle\"}'::jsonb)", [biz]);
    expect(await errorOf(() => db.query("delete from agency.businesses where id = $1", [biz]))).toBeNull();
    expect((await db.query("select 1 from agency.jobs where business_id = $1", [biz])).rows).toEqual([]);
    const ev = await db.query<{ business_id: string }>("select business_id from agency.events where type = 'x.test' order by id desc limit 1");
    expect(ev.rows[0]!.business_id).toBe(biz); // identifiant opaque : plus aucune ligne ne lui correspond
  });
});
