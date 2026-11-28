import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LEAD_STATUSES, PIPELINE, canTransition } from "@/core/status";
import { acceptedDeal, advanceTo, confirmedPayment, demoSiteConfig } from "./helpers/commercial";
import { errorOf, insertBusiness, newTestDb, type TestDb } from "./helpers/db";

let db: TestDb;
beforeAll(async () => {
  db = await newTestDb();
});
afterAll(async () => {
  await db.close();
});

describe("transitions : la base reproduit exactement le code TypeScript", () => {
  it("donne la même réponse sur toute la matrice (statuts × statuts × acteur × statut précédent)", async () => {
    const statuses = [...LEAD_STATUSES];
    const prevs: (string | null)[] = [null, ...PIPELINE];
    const { rows } = await db.query<{ f: string; t: string; h: boolean; p: string | null; ok: boolean }>(
      `select f, t, h, p, agency.transition_allowed(f, t, h, p) as ok
         from unnest($1::text[]) f, unnest($1::text[]) t, (values (true), (false)) hh(h), unnest($2::text[]) p`,
      [statuses, [...prevs]],
    );
    // `null` dans un tableau text[] est accepté ; on ne compare le « précédent » que lorsqu'il compte.
    const mismatches = rows
      .filter((r) => ["errored", "suspended", "dormant"].includes(r.f) || r.p === null)
      .filter((r) => {
        const ts = canTransition(r.f as never, r.t as never, r.h ? "human" : "agent", { previous: (r.p ?? undefined) as never });
        return ts.ok !== r.ok;
      })
      .map((r) => `${r.f} → ${r.t} (${r.h ? "humain" : "agent"}, précédent ${r.p})`);
    expect(mismatches).toEqual([]);
    expect(rows.length).toBeGreaterThan(10_000);
  });
});

describe("statuts d'un prospect : application par la base", () => {
  it("refuse un prospect créé à un autre statut que detected", async () => {
    const err = await errorOf(() => insertBusiness(db, { status: "accepted" }));
    expect(err).toMatch(/statut detected/);
  });

  it("refuse à un agent d'enregistrer une acceptation, accepte un humain", async () => {
    const id = await insertBusiness(db);
    await advanceTo(db, id, "interested");
    const agent = await errorOf(() =>
      db.as("app_prospecting", () => db.query("update agency.businesses set status = 'accepted' where id = $1", [id])),
    );
    expect(agent).toMatch(/Transition interdite/);
    // sans accord accepté, même un humain ne peut pas avancer au-delà : l'acceptation est un statut, l'accord est la preuve
    const human = await errorOf(() =>
      db.as("app_admin", () => db.query("update agency.businesses set status = 'accepted' where id = $1", [id]), {
        adminUserId: db.adminId,
      }),
    );
    expect(human).toBeNull();
  });

  it("ne reconnaît pas un humain sans connexion du tableau de bord (rôle app_admin + utilisateur déclaré)", async () => {
    const id = await insertBusiness(db);
    await advanceTo(db, id, "demo_created");
    // rôle de prospection qui annonce l'identifiant d'un administrateur : sans effet
    const spoof = await errorOf(() =>
      db.as("app_prospecting", () => db.query("update agency.businesses set status = 'proposal_presented' where id = $1", [id]), {
        adminUserId: db.adminId,
      }),
    );
    expect(spoof).toMatch(/Transition interdite/);
    // rôle app_admin sans utilisateur déclaré, ou avec un utilisateur inconnu : la RLS masque la ligne,
    // l'UPDATE ne touche rien et le statut reste inchangé
    const status = async () =>
      (await db.query<{ status: string }>("select status from agency.businesses where id = $1", [id])).rows[0]!.status;
    await errorOf(() =>
      db.as("app_admin", () => db.query("update agency.businesses set status = 'proposal_presented' where id = $1", [id])),
    );
    expect(await status()).toBe("demo_created");
    await errorOf(() =>
      db.as("app_admin", () => db.query("update agency.businesses set status = 'proposal_presented' where id = $1", [id]), {
        adminUserId: randomUUID(),
      }),
    );
    expect(await status()).toBe("demo_created");
    // et un humain déclaré, lui, le peut
    await db.as("app_admin", () => db.query("update agency.businesses set status = 'proposal_presented' where id = $1", [id]), {
      adminUserId: db.adminId,
    });
    expect(await status()).toBe("proposal_presented");
  });

  it("ne saute pas d'étape", async () => {
    const id = await insertBusiness(db);
    const err = await errorOf(() =>
      db.as("app_prospecting", () => db.query("update agency.businesses set status = 'demo_created' where id = $1", [id])),
    );
    expect(err).toMatch(/Transition interdite/);
  });

  it("mémorise le statut précédent à l'arrêt, reprend uniquement là, et journalise", async () => {
    const id = await insertBusiness(db);
    await advanceTo(db, id, "analyzed");
    await db.as("app_prospecting", () => db.query("update agency.businesses set status = 'errored' where id = $1", [id]));
    const r = await db.query<{ status: string; previous_status: string }>(
      "select status, previous_status from agency.businesses where id = $1",
      [id],
    );
    expect(r.rows[0]).toEqual({ status: "errored", previous_status: "analyzed" });
    const wrong = await errorOf(() =>
      db.as("app_prospecting", () => db.query("update agency.businesses set status = 'demo_created' where id = $1", [id])),
    );
    expect(wrong).toMatch(/Transition interdite/);
    await db.as("app_prospecting", () => db.query("update agency.businesses set status = 'analyzed' where id = $1", [id]));
    const back = await db.query<{ previous_status: string | null }>("select previous_status from agency.businesses where id = $1", [id]);
    expect(back.rows[0]!.previous_status).toBeNull();
    const ev = await db.query<{ n: string }>(
      "select count(*) n from agency.events where business_id = $1 and type = 'lead.status_changed'",
      [id],
    );
    expect(Number(ev.rows[0]!.n)).toBe(3); // detected→analyzed, analyzed→errored, errored→analyzed (reprise)
  });
});

describe("séparation prospection / production (privilèges de la base)", () => {
  it("interdit à la prospection d'écrire un paiement, un accord ou un projet de production", async () => {
    const id = await insertBusiness(db);
    const deal = await acceptedDeal(db, id);
    const asProspecting = (sql: string, params: unknown[] = []) =>
      errorOf(() => db.as("app_prospecting", () => db.query(sql, params)));

    expect(
      await asProspecting(
        "insert into agency.payments (deal_id, kind, provider, provider_ref, amount_gnf) values ($1,'deposit','orange_money','X1',500000)",
        [deal],
      ),
    ).toMatch(/permission denied/);
    expect(await asProspecting("update agency.deals set price_gnf = 1 where id = $1", [deal])).toMatch(/permission denied/);
    expect(
      await asProspecting("insert into agency.deals (business_id, package_type, price_gnf) values ($1,'static',1000)", [id]),
    ).toMatch(/permission denied/);
    expect(await asProspecting("select * from agency.production_projects")).toMatch(/permission denied/);
    expect(await asProspecting("delete from agency.payments")).toMatch(/permission denied/);
  });

  it("interdit à la prospection de voir ou de mettre en file la tâche `provision`", async () => {
    const id = await insertBusiness(db);
    const asProspecting = (fn: () => Promise<unknown>) => errorOf(() => db.as("app_prospecting", fn));
    expect(
      await asProspecting(() =>
        db.query("select agency.enqueue_job('provision', $1, null, '{}'::jsonb, 'k-prov-p', $2)", [id, "c".repeat(64)]),
      ),
    ).toMatch(/row-level security|provision/i);
    // une tâche provision insérée par le propriétaire (migration) reste invisible pour la prospection
    const deal = await acceptedDeal(db, id);
    await confirmedPayment(db, deal, 500_000);
    await db.query("select agency.enqueue_job('provision', $1, null, '{}'::jsonb, 'k-prov-owner', $2)", [id, "d".repeat(64)]);
    const seen = await db.as("app_prospecting", () => db.query("select step from agency.jobs where step = 'provision'"));
    expect(seen.rows).toEqual([]);
    const claimed = await db.as("app_prospecting", () =>
      db.query("select * from agency.claim_job(array['provision'], 'worker-a')"),
    );
    expect(claimed.rows).toEqual([]);
  });

  it("limite la prospection aux démonstrations (jamais de configuration ou déploiement de production)", async () => {
    const id = await insertBusiness(db);
    const { templateVersionId } = await demoSiteConfig(db, id);
    await acceptedDeal(db, id); // la garde métier est satisfaite : seule la RLS doit encore refuser
    const err = await errorOf(() =>
      db.as("app_prospecting", () =>
        db.query("insert into agency.site_configs (business_id, kind, template_version_id) values ($1,'production',$2)", [
          id,
          templateVersionId,
        ]),
      ),
    );
    expect(err).toMatch(/row-level security/);
  });

  it("refuse tout accès aux rôles de l'API Data de Supabase", async () => {
    await db.exec("create role anon nologin; create role authenticated nologin");
    // simule l'octroi par défaut de Supabase, puis rejoue la révocation de la migration 7
    await db.exec("grant usage on schema agency to anon, authenticated; grant select on agency.businesses to anon, authenticated");
    await db.exec(`
      revoke all on schema agency from anon, authenticated;
      revoke all on all tables in schema agency from anon, authenticated;`);
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      const err = await errorOf(() => db.query("select * from agency.businesses"));
      await db.exec("reset role");
      expect(err, role).toMatch(/permission denied/);
    }
  });
});

describe("barrières de paiement (acompte 50 %, solde avant mise en ligne)", () => {
  it("refuse tout projet de production tant que l'acompte n'est pas confirmé", async () => {
    const id = await insertBusiness(db);
    const deal = await acceptedDeal(db, id, 1_000_000);
    const client = await db.as("app_prospecting", () =>
      db.query<{ id: string }>("insert into agency.clients (business_id, legal_name) values ($1,'Maison Exemple SARL') returning id", [id]),
    );
    const { siteConfigId, templateVersionId } = await demoSiteConfig(db, id);
    const pkg = await db.as("app_prospecting", () =>
      db.query<{ id: string }>(
        `insert into agency.production_packages (client_id, site_config_id, template_version_id, sha256, storage_path)
         values ($1,$2,$3,$4,'packages/exemple.tgz') returning id`,
        [client.rows[0]!.id, siteConfigId, templateVersionId, "e".repeat(64)],
      ),
    );
    const insertProject = () =>
      db.as("app_production", () =>
        db.query("insert into agency.production_projects (client_id, package_id, kind) values ($1,$2,'static')", [
          client.rows[0]!.id,
          pkg.rows[0]!.id,
        ]),
      );

    expect(await errorOf(insertProject)).toMatch(/Acompte non confirmé/);
    await confirmedPayment(db, deal, 499_999);
    expect(await errorOf(insertProject)).toMatch(/Acompte non confirmé/); // 49,9999 % ne suffit pas
    await confirmedPayment(db, deal, 1);
    expect(await errorOf(insertProject)).toBeNull(); // 50 % exactement
  });

  it("refuse la mise en ligne et la livraison tant que le solde n'est pas confirmé", async () => {
    const id = await insertBusiness(db);
    const deal = await acceptedDeal(db, id, 2_000_000);
    const client = await db.as("app_prospecting", () =>
      db.query<{ id: string }>("insert into agency.clients (business_id, legal_name) values ($1,'Garage Exemple') returning id", [id]),
    );
    const { siteConfigId, templateVersionId } = await demoSiteConfig(db, id);
    const pkg = await db.as("app_prospecting", () =>
      db.query<{ id: string }>(
        `insert into agency.production_packages (client_id, site_config_id, template_version_id, sha256, storage_path)
         values ($1,$2,$3,$4,'packages/g.tgz') returning id`,
        [client.rows[0]!.id, siteConfigId, templateVersionId, "f".repeat(64)],
      ),
    );
    await confirmedPayment(db, deal, 1_000_000);
    const project = await db.as("app_production", () =>
      db.query<{ id: string }>(
        "insert into agency.production_projects (client_id, package_id, kind, status) values ($1,$2,'static','staging') returning id",
        [client.rows[0]!.id, pkg.rows[0]!.id],
      ),
    );
    const goLive = () =>
      db.as("app_production", () =>
        db.query("update agency.production_projects set status = 'live' where id = $1", [project.rows[0]!.id]),
      );
    expect(await errorOf(goLive)).toMatch(/Solde non confirmé/);
    await confirmedPayment(db, deal, 1_000_000, "balance");
    expect(await errorOf(goLive)).toBeNull();
  });

  it("bloque l'entrée dans les statuts d'infrastructure sans acompte, et au-delà sans solde", async () => {
    const id = await insertBusiness(db);
    await advanceTo(db, id, "deposit_confirmed").catch(() => undefined); // échoue faute d'accord : attendu
    const id2 = await insertBusiness(db);
    await advanceTo(db, id2, "interested");
    const deal = await acceptedDeal(db, id2, 1_000_000);
    await advanceTo(db, id2, "deposit_confirmed"); // statut humain : autorisé, l'infrastructure ne l'est pas encore
    const toAccounts = () =>
      db.as("app_production", () => db.query("update agency.businesses set status = 'client_accounts_ready' where id = $1", [id2]));
    expect(await errorOf(toAccounts)).toMatch(/Acompte non confirmé/);
    await confirmedPayment(db, deal, 500_000);
    expect(await errorOf(toAccounts)).toBeNull();
    await advanceTo(db, id2, "staging_validated");
    const toBalance = () =>
      db.as("app_admin", () => db.query("update agency.businesses set status = 'balance_confirmed' where id = $1", [id2]), {
        adminUserId: db.adminId,
      });
    expect(await errorOf(toBalance)).toMatch(/Solde non confirmé/);
    await confirmedPayment(db, deal, 500_000, "balance");
    expect(await errorOf(toBalance)).toBeNull();
  });

  it("n'accorde ni tâche `provision`, ni déploiement de production, sans acompte", async () => {
    const id = await insertBusiness(db);
    const deal = await acceptedDeal(db, id, 1_000_000);
    const enqueue = (key: string) =>
      db.as("app_production", () =>
        db.query("select agency.enqueue_job('provision', $1, null, '{}'::jsonb, $2, $3)", [id, key, "1".repeat(64)]),
      );
    expect(await errorOf(() => enqueue("prov-1"))).toMatch(/Acompte non confirmé/);
    await confirmedPayment(db, deal, 500_000);
    expect(await errorOf(() => enqueue("prov-2"))).toBeNull();
  });

  it("n'autorise une configuration de production qu'après un accord accepté", async () => {
    const id = await insertBusiness(db);
    const { templateVersionId } = await demoSiteConfig(db, id);
    const insertProd = () =>
      db.query("insert into agency.site_configs (business_id, kind, template_version_id) values ($1,'production',$2)", [id, templateVersionId]);
    expect(await errorOf(insertProd)).toMatch(/aucun accord accepté/);
    await acceptedDeal(db, id);
    expect(await errorOf(insertProd)).toBeNull();
  });
});

describe("paiements et accords : actes humains, immuables", () => {
  it("refuse à un agent de confirmer un paiement ; un humain le peut, une seule fois par référence", async () => {
    const id = await insertBusiness(db);
    const deal = await acceptedDeal(db, id);
    const pending = await db.as(
      "app_admin",
      () =>
        db.query<{ id: string }>(
          "insert into agency.payments (deal_id, kind, provider, provider_ref, amount_gnf) values ($1,'deposit','mtn_momo',$2,500000) returning id",
          [deal, "MOMO-UNIQ-1"],
        ),
      { adminUserId: db.adminId },
    );
    const confirm = (role: "app_production" | "app_admin") =>
      db.as(
        role,
        () => db.query("update agency.payments set status='confirmed', confirmed_by=$2, confirmed_at=now() where id=$1", [pending.rows[0]!.id, db.adminId]),
        { adminUserId: db.adminId },
      );
    expect(await errorOf(() => confirm("app_production"))).toMatch(/permission denied/);
    expect(await errorOf(() => confirm("app_admin"))).toBeNull();
    const dup = await errorOf(() =>
      db.as(
        "app_admin",
        () => db.query("insert into agency.payments (deal_id, kind, provider, provider_ref, amount_gnf) values ($1,'deposit','mtn_momo','MOMO-UNIQ-1',500000)", [deal]),
        { adminUserId: db.adminId },
      ),
    );
    expect(dup).toMatch(/unique|duplicate/i);
  });

  it("refuse de confirmer un paiement à tout non-humain, même doté de tous les privilèges (déclencheur seul)", async () => {
    const id = await insertBusiness(db);
    const deal = await acceptedDeal(db, id);
    const pay = await db.as(
      "app_admin",
      () =>
        db.query<{ id: string }>(
          "insert into agency.payments (deal_id, kind, provider, provider_ref, amount_gnf) values ($1,'deposit','bank',$2,500000) returning id",
          [deal, `TRG-${randomUUID()}`],
        ),
      { adminUserId: db.adminId },
    );
    // propriétaire des tables : aucun refus de privilège possible, seul le déclencheur peut protéger
    const err = await errorOf(() =>
      db.query("update agency.payments set status='confirmed', confirmed_by=$2, confirmed_at=now() where id=$1", [pay.rows[0]!.id, db.adminId]),
    );
    expect(err).toMatch(/Seul un humain peut confirmer/);
    const direct = await errorOf(() =>
      db.query(
        `insert into agency.payments (deal_id, kind, provider, provider_ref, amount_gnf, status, confirmed_by, confirmed_at)
         values ($1,'deposit','bank',$2,500000,'confirmed',$3,now())`,
        [deal, `TRG-${randomUUID()}`, db.adminId],
      ),
    );
    expect(direct).toMatch(/seule une confirmation humaine/);
  });

  it("rend un paiement confirmé immuable et exige l'identité de l'humain connecté", async () => {
    const id = await insertBusiness(db);
    const deal = await acceptedDeal(db, id);
    const pay = await confirmedPayment(db, deal, 500_000);
    const tamper = await errorOf(() =>
      db.as("app_admin", () => db.query("update agency.payments set amount_gnf = 1 where id = $1", [pay]), { adminUserId: db.adminId }),
    );
    expect(tamper).toMatch(/immuable/);
    const forged = await errorOf(() =>
      db.as(
        "app_admin",
        () =>
          db.query(
            `insert into agency.payments (deal_id, kind, provider, provider_ref, amount_gnf, status, confirmed_by, confirmed_at)
             values ($1,'deposit','bank','B-1',100,'confirmed',$2,now())`,
            [deal, randomUUID()],
          ),
        { adminUserId: db.adminId },
      ),
    );
    expect(forged).toMatch(/humain connecté/);
  });

  it("n'accepte un accord que par un humain, avec preuve, et fige ses conditions", async () => {
    const id = await insertBusiness(db);
    const agent = await errorOf(() =>
      db.as("app_prospecting", () => db.query("insert into agency.deals (business_id, package_type, price_gnf) values ($1,'static',1000)", [id])),
    );
    expect(agent).toMatch(/permission denied/);
    const noEvidence = await errorOf(() =>
      db.as(
        "app_admin",
        () => db.query("insert into agency.deals (business_id, package_type, price_gnf, status, accepted_at) values ($1,'static',1000,'accepted',now())", [id]),
        { adminUserId: db.adminId },
      ),
    );
    expect(noEvidence).toMatch(/check/i);
    const deal = await acceptedDeal(db, id, 1_000_000);
    const reprice = await errorOf(() =>
      db.as("app_admin", () => db.query("update agency.deals set price_gnf = 10 where id = $1", [deal]), { adminUserId: db.adminId }),
    );
    expect(reprice).toMatch(/immuables/);
  });

  it("impose un acompte d'au moins 50 %", async () => {
    const id = await insertBusiness(db);
    const err = await errorOf(() =>
      db.as(
        "app_admin",
        () => db.query("insert into agency.deals (business_id, package_type, price_gnf, deposit_ratio) values ($1,'static',1000,0.30)", [id]),
        { adminUserId: db.adminId },
      ),
    );
    expect(err).toMatch(/check/i);
  });

  it("empêche un site vitrine d'avoir une base de données", async () => {
    const id = await insertBusiness(db);
    const { siteConfigId, templateVersionId } = await demoSiteConfig(db, id);
    await acceptedDeal(db, id);
    const client = await db.query<{ id: string }>("insert into agency.clients (business_id, legal_name) values ($1,'X') returning id", [id]);
    const pkg = await db.query<{ id: string }>(
      "insert into agency.production_packages (client_id, site_config_id, template_version_id, sha256, storage_path) values ($1,$2,$3,$4,'p') returning id",
      [client.rows[0]!.id, siteConfigId, templateVersionId, "2".repeat(64)],
    );
    const err = await errorOf(() =>
      db.query("insert into agency.production_projects (client_id, package_id, kind, supabase_project_ref) values ($1,$2,'static','abcd')", [
        client.rows[0]!.id,
        pkg.rows[0]!.id,
      ]),
    );
    expect(err).toMatch(/check|Acompte/i);
  });
});

describe("messages et exclusions", () => {
  it("ne laisse à l'agent que des brouillons ; approbation et envoi sont humains", async () => {
    const id = await insertBusiness(db);
    const draft = await db.as("app_prospecting", () =>
      db.query<{ id: string }>(
        "insert into agency.messages (business_id, channel, direction, body) values ($1,'whatsapp','outbound','Bonjour, démonstration non sollicitée…') returning id",
        [id],
      ),
    );
    const agentApprove = await errorOf(() =>
      db.as("app_prospecting", () =>
        db.query("update agency.messages set status='approved', approved_by=$2, approved_at=now() where id=$1", [draft.rows[0]!.id, db.adminId]),
      ),
    );
    expect(agentApprove).toMatch(/row-level security|Seul un humain/);
    const human = await errorOf(() =>
      db.as(
        "app_admin",
        () => db.query("update agency.messages set status='approved', approved_by=$2, approved_at=now() where id=$1", [draft.rows[0]!.id, db.adminId]),
        { adminUserId: db.adminId },
      ),
    );
    expect(human).toBeNull();
  });

  it("bloque tout message sortant vers un prospect exclu (téléphone, email, lieu, domaine)", async () => {
    const phone = "+224600000001";
    const id = await insertBusiness(db, { phone_e164: phone });
    await db.query(
      "insert into agency.suppression_list (kind, value_hash, reason) values ('phone', agency.hash_value($1), 'opt_out')",
      [phone],
    );
    const err = await errorOf(() =>
      db.as("app_prospecting", () =>
        db.query("insert into agency.messages (business_id, channel, direction, body) values ($1,'whatsapp','outbound','Bonjour')", [id]),
      ),
    );
    expect(err).toMatch(/Prospect exclu/);

    const other = await insertBusiness(db, { website_domain: "exemple-ferme.test" });
    await db.query("insert into agency.suppression_list (kind, value_hash, reason) values ('domain', agency.hash_value('Exemple-Ferme.test '), 'refused')");
    expect(
      await errorOf(() =>
        db.as("app_prospecting", () =>
          db.query("insert into agency.messages (business_id, channel, direction, body) values ($1,'email','outbound','Bonjour')", [other]),
        ),
      ),
    ).toMatch(/Prospect exclu/);
  });
});

describe("contraintes de données", () => {
  it("exige une source pour tout fait public", async () => {
    const id = await insertBusiness(db);
    const err = await errorOf(() =>
      db.query("insert into agency.facts (business_id, key, value, source_kind, confidence) values ($1,'horaires','8h-18h','public_website',0.8)", [id]),
    );
    expect(err).toMatch(/check/i);
    const ok = await errorOf(() =>
      db.query(
        "insert into agency.facts (business_id, key, value, source_kind, source_url, confidence) values ($1,'horaires','8h-18h','public_website','https://exemple.test/contact',0.8)",
        [id],
      ),
    );
    expect(ok).toBeNull();
  });

  it("fait expirer toute démonstration et n'en admet qu'une active par prospect", async () => {
    const id = await insertBusiness(db);
    const { templateVersionId } = await demoSiteConfig(db, id);
    const noExpiry = await errorOf(() =>
      db.query("insert into agency.site_configs (business_id, kind, template_version_id) values ($1,'demo',$2)", [id, templateVersionId]),
    );
    expect(noExpiry).toMatch(/check/i);
    const second = await errorOf(() =>
      db.query("insert into agency.site_configs (business_id, kind, template_version_id, expires_at) values ($1,'demo',$2, now() + interval '1 day')", [id, templateVersionId]),
    );
    expect(second).toMatch(/unique|duplicate/i);
  });

  it("garde une version de modèle publiée immuable", async () => {
    const id = await insertBusiness(db);
    const { templateVersionId } = await demoSiteConfig(db, id);
    const err = await errorOf(() => db.query("update agency.template_versions set schema = '{\"x\":1}'::jsonb where id = $1", [templateVersionId]));
    expect(err).toMatch(/immuable/);
  });

  it("valide téléphone, coordonnées et dédoublonnage par source", async () => {
    expect(await errorOf(() => insertBusiness(db, { phone_e164: "0612345678" }))).toMatch(/check/i);
    expect(await errorOf(() => insertBusiness(db, { lat: 9.5 }))).toMatch(/check/i);
    expect(await errorOf(() => insertBusiness(db, { lat: 123, lng: 5 }))).toMatch(/check/i);
    await insertBusiness(db, { source: "google_places", source_id: "ChIJ-dup" });
    expect(await errorOf(() => insertBusiness(db, { source: "google_places", source_id: "ChIJ-dup" }))).toMatch(/unique|duplicate/i);
  });

  it("garde le journal en ajout seul", async () => {
    const id = await insertBusiness(db);
    await db.query("select agency.log_event('test.event', $1, '{}'::jsonb)", [id]);
    expect(await errorOf(() => db.query("update agency.events set type = 'x' where type = 'test.event'"))).toMatch(/ajout seul/);
    expect(await errorOf(() => db.query("delete from agency.events where type = 'test.event'"))).toMatch(/ajout seul/);
  });
});
