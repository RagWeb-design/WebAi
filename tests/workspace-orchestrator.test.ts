import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DisabledBrowserAnalyzer } from "@/agents/website-auditor/browser";
import { DisabledSiteBrowser } from "@/agents/website-builder/browser";
import { loadProspectingEnv } from "@/core/env";
import { startProspectingRunner } from "@/runners/prospecting";
import { buildProspectingHandlers } from "@/runners/handlers";
import { loadWhatsAppProspects } from "@/workspace/data";
import { runAssistant, type AssistantRequest, type OrchestratorDeps } from "@/workspace/orchestrator";
import type { ZoneSelection } from "@/workspace/zones";
import { prospecting } from "./helpers/builder-db";
import { insertBusiness, newTestDb, type TestDb } from "./helpers/db";
import { seedProspect } from "./helpers/outreach";

let db: TestDb;
beforeEach(async () => { db = await newTestDb(); });
afterEach(async () => db.close());

const deps = (): OrchestratorDeps => {
  const env = loadProspectingEnv({});
  const { handlers } = buildProspectingHandlers({ db: prospecting(db), env, browser: new DisabledBrowserAnalyzer(), siteBrowser: new DisabledSiteBrowser(), fetcherFactory: () => { throw new Error("aucun accès réseau dans ce test"); } });
  return { db: prospecting(db), env, handlers, allowedSteps: startProspectingRunner({}).allowedSteps };
};
const ask = (text: string, over: Partial<AssistantRequest> = {}, d = deps()) =>
  runAssistant(d, { requestId: randomUUID(), text, zone: "africa" as ZoneSelection, ...over });
const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);

describe("assistant : exécution réelle d'une recherche", () => {
  it("« Trouve 5 restaurants à Conakry » crée de VRAIS prospects et une vraie tâche suivie par son identifiant", async () => {
    const before = await count("select count(*) n from agency.businesses");
    const r = await ask("Trouve 5 restaurants à Conakry");
    expect(r.understood).toBe(true);
    expect(r.steps).toHaveLength(1);
    const s = r.steps[0]!;
    expect(s.status).toBe("done");
    expect(s.jobIds).toHaveLength(1);
    const job = (await db.query<{ step: string; status: string }>("select step, status from agency.jobs where id = $1", [s.jobIds[0]])).rows[0]!;
    expect(job).toEqual({ step: "discover", status: "done" });
    const after = await count("select count(*) n from agency.businesses");
    expect(after - before).toBe(s.businessIds.length);
    expect(s.businessIds.length).toBeGreaterThan(0);
    // la source de test est annoncée : l'assistant ne laisse pas croire à des données réelles
    expect(JSON.stringify(r)).toMatch(/données de test fictives/i);
  });

  it("journalise la demande (début, fin) avec son identifiant", async () => {
    const r = await ask("Trouve 3 restaurants à Conakry");
    expect(await count("select count(*) n from agency.events where type = 'assistant.run_started' and data->>'requestId' = $1", [r.requestId])).toBe(1);
    expect(await count("select count(*) n from agency.events where type = 'assistant.run_finished' and data->>'requestId' = $1", [r.requestId])).toBe(1);
  });

  it("IDEMPOTENCE : la même demande n'est JAMAIS exécutée deux fois (double clic, rechargement, nouvel essai)", async () => {
    const requestId = randomUUID();
    const first = await ask("Trouve 5 restaurants à Conakry", { requestId });
    const businesses = await count("select count(*) n from agency.businesses");
    const jobs = await count("select count(*) n from agency.jobs where step = 'discover'");
    const again = await ask("Trouve 5 restaurants à Conakry", { requestId });
    expect(again.replayed).toBe(true);
    expect(again.steps.map((s) => s.jobIds)).toEqual(first.steps.map((s) => s.jobIds));
    expect(await count("select count(*) n from agency.businesses")).toBe(businesses);
    expect(await count("select count(*) n from agency.jobs where step = 'discover'")).toBe(jobs);
  });

  it("une demande déjà démarrée mais non terminée n'est pas relancée en parallèle", async () => {
    const requestId = randomUUID();
    await db.query("select agency.log_event('assistant.run_started', null, $1::jsonb)", [JSON.stringify({ requestId })]);
    const r = await ask("Trouve 5 restaurants à Conakry", { requestId });
    expect(r.text).toMatch(/déjà en cours/);
    expect(await count("select count(*) n from agency.jobs where step = 'discover'")).toBe(0);
  });
});

describe("assistant : il n'exécute que ce qu'il comprend et ne devine rien", () => {
  it("demande incomprise : aucune tâche, aucun événement d'exécution", async () => {
    const r = await ask("Quel temps fait-il demain ?");
    expect(r.understood).toBe(false);
    expect(r.steps).toEqual([]);
    expect(await count("select count(*) n from agency.jobs")).toBe(0);
    expect(await count("select count(*) n from agency.events where type like 'assistant.%'")).toBe(0);
  });

  it("ville manquante : il demande, il ne lance rien", async () => {
    const r = await ask("Trouve 50 restaurants");
    expect(r.steps[0]!.status).toBe("needs_input");
    expect(await count("select count(*) n from agency.jobs")).toBe(0);
  });

  it("zone sans pays (Europe) : il demande le pays au lieu de supposer la Guinée", async () => {
    const r = await ask("Trouve 20 restaurants à Lyon en Europe");
    expect(r.steps[0]!.status).toBe("needs_input");
    expect(r.steps[0]!.summary).toMatch(/pays/i);
    expect(await count("select count(*) n from agency.jobs")).toBe(0);
  });

  it("secteur non pris en charge : il l'explique et ne lance rien", async () => {
    const r = await ask("Trouve 30 agences de voyage à Conakry");
    expect(r.steps[0]!.status).toBe("blocked");
    expect(r.steps[0]!.summary).toMatch(/agences de voyage/);
    expect(await count("select count(*) n from agency.jobs")).toBe(0);
  });

  it("une étape qui échoue ou attend une information bloque les suivantes (« skipped »)", async () => {
    const r = await ask("Trouve 10 hôtels, analyse leurs sites et prépare une campagne de prospection");
    expect(r.steps.map((s) => s.status)).toEqual(["needs_input", "skipped", "skipped"]);
    expect(await count("select count(*) n from agency.jobs")).toBe(0);
  });
});

describe("assistant : actions sensibles et envoi d'e-mails", () => {
  it("lancer une campagne exige une confirmation explicite : sans elle, rien n'est exécuté", async () => {
    const r = await ask("Lance la campagne email");
    expect(r.confirmation).toBeDefined();
    expect(r.steps).toEqual([]);
    expect(await count("select count(*) n from agency.events where type = 'assistant.run_started'")).toBe(0);
  });

  it("même confirmée, l'envoi d'e-mails est BLOQUÉ et clairement expliqué : aucun e-mail n'est jamais simulé", async () => {
    const r = await ask("Lance la campagne email", { confirmed: true });
    const s = r.steps[0]!;
    expect(s.status).toBe("blocked");
    expect(s.summary).toMatch(/Aucun e-mail n'a été envoyé/);
    expect(await count("select count(*) n from agency.outreach_messages where status = 'sent_manually'")).toBe(0);
    expect(await count("select count(*) n from agency.jobs where step = 'draft_outreach'")).toBe(0);
  });
});

describe("assistant : préparation WhatsApp (mode Afrique) : rien n'est envoyé", () => {
  it("prépare de vrais brouillons WhatsApp pour les entreprises d'Afrique, à relire et à envoyer par l'utilisateur", async () => {
    const a = await seedProspect(db, { name: "Salon Alpha" });
    const b = await seedProspect(db, { name: "Salon Bravo" });
    const r = await ask("Prépare les messages WhatsApp des 5 meilleurs prospects");
    const s = r.steps[0]!;
    expect(["done", "partial"]).toContain(s.status);
    expect(s.businessIds.sort()).toEqual([a, b].sort());
    const msgs = (await db.query<{ channel: string; status: string }>("select channel, status from agency.outreach_messages where business_id = any($1::uuid[])", [[a, b]])).rows;
    expect(msgs.length).toBeGreaterThanOrEqual(2);
    expect(msgs.every((m) => m.channel === "whatsapp")).toBe(true);
    expect(msgs.every((m) => m.status === "pending_validation")).toBe(true); // jamais « envoyé »
    expect(await count("select count(*) n from agency.outreach_messages where status = 'sent_manually'")).toBe(0);
    expect(s.summary).toMatch(/Rien n'est envoyé/);
  });

  it("sans identité d'expéditeur configurée, les messages ont des champs à compléter : il le signale et la liste bloque l'ouverture de WhatsApp", async () => {
    const id = await seedProspect(db, { name: "Salon Alpha" });
    const r = await ask("Prépare les messages WhatsApp des 5 meilleurs prospects");
    expect(JSON.stringify(r.steps[0]!.cards)).toMatch(/champs à compléter/);
    const row = (await loadWhatsAppProspects(prospecting(db))).find((p) => p.businessId === id)!;
    expect(row.missing.length).toBeGreaterThan(0);
    expect(row.message).toContain(row.missing[0]!);
  });

  it("ne reprépare pas un prospect qui a déjà un message, et ignore les entreprises hors Afrique", async () => {
    await seedProspect(db, { name: "Salon Alpha" });
    const eu = await seedProspect(db, { name: "Boutique Europe" });
    await db.query("update agency.businesses set country_code = 'FR' where id = $1", [eu]);
    const first = await ask("Prépare les messages WhatsApp des 5 meilleurs prospects");
    expect(first.steps[0]!.businessIds).toHaveLength(1);
    const second = await ask("Prépare les messages WhatsApp des 5 meilleurs prospects");
    expect(second.steps[0]!.businessIds).toHaveLength(0);
    expect(await count("select count(*) n from agency.outreach_messages where business_id = $1", [eu])).toBe(0);
  });

  it("la liste de prospection n'affiche ni les refus ni les oppositions, et dérive les statuts sans présumer l'envoi", async () => {
    const ok = await seedProspect(db, { name: "Salon Alpha" });
    const opposed = await seedProspect(db, { name: "Salon Opposition", phone: "+224622000111" });
    await ask("Prépare les messages WhatsApp des 5 meilleurs prospects");
    // opposition enregistrée par la liste de suppression (mécanisme réel de WebAI) : le prospect disparaît de la liste de prospection
    await db.query("insert into agency.suppression_list (kind, value_hash, reason) values ('phone', agency.hash_value($1), 'opt_out')", ["+224622000111"]);
    const list = await loadWhatsAppProspects(prospecting(db));
    expect(list.map((p) => p.businessId)).toEqual([ok]);
    expect(list.map((p) => p.businessId)).not.toContain(opposed);
    expect(list[0]!.status).toBe("prepared"); // préparé, JAMAIS « contacté » tant que l'humain ne l'a pas déclaré
    await db.query("select agency.log_event('assistant.whatsapp_opened', $1::uuid, '{}'::jsonb)", [ok]);
    expect((await loadWhatsAppProspects(prospecting(db)))[0]!.status).toBe("whatsapp_opened");
  });
});

describe("données de test (source fixture) : jamais des contacts réels", () => {
  it("un prospect de test n'apparaît pas dans la liste WhatsApp et n'est jamais préparé, même avec un numéro valide", async () => {
    const real = await seedProspect(db, { name: "Salon Réel" });
    const test = await insertBusiness(db, { name: "Faux Restaurant", normalized_name: "faux restaurant", country_code: "GN", phone_e164: "+224611999888", source: "fixture" });
    await db.query("insert into agency.contacts (business_id, channel, value) values ($1, 'email', 'test@exemple-fictif.test')", [test]);
    expect((await loadWhatsAppProspects(prospecting(db))).map((p) => p.businessId)).toEqual([real]);
    const r = await ask("Prépare les messages WhatsApp des 5 meilleurs prospects");
    expect(r.steps[0]!.businessIds).not.toContain(test);
    expect(await count("select count(*) n from agency.outreach_messages where business_id = $1", [test])).toBe(0);
    expect(JSON.stringify(r)).toMatch(/source de test/);
    const mail = await ask("Prépare une campagne email pour mes prospects", { zone: "all" as ZoneSelection });
    expect(mail.steps[0]!.businessIds).not.toContain(test);
    expect(await count("select count(*) n from agency.outreach_messages where business_id = $1", [test])).toBe(0);
  });
});

describe("assistant : campagne e-mail (autres zones) : préparation seulement", () => {
  it("prépare des brouillons e-mail pour les entreprises hors Afrique et déclare que la campagne n'est pas créée", async () => {
    const eu = await seedProspect(db, { name: "Hôtel Europe" });
    await db.query("update agency.businesses set country_code = 'FR' where id = $1", [eu]);
    const africa = await seedProspect(db, { name: "Hôtel Afrique" });
    const r = await ask("Prépare une campagne email pour mes prospects", { zone: "europe" });
    const s = r.steps[0]!;
    expect(s.kind).toBe("prepare_email_campaign");
    expect(s.status).toBe("partial"); // jamais « done » : la campagne n'existe pas
    expect(JSON.stringify(s.cards)).toMatch(/aucun e-mail ne partira/);
    expect(s.businessIds).not.toContain(africa); // l'Afrique relève de WhatsApp
    const channels = (await db.query<{ channel: string }>("select distinct channel from agency.outreach_messages where business_id = $1", [africa])).rows;
    expect(channels).toEqual([]);
    expect(await count("select count(*) n from agency.outreach_messages where status = 'sent_manually'")).toBe(0);
  });
});

describe("assistant : consultations (lecture seule)", () => {
  it("affiche prospects, tâches, agents, ventes et résultats de campagnes sans rien modifier", async () => {
    await insertBusiness(db, { name: "Lecture Seule" });
    const jobsBefore = await count("select count(*) n from agency.jobs");
    for (const q of ["Combien de prospects j'ai ?", "Montre les tâches en cours", "Quel est le statut des agents ?", "Affiche mes ventes du mois", "Montre-moi les résultats de mes campagnes"]) {
      const r = await ask(q);
      expect(r.steps[0]!.status, q).toBe("done");
      expect(r.steps[0]!.actionClass, q).toBe("read");
    }
    expect(await count("select count(*) n from agency.jobs")).toBe(jobsBefore);
  });

  it("annonce que le suivi des ventes ne distingue pas encore le mois (aucun chiffre inventé)", async () => {
    const r = await ask("Affiche mes ventes du mois");
    expect(r.steps[0]!.summary).toMatch(/ne distingue pas encore les mois/);
  });
});
