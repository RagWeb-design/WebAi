import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { containsSecret } from "@/agents/client-onboarding/infrastructure";
import { errorOf, newTestDb, roleClient, type TestDb } from "./helpers/db";
import { prospecting } from "./helpers/builder-db";
import { approve, approveSpec, completeTasks, driveToLaunched, future, onbAgentRepo, onbHuman, openProject, passReport, prepare, provideInfo, validatedSale } from "./helpers/onboarding";

let db: TestDb;
beforeAll(async () => { db = await newTestDb(); });
afterAll(async () => { await db.close(); });

const agentSql = () => prospecting(db);
const humanSql = () => roleClient(db, "app_admin", { adminUserId: db.adminId });
const prodSql = () => roleClient(db, "app_production");
const count = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);
const DENIED = /permission denied|row-level security|insufficient|Seul un humain|acte humain|naît|interdit|refusé/i;
async function unsafe(sql: string, params: unknown[] = []): Promise<void> {
  await db.exec("set session_replication_role = replica");
  try { await db.query(sql, params); } finally { await db.exec("set session_replication_role = origin"); }
}
const fresh = async () => { const f = await validatedSale(db); const id = await openProject(db, f); return { f, id }; };
const specReady = async () => { const x = await fresh(); await provideInfo(db, x.id, { verify: true }); await prepare(db, x.id, x.f.businessId); return x; };

describe("conditions d'entrée protégées EN SQL (aucun agent ne peut les contourner)", () => {
  it("refuse tout projet sans dossier commercial, ou avec un dossier non validé", async () => {
    expect(await errorOf(() => agentSql().query("insert into agency.onb_projects (handoff_id) values (gen_random_uuid())"))).toMatch(/introuvable|violates foreign key/i);
    const f = await validatedSale(db);
    await unsafe("update agency.sales_handoffs set status = 'draft', validated_by = null, validated_at = null where id = $1", [f.handoffId]);
    expect(await errorOf(() => agentSql().query("insert into agency.onb_projects (handoff_id) values ($1)", [f.handoffId]))).toMatch(/Accueil refusé.*pas validé par un humain/);
    expect(await count("select count(*)::int n from agency.onb_projects where handoff_id = $1", [f.handoffId])).toBe(0);
  });
  it("refuse sans devis accepté / avec un autre devis que celui du dossier", async () => {
    const f = await validatedSale(db);
    await unsafe("update agency.sales_opportunities set accepted_quote_version_id = null where id = $1", [f.oppId]);
    expect(await errorOf(() => agentSql().query("insert into agency.onb_projects (handoff_id) values ($1)", [f.handoffId]))).toMatch(/Aucun devis accepté/);
    const g = await validatedSale(db);
    const other = (await db.query<{ id: string }>("select id from agency.sales_quote_versions where id <> $1 limit 1", [g.versionId!])).rows[0]!.id;
    await unsafe("update agency.sales_opportunities set accepted_quote_version_id = $2 where id = $1", [g.oppId, other]);
    expect(await errorOf(() => agentSql().query("insert into agency.onb_projects (handoff_id) values ($1)", [g.handoffId]))).toMatch(/ne correspond plus à la version enregistrée/);
  });
  it("refuse sans accord commercial enregistré (ou sur une autre version)", async () => {
    const f = await validatedSale(db);
    await unsafe("delete from agency.sales_quote_decisions where version_id = $1", [f.versionId]);
    expect(await errorOf(() => agentSql().query("insert into agency.onb_projects (handoff_id) values ($1)", [f.handoffId]))).toMatch(/accord commercial n'est pas enregistré/);
    const g = await validatedSale(db);
    await unsafe("update agency.sales_quote_decisions set content_hash = repeat('b', 64) where version_id = $1", [g.versionId]);
    expect(await errorOf(() => agentSql().query("insert into agency.onb_projects (handoff_id) values ($1)", [g.handoffId]))).toMatch(/version exacte/);
  });
  it("refuse un acompte confirmé inférieur à 50 % — et un acompte exigé inférieur au plancher", async () => {
    const f = await validatedSale(db);
    await unsafe("update agency.sales_payments set confirmed_amount = confirmed_amount - 1 where opportunity_id = $1", [f.oppId]);
    expect(await errorOf(() => agentSql().query("insert into agency.onb_projects (handoff_id) values ($1)", [f.handoffId]))).toMatch(/Acompte confirmé insuffisant/);
    const g = await validatedSale(db);
    await db.exec("alter table agency.sales_opportunities drop constraint sales_opportunities_deposit_bps_check");   // simule une base altérée : acompte exigé de 40 %
    try {
      await unsafe("update agency.sales_opportunities set deposit_bps = 4000 where id = $1", [g.oppId]);
      expect(await errorOf(() => agentSql().query("insert into agency.onb_projects (handoff_id) values ($1)", [g.handoffId]))).toMatch(/inférieur à 50 %/);
    } finally {
      await unsafe("update agency.sales_opportunities set deposit_bps = 5000 where id = $1", [g.oppId]);
      await db.exec("alter table agency.sales_opportunities add constraint sales_opportunities_deposit_bps_check check (deposit_bps between 5000 and 10000)");
    }
  });
  it("refuse sans paiement confirmé : un paiement seulement déclaré ne compte jamais", async () => {
    const f = await validatedSale(db);
    await unsafe("update agency.sales_payments set status = 'declared', confirmed_amount = null, confirmed_by = null, confirmed_at = null, verification_method = null where opportunity_id = $1", [f.oppId]);
    expect(await errorOf(() => agentSql().query("insert into agency.onb_projects (handoff_id) values ($1)", [f.handoffId]))).toMatch(/Acompte confirmé insuffisant : 0/);
  });
  it("refuse un paiement non confirmé par un humain déclaré", async () => {
    const f = await validatedSale(db);
    await unsafe("update agency.sales_payments set confirmed_by = gen_random_uuid() where opportunity_id = $1", [f.oppId]);
    expect(await errorOf(() => agentSql().query("insert into agency.onb_projects (handoff_id) values ($1)", [f.handoffId]))).toMatch(/pas confirmé par un humain déclaré/);
  });
  it("refuse un dossier incomplet", async () => {
    const f = await validatedSale(db);
    await unsafe("update agency.sales_handoffs set dossier = jsonb_set(dossier, '{brief,siteGoal}', '\"\"'::jsonb) where id = $1", [f.handoffId]);
    expect(await errorOf(() => agentSql().query("insert into agency.onb_projects (handoff_id) values ($1)", [f.handoffId]))).toMatch(/dossier commercial est incomplet/);
  });
  it("un projet ouvert tire tout de la base commerciale : l'appelant ne fixe ni montants, ni dossier, ni statut", async () => {
    const f = await validatedSale(db);
    expect(await errorOf(() => agentSql().query("insert into agency.onb_projects (handoff_id, status) values ($1, 'development')", [f.handoffId]))).toMatch(DENIED);
    const r = await agentSql().query<{ id: string; total: string; company_name: string }>(
      "insert into agency.onb_projects (handoff_id, total, deposit_required, company_name, entry_dossier, entry_hash, reference) values ($1, 1, 1, 'Pirate', '{}'::jsonb, repeat('0', 64), 'X') returning id, total, company_name", [f.handoffId]);
    expect(Number(r.rows[0]!.total)).toBeGreaterThan(1000);
    expect(r.rows[0]!.company_name).not.toBe("Pirate");
    expect(await errorOf(() => agentSql().query("insert into agency.onb_projects (handoff_id) values ($1)", [f.handoffId]))).toMatch(/unique|duplicate/i);   // un seul projet par dossier
  });
  it("le contrat commercial d'un projet est immuable ; seul un humain change responsable, échéances et besoin de base", async () => {
    const { id } = await fresh();
    for (const set of ["total = 1", "company_name = 'X'", "entry_hash = repeat('1', 64)", "reference = 'ONB-X'", "entry_dossier = '{}'::jsonb", "currency = 'USD'"]) {
      expect(await errorOf(() => humanSql().query(`update agency.onb_projects set ${set} where id = $1`, [id])), set).toMatch(/immuable/);
    }
    for (const set of ["manager_name = 'Moi'", "needs_database = true", "target_launch_on = current_date"]) expect(await errorOf(() => agentSql().query(`update agency.onb_projects set ${set} where id = $1`, [id])), set).toMatch(DENIED);
    await onbHuman(db).setManager(id, "Awa Responsable");
    await onbHuman(db).setDates(id, { launchOn: future(20), deliveryOn: future(30) });
    const p = (await onbAgentRepo(db).project(id))!;
    expect(p.managerName).toBe("Awa Responsable");
    expect(p.managerUserId).toBe(db.adminId);
  });
  it("une étape en avant revérifie le contrat commercial : un devis qui ne correspond plus bloque le projet", async () => {
    const { f, id } = await specReady();
    await approveSpec(db, id);
    await unsafe("update agency.sales_opportunities set accepted_quote_version_id = null where id = $1", [f.oppId]);
    expect(await errorOf(() => onbHuman(db).transition(id, "development"))).toMatch(/Étape refusée.*Aucun devis accepté/);
    await unsafe("update agency.sales_opportunities set accepted_quote_version_id = $2 where id = $1", [f.oppId, f.versionId]);
    await onbHuman(db).transition(id, "development");
  });
});

describe("informations collectées : classement, source, vérification humaine", () => {
  it("l'agent ne vérifie rien et n'écrit pas ce qu'un humain a vérifié ; toute information reçue porte une source", async () => {
    const { id } = await fresh();
    const repo = onbAgentRepo(db);
    expect(await errorOf(() => agentSql().query("update agency.onb_info_items set status = 'verified', verified_by = $2 where project_id = $1 and key = 'commercial_name'", [id, db.adminId]))).toMatch(DENIED);
    expect(await errorOf(() => agentSql().query("update agency.onb_info_items set status = 'to_verify', value = '\"x\"'::jsonb where project_id = $1 and key = 'logo'", [id]))).toMatch(/violates check|source/i);   // reçu sans source
    await onbHuman(db).setInfo(id, "address", { value: "Rue Fictive", sourceKind: "client_statement", sourceRef: "Appel du client (fictif)" });
    await onbHuman(db).verifyInfo(id, "address");
    const verified = (await repo.info(id)).find((i) => i.key === "address")!;
    expect(verified).toMatchObject({ status: "verified", verifiedBy: db.adminId });
    await agentSql().query("update agency.onb_info_items set status = 'missing', value = null, source_kind = null, source_ref = null where id = $1", [verified.id]);   // filtrée par la RLS : 0 ligne
    expect((await repo.info(id)).find((i) => i.key === "address")).toMatchObject({ status: "verified", value: "Rue Fictive" });
    // modifier le contenu d'une information vérifiée la ramène « à vérifier »
    await humanSql().query("update agency.onb_info_items set value = '\"Autre rue\"'::jsonb where id = $1", [verified.id]);
    expect((await repo.info(id)).find((i) => i.key === "address")).toMatchObject({ status: "to_verify", verifiedBy: null });
  });
  it("un humain vérifie ; « non applicable » exige un motif ; les quatre classements existent", async () => {
    const { id } = await fresh();
    const h = onbHuman(db);
    expect(await errorOf(() => humanSql().query("update agency.onb_info_items set status = 'not_applicable' where project_id = $1 and key = 'logo'", [id]))).toMatch(/violates check|applicability/i);
    await h.markNotApplicable(id, "logo", "Le client n'a pas de logo et n'en veut pas.");
    const statuses = new Set((await onbAgentRepo(db).info(id)).map((i) => i.status));
    expect(statuses).toEqual(new Set(["to_verify", "missing", "not_applicable"]));
    await h.setInfo(id, "media", { value: "https://exemple-fictif.test/photos", sourceKind: "client_statement", sourceRef: "Lien fourni par le client" });
    await h.verifyInfo(id, "media");
    expect(new Set((await onbAgentRepo(db).info(id)).map((i) => i.status))).toContain("verified");
  });
});

describe("documents : sécurité et isolation entre clients", () => {
  it("seul un humain dépose ; type, taille, nom et empreinte contrôlés ; contenu immuable", async () => {
    const { id } = await fresh();
    const h = onbHuman(db);
    const ok = await h.uploadDocument(id, { kind: "logo", filename: "logo.png", mime: "image/png", content: Buffer.from("png fictif") });
    expect((await onbAgentRepo(db).documents(id))[0]).toMatchObject({ id: ok, status: "received", sizeBytes: 10 });
    expect(await errorOf(() => agentSql().query("insert into agency.onb_documents (project_id, kind, filename, mime, size_bytes, sha256, content, uploaded_by) values ($1, 'logo', 'a.png', 'image/png', 1, repeat('0', 64), '\\x00', $2)", [id, db.adminId]))).toMatch(DENIED);
    const base = "insert into agency.onb_documents (project_id, kind, filename, mime, size_bytes, sha256, content, uploaded_by) values ($1, 'logo', $2, $3, $4, $5, $6, $7)";
    const bytes = Buffer.from("abc");
    const hash = (await db.query<{ h: string }>("select encode(sha256($1::bytea), 'hex') h", [bytes])).rows[0]!.h;
    expect(await errorOf(() => humanSql().query(base, [id, "x.svg", "image/svg+xml", 3, hash, bytes, db.adminId]))).toMatch(/violates check/i);   // SVG refusé
    expect(await errorOf(() => humanSql().query(base, [id, "../x.png", "image/png", 3, hash, bytes, db.adminId]))).toMatch(/violates check/i);
    expect(await errorOf(() => humanSql().query(base, [id, "x.png", "image/png", 3, "0".repeat(64), bytes, db.adminId]))).toMatch(/Empreinte/);
    expect(await errorOf(() => humanSql().query(base, [id, "x.png", "image/png", 9, hash, bytes, db.adminId]))).toMatch(/violates check/i);
    expect(await errorOf(() => humanSql().query(base, [id, "x.png", "image/png", 3, hash, bytes, randomOther()]))).toMatch(/Auteur/);
    expect(await errorOf(() => humanSql().query("update agency.onb_documents set content = '\\x00'::bytea, size_bytes = 1 where id = $1", [ok]))).toMatch(/immuable|violates/i);
    expect(await errorOf(() => humanSql().query("delete from agency.onb_documents where id = $1", [ok]))).toMatch(DENIED);
    await h.setDocumentStatus(id, ok, "verified");
    expect(await errorOf(() => h.setDocumentStatus(id, ok, "rejected"))).toMatch(/définitive/);
  });
  it("un client ne voit jamais le document d'un autre : le téléchargement exige le bon projet", async () => {
    const a = await fresh(); const b = await fresh();
    const doc = await onbHuman(db).uploadDocument(a.id, { kind: "content", filename: "menu.pdf", mime: "application/pdf", content: Buffer.from("%PDF fictif") });
    const repo = onbAgentRepo(db);
    expect((await repo.document(a.id, doc))?.filename).toBe("menu.pdf");
    expect(await repo.document(b.id, doc)).toBeNull();
    expect(await repo.document(a.id, "pas-un-uuid")).toBeNull();
    expect((await repo.documents(b.id)).length).toBe(0);
  });
  it("un document ne se rattache qu'à une information du MÊME projet", async () => {
    const a = await fresh(); const b = await fresh();
    const itemB = (await onbAgentRepo(db).info(b.id)).find((i) => i.key === "logo")!;
    await expect(onbHuman(db).uploadDocument(a.id, { kind: "logo", filename: "l.png", mime: "image/png", content: Buffer.from("x"), infoItemId: itemB.id })).rejects.toThrow(/Isolation/);
    const docA = await onbHuman(db).uploadDocument(a.id, { kind: "logo", filename: "l.png", mime: "image/png", content: Buffer.from("x") });
    expect(await errorOf(() => humanSql().query("update agency.onb_info_items set status = 'to_verify', value = '\"x\"'::jsonb, source_kind = 'client_document', source_ref = 'doc', document_id = $2 where id = $1", [itemB.id, docA]))).toMatch(/Isolation/);
  });
});
const randomOther = () => "99999999-9999-4999-8999-999999999999";

describe("cahier des charges : versions, périmètre, validation humaine", () => {
  it("toutes les sections sont exigées ; lié au devis accepté ; contenu immuable ; numéros croissants", async () => {
    const { id } = await specReady();
    const repo = onbAgentRepo(db);
    const draft = (await repo.specs(id))[0]!;
    expect(draft).toMatchObject({ version: 1, status: "draft", createdByKind: "agent" });
    expect(draft.contentHash).toMatch(/^[0-9a-f]{64}$/);
    const bad = (c: unknown) => agentSql().query("insert into agency.onb_spec_versions (project_id, content, source_hash, generator_version) values ($1, $2::jsonb, $3, 'x')", [id, JSON.stringify(c), `src-${Math.random()}`]);
    expect(await errorOf(() => bad({}))).toMatch(/incomplet/);
    expect(await errorOf(() => bad({ ...draft.content, scope: { ...draft.content.scope, quoteContentHash: "f".repeat(64) } }))).toMatch(/devis accepté/);
    expect(await errorOf(() => humanSql().query("update agency.onb_spec_versions set content = '{}'::jsonb where id = $1", [draft.id]))).toMatch(/immuable/);
    expect(await errorOf(() => agentSql().query("update agency.onb_spec_versions set status = 'validated', validated_by = $2 where id = $1", [draft.id, db.adminId]))).toMatch(DENIED);
  });
  it("une version qui contient une fonctionnalité hors périmètre ne peut pas être validée", async () => {
    const { id } = await specReady();
    const draft = (await onbAgentRepo(db).specs(id))[0]!;
    const content = { ...draft.content, features: [...draft.content.features, { id: "F-X", label: "Boutique en ligne", origin: "client_request", serviceCode: null, inScope: false, note: null }] };
    await agentSql().query("insert into agency.onb_spec_versions (project_id, content, source_hash, generator_version) values ($1, $2::jsonb, 'src-hors-perimetre', 'x')", [id, JSON.stringify(content)]);
    const v2 = (await onbAgentRepo(db).specs(id)).find((s) => s.version === 2)!;
    expect(await errorOf(() => onbHuman(db).validateSpec(id, v2.id))).toMatch(/hors périmètre commercial/);
    expect((await onbAgentRepo(db).specs(id)).find((s) => s.version === 1)!.status).toBe("superseded");   // le nouveau brouillon remplace l'ancien
  });
  it("la validation est un acte humain exigeant les informations indispensables ; une nouvelle version validée remplace la précédente", async () => {
    const { f, id } = await fresh();
    const repo = onbAgentRepo(db);
    // informations incomplètes : pas de brouillon avant la collecte complète (l'agent n'avance pas)
    expect((await repo.project(id))!.status).toBe("collecting");
    await provideInfo(db, id, { verify: true });
    await prepare(db, id, f.businessId);
    const v1 = (await repo.specs(id))[0]!;
    await onbHuman(db).validateSpec(id, v1.id);
    expect((await repo.specs(id))[0]).toMatchObject({ status: "validated" });
    // nouvelle source → nouvelle version → l'ancienne validée est remplacée
    await onbHuman(db).reopenInfo(id, "wanted_pages");
    await onbHuman(db).setInfo(id, "wanted_pages", { value: ["Accueil", "Menu", "Galerie", "Contact", "Mentions"], sourceKind: "client_statement", sourceRef: "Mise à jour WhatsApp (fictif)" });
    await prepare(db, id, f.businessId);
    const specs = await repo.specs(id);
    expect(specs.map((s) => [s.version, s.status])).toEqual([[2, "draft"], [1, "validated"]]);
    await onbHuman(db).validateSpec(id, specs[0]!.id);
    expect((await repo.specs(id)).map((s) => s.status)).toEqual(["validated", "superseded"]);
    // rejeter exige un motif
    expect(await errorOf(() => humanSql().query("update agency.onb_spec_versions set status = 'rejected' where id = $1", [v1.id]))).toMatch(/Transition de version interdite|violates/);
  });
  it("un cahier approuvé par le client mais plus lié au devis accepté n'ouvre pas le développement", async () => {
    const { id } = await specReady();
    await approveSpec(db, id);
    await unsafe("update agency.onb_spec_versions set content = jsonb_set(content, '{scope,quoteContentHash}', to_jsonb(repeat('e', 64))) where project_id = $1", [id]);
    expect(await errorOf(() => onbHuman(db).transition(id, "development"))).toMatch(/ne correspond plus au devis accepté/);
  });
});

describe("tâches, dépendances et jalons", () => {
  const specAndPlan = async () => { const x = await specReady(); return x; };
  it("l'agent propose le plan ; seul un humain change l'état d'une tâche ; aucune tâche ne démarre avant le développement", async () => {
    const { id } = await specAndPlan();
    const repo = onbAgentRepo(db);
    const tasks = await repo.tasks(id);
    expect(tasks.every((t) => t.createdByKind === "agent" && t.status === "todo")).toBe(true);
    expect(tasks.map((t) => t.code)).toEqual(tasks.map((_, i) => `T-${String(i + 1).padStart(3, "0")}`));
    expect(await errorOf(() => agentSql().query("update agency.onb_tasks set status = 'done' where id = $1", [tasks[0]!.id]))).toMatch(DENIED);
    expect(await errorOf(() => onbHuman(db).setTaskStatus(id, tasks[0]!.id, "in_progress", null))).toMatch(/avant le démarrage du développement/);
    expect(await errorOf(() => agentSql().query("insert into agency.onb_tasks (project_id, title, phase, acceptance_criteria, status, code) values ($1, 'Tâche pirate', 'design', '[\"x\"]'::jsonb, 'done', '')", [id]))).toMatch(DENIED);
  });
  it("dépendances : une tâche ne démarre pas tant que ses dépendances ne sont pas terminées ; pas de cycle ; pas de dépendance entre projets", async () => {
    const { id } = await specAndPlan();
    await approveSpec(db, id);
    const h = onbHuman(db);
    await h.transition(id, "development");
    const repo = onbAgentRepo(db);
    const tasks = await repo.tasks(id);
    const first = tasks.find((t) => t.dependsOn.length === 0)!;
    const dependent = tasks.find((t) => t.dependsOn.includes(first.id))!;
    expect(await errorOf(() => h.setTaskStatus(id, dependent.id, "in_progress", null))).toMatch(/dépendance\(s\) non terminée/);
    await h.setTaskStatus(id, first.id, "in_progress", null);
    await h.setTaskStatus(id, first.id, "done", null);
    await h.setTaskStatus(id, dependent.id, "in_progress", null);
    expect(await errorOf(() => h.setTaskStatus(id, first.id, "todo", null))).toMatch(/tâches dépendantes ont déjà démarré/);
    // cycle : a → b existe ; b → a est refusé (directement et par transitivité)
    const a = await h.addTask(id, { title: "Tâche A de test", phase: "content", priority: "low", acceptance: ["ok"] });
    const b = await h.addTask(id, { title: "Tâche B de test", phase: "content", priority: "low", acceptance: ["ok"], dependsOn: [a] });
    const c = await h.addTask(id, { title: "Tâche C de test", phase: "content", priority: "low", acceptance: ["ok"], dependsOn: [b] });
    await expect(h.addDependency(id, a, c)).rejects.toThrow(/circulaire/);
    await expect(h.addDependency(id, a, b)).rejects.toThrow(/circulaire/);
    await expect(h.addDependency(id, a, a)).rejects.toThrow(/violates check|circulaire/);
    // isolation : jamais de dépendance entre deux projets
    const other = await fresh();
    const x = await onbHuman(db).addTask(other.id, { title: "Tâche d'un autre client", phase: "content", priority: "low", acceptance: ["ok"] });
    await expect(h.addDependency(id, a, x)).rejects.toThrow(/Isolation/);
    await expect(h.addDependency(other.id, x, a)).rejects.toThrow(/Isolation/);
    // blocage motivé ; terminer exige les dépendances terminées
    expect(await errorOf(() => humanSql().query("update agency.onb_tasks set status = 'blocked' where id = $1", [a]))).toMatch(/violates check|blocked_reason/i);
    await h.setTaskStatus(id, a, "blocked", "Attente du logo du client");
    expect((await repo.tasks(id)).find((t) => t.id === a)).toMatchObject({ status: "blocked", blockedReason: "Attente du logo du client" });
    expect(await errorOf(() => h.setTaskStatus(id, c, "done", null))).toMatch(/dépendance/);
  });
  it("les tests ne commencent qu'une fois la réalisation terminée ; une tâche bloquée ou inachevée en barre l'accès", async () => {
    const { id } = await specAndPlan();
    await approveSpec(db, id);
    const h = onbHuman(db);
    await h.transition(id, "development");
    expect((await onbAgentRepo(db).stepProblems(id, "testing")).join(" ")).toMatch(/tâche\(s\) de réalisation non terminée/);
    expect(await errorOf(() => h.transition(id, "testing"))).toMatch(/de réalisation non terminée/);
    await completeTasks(db, id);
    const a = await h.addTask(id, { title: "Correction tardive de contenu", phase: "content", priority: "high", acceptance: ["ok"] });
    expect(await errorOf(() => h.transition(id, "testing"))).toMatch(/1 tâche\(s\) de réalisation non terminée/);
    await h.setTaskStatus(id, a, "blocked", "Attente du client");
    expect(await errorOf(() => h.transition(id, "testing"))).toMatch(/1 tâche\(s\) bloquée/);
    await h.setTaskStatus(id, a, "cancelled", null);
    await h.transition(id, "testing");
    expect((await onbAgentRepo(db).project(id))!.status).toBe("testing");
  });
  it("une demande hors périmètre ne devient pas une tâche ; une demande reconnue dans le périmètre le peut", async () => {
    const { id } = await specAndPlan();
    await approveSpec(db, id);
    const h = onbHuman(db);
    const cr = await h.addChangeRequest(id, { description: "Ajouter une boutique en ligne avec paiement", requestedByName: "Mariama Test", channel: "whatsapp" });
    await expect(h.addTask(id, { title: "Boutique en ligne", phase: "frontend", priority: "normal", acceptance: ["ok"], changeRequestId: cr })).rejects.toThrow(/Une demande hors périmètre ne devient pas une tâche/);
    const cr2 = await h.addChangeRequest(id, { description: "Changer la couleur du bouton d'accueil", requestedByName: "Mariama Test", channel: "email" });
    await h.classifyInScope(id, cr2, "Design : identité visuelle", "Simple ajustement du design vendu");
    await expect(h.addTask(id, { title: "Couleur du bouton", phase: "design", priority: "low", acceptance: ["ok"], changeRequestId: cr2 })).resolves.toBeTruthy();
    // isolation : une demande d'un autre projet ne se rattache pas
    const other = await fresh();
    await expect(onbHuman(db).addTask(other.id, { title: "Couleur du bouton", phase: "design", priority: "low", acceptance: ["ok"], changeRequestId: cr2 })).rejects.toThrow(/Isolation/);
  });
});

describe("validations du client : explicites, sourcées, humaines, sans silence", () => {
  it("l'agent ne peut jamais enregistrer une validation ; il n'existe ni décision tacite ni modification", async () => {
    const { id } = await specReady();
    const draft = (await onbAgentRepo(db).specs(id))[0]!;
    const row = "insert into agency.onb_validations (project_id, kind, item_label, version_ref, spec_version_id, decision, author_name, channel, evidence, recorded_by) values ($1, 'spec', 'x', 'v1', $2, $3, 'Mariama Test', 'whatsapp', 'Message du client (fictif)', $4)";
    expect(await errorOf(() => agentSql().query(row, [id, draft.id, "approved", db.adminId]))).toMatch(DENIED);
    for (const decision of ["tacit", "silence", "auto"]) expect(await errorOf(() => humanSql().query(row, [id, draft.id, decision, db.adminId])), decision).toMatch(/violates check/i);
    expect(await errorOf(() => humanSql().query(row, [id, draft.id, "approved", randomOther()]))).toMatch(/Seul un humain/);
    expect(await errorOf(() => humanSql().query("insert into agency.onb_validations (project_id, kind, item_label, version_ref, spec_version_id, decision, author_name, channel, evidence, recorded_by) values ($1, 'spec', 'x', 'v1', $2, 'changes_requested', 'Mariama Test', 'whatsapp', 'court', $3)", [id, draft.id, db.adminId]))).toMatch(/violates check/i);   // preuve trop courte
    expect(await errorOf(() => humanSql().query("insert into agency.onb_validations (project_id, kind, item_label, version_ref, decision, author_name, channel, evidence, recorded_by) values ($1, 'spec', 'x', 'v1', 'approved', 'Mariama Test', 'whatsapp', 'Message du client (fictif)', $2)", [id, db.adminId]))).toMatch(/violates check/i);    // cahier sans version désignée
    // le client approuve une version VALIDÉE par l'agence, pas un brouillon
    expect(await errorOf(() => onbHuman(db).recordDecision(id, { kind: "spec", itemLabel: "Cahier", versionRef: "v1", specVersionId: draft.id, decision: "approved", authorName: "Mariama Test", channel: "whatsapp", evidence: "Message du client (fictif)" }))).toMatch(/version validée par l'agence/);
    await onbHuman(db).recordDecision(id, { kind: "spec", itemLabel: "Cahier", versionRef: "v1", specVersionId: draft.id, decision: "changes_requested", authorName: "Mariama Test", channel: "whatsapp", evidence: "Message du client : modifications demandées (fictif)" });
    for (const sql of ["update agency.onb_validations set decision = 'approved'", "delete from agency.onb_validations"]) expect(await errorOf(() => humanSql().query(sql)), sql).toMatch(/ajout seul|permission denied/);
  });
  it("sans décision approuvée, le développement ne démarre pas : le silence du client ne valide rien", async () => {
    const { id } = await specReady();
    const draft = (await onbAgentRepo(db).specs(id))[0]!;
    await onbHuman(db).validateSpec(id, draft.id);
    // aucune réponse du client, quelle que soit la durée : toujours refusé
    await unsafe("update agency.onb_spec_versions set created_at = now() - interval '90 days', validated_at = now() - interval '89 days' where id = $1", [draft.id]);
    expect(await errorOf(() => onbHuman(db).transition(id, "development"))).toMatch(/n'est pas approuvée par le client/);
    // une demande de modification n'est pas une approbation ; la dernière décision fait foi
    await onbHuman(db).recordDecision(id, { kind: "spec", itemLabel: "Cahier", versionRef: "v1", specVersionId: draft.id, decision: "approved", authorName: "Mariama Test", channel: "whatsapp", evidence: "Message du client : approuvé (fictif)" });
    await onbHuman(db).recordDecision(id, { kind: "spec", itemLabel: "Cahier", versionRef: "v1", specVersionId: draft.id, decision: "changes_requested", authorName: "Mariama Test", channel: "whatsapp", evidence: "Message du client : finalement non (fictif)" });
    expect(await errorOf(() => onbHuman(db).transition(id, "development"))).toMatch(/n'est pas approuvée par le client/);
  });
  it("isolation : une validation ne désigne que la version de SON projet ; les types suivent l'avancement", async () => {
    const a = await specReady(); const b = await specReady();
    const specB = (await onbAgentRepo(db).specs(b.id))[0]!;
    await onbHuman(db).validateSpec(b.id, specB.id);
    await expect(onbHuman(db).recordDecision(a.id, { kind: "spec", itemLabel: "Cahier", versionRef: "v1", specVersionId: specB.id, decision: "approved", authorName: "Mariama Test", channel: "whatsapp", evidence: "Message du client (fictif)" })).rejects.toThrow(/Isolation/);
    await expect(approve(db, a.id, "preview")).rejects.toThrow(/développement démarré/);
    await expect(approve(db, a.id, "final")).rejects.toThrow(/développement démarré|prêt à être mis en ligne/);
  });
});

describe("configurations techniques : comptes du client, aucun secret, accès limité et temporaire", () => {
  it("aucun secret en clé ni en valeur (contrainte SQL = détecteur TypeScript)", async () => {
    const { id } = await specReady();
    const samples: Record<string, unknown>[] = [
      { password: "x" }, { nested: { apiKey: "x" } }, { a: [{ service_role: "x" }] }, { v: "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZSJ9.abcdefghij" },
      { v: "-----BEGIN PRIVATE KEY-----" }, { v: "postgresql://u:pw@h/db" }, { v: "sk_live_abcdefgh1234" }, { v: "ghp_abcdefghijklmnop" },
    ];
    for (const s of samples) {
      expect(containsSecret(s), JSON.stringify(s)).toBe(true);
      expect(await errorOf(() => humanSql().query("update agency.onb_tech_configs set config = $2::jsonb where project_id = $1 and kind = 'vercel'", [id, JSON.stringify(s)])), JSON.stringify(s)).toMatch(/violates check/i);
    }
    expect((await onbAgentRepo(db).techConfigs(id)).every((c) => !containsSecret(c.config))).toBe(true);
    expect((await db.query<{ n: string }>("select agency.onb_json_has_secret('{\"name\":\"NEXT_PUBLIC_SITE_URL\",\"sensitive\":true}'::jsonb)::text n")).rows[0]!.n).toBe("false");
  });
  it("Supabase seulement si le projet exige une base, toujours dédié au client ; accès = invitation limitée et temporaire ; jamais de mot de passe", async () => {
    const { id } = await specReady();
    const ins = (cfg: unknown) => humanSql().query("insert into agency.onb_tech_configs (project_id, kind, config) values ($1, 'supabase', $2::jsonb)", [id, JSON.stringify(cfg)]);
    expect(await errorOf(() => ins({ isolation: "dedicated_client_project" }))).toMatch(/pas besoin de base de données/);
    await onbHuman(db).setNeedsDatabase(id, true);
    expect(await errorOf(() => ins({ isolation: "shared" }))).toMatch(/dédié au client/);
    await ins({ isolation: "dedicated_client_project" });
    // compte propriétaire : toujours le client
    expect(await errorOf(() => humanSql().query("update agency.onb_tech_configs set account_owner = 'agency' where project_id = $1", [id]))).toMatch(/violates check/i);
    // aucun mode d'accès par mot de passe
    expect(await errorOf(() => humanSql().query("update agency.onb_tech_configs set access_mode = 'password' where project_id = $1 and kind = 'vercel'", [id]))).toMatch(/violates check/i);
    // « prêt » exige invitation, rôle limité ET date d'expiration
    const h = onbHuman(db);
    await h.updateTech(id, "vercel", { status: "validated" });
    expect(await errorOf(() => h.updateTech(id, "vercel", { status: "ready" }))).toMatch(/violates check/i);
    expect(await errorOf(() => h.updateTech(id, "vercel", { status: "ready", accessMode: "official_invitation", agencyRole: "collaborator" }))).toMatch(/violates check/i);
    expect(await errorOf(() => humanSql().query("update agency.onb_tech_configs set agency_role = 'owner' where project_id = $1 and kind = 'vercel'", [id]))).toMatch(/violates check/i);
    await h.updateTech(id, "vercel", { status: "ready", accessMode: "official_invitation", agencyRole: "collaborator", accessExpiresOn: future(30) });
    await h.updateTech(id, "vercel", { status: "revoked" });
    expect((await onbAgentRepo(db).techConfigs(id)).find((c) => c.kind === "vercel")).toMatchObject({ status: "revoked" });
    expect((await onbAgentRepo(db).techConfigs(id)).find((c) => c.kind === "vercel")!.accessRevokedAt).not.toBeNull();
    expect(await errorOf(() => h.updateTech(id, "vercel", { status: "ready" }))).toMatch(/ne revit pas/);
  });
  it("domaine : propriété vérifiée ou autorisation explicite avec preuve ; l'agent ne déclare aucun accès", async () => {
    const { id } = await specReady();
    const h = onbHuman(db);
    await h.updateTech(id, "domain", { status: "validated" });
    expect(await errorOf(() => h.updateTech(id, "domain", { status: "ready", accessMode: "client_operated", agencyRole: "viewer", accessExpiresOn: future(10) }))).toMatch(/violates check/i);
    expect(await errorOf(() => h.updateTech(id, "domain", { status: "ready", accessMode: "client_operated", agencyRole: "viewer", accessExpiresOn: future(10), ownershipStatus: "unverified", ownershipEvidence: "rien" }))).toMatch(/violates check/i);
    await h.updateTech(id, "domain", { status: "ready", accessMode: "client_operated", agencyRole: "viewer", accessExpiresOn: future(10), ownershipStatus: "authorized", ownershipEvidence: "Autorisation écrite du propriétaire (fictif)" });
    expect(await errorOf(() => agentSql().query("update agency.onb_tech_configs set access_mode = 'official_invitation', agency_role = 'collaborator' where project_id = $1 and kind = 'vercel'", [id]))).toMatch(DENIED);
    expect(await errorOf(() => agentSql().query("update agency.onb_tech_configs set status = 'validated' where project_id = $1 and kind = 'vercel'", [id]))).toMatch(DENIED);
  });
  it("un projet externe protégé (ex. la plateforme santé) ne se lie jamais à un client", async () => {
    const { id } = await specReady();
    await onbHuman(db).addProtectedRef("proj-protege-123", "Projet d'un autre produit : ne jamais toucher");
    await expect(onbHuman(db).updateTech(id, "vercel", { externalRef: "PROJ-PROTEGE-123" })).rejects.toThrow(/protégé/);
    expect(await errorOf(() => humanSql().query("update agency.onb_tech_configs set external_ref = 'a b;c' where project_id = $1 and kind = 'vercel'", [id]))).toMatch(/violates check/i);
    expect(await errorOf(() => agentSql().query("insert into agency.onb_protected_refs (ref, reason) values ('x', 'y')"))).toMatch(DENIED);
  });
});

describe("rapports de tests : problèmes bloquants", () => {
  it("les contrôles protecteurs sont toujours bloquants ; l'agent ne peut ni écarter ni déroger ; un rapport définitif est figé", async () => {
    const f = await validatedSale(db); const id = await openProject(db, f);
    await provideInfo(db, id, { verify: true }); await prepare(db, id, f.businessId); await approveSpec(db, id);
    await onbHuman(db).transition(id, "development"); await completeTasks(db, id); await onbHuman(db).transition(id, "testing"); await prepare(db, id, f.businessId);
    const rep = (await onbAgentRepo(db).reports(id))[0]!;
    expect(rep.results.filter((r) => r.blocking).map((r) => r.code)).toEqual(expect.arrayContaining(["https", "security", "no_secrets", "no_demo_data", "forms", "links"]));
    expect(rep.results.find((r) => r.code === "performance")!.blocking).toBe(false);
    const row = rep.results.find((r) => r.code === "no_secrets")!;
    expect(await errorOf(() => agentSql().query("insert into agency.onb_test_results (report_id, project_id, code, category, label, blocking) values ($1, $2, 'no_secrets', 'security', 'x', false)", [rep.id, id]))).toMatch(/toujours bloquant|DENIED|row-level|permission/i);
    expect(await errorOf(() => agentSql().query("update agency.onb_test_results set result = 'waived', evidence = 'dérogation décidée' where id = $1", [row.id]))).toMatch(/row-level|Seul un humain|permission/i);
    expect(await errorOf(() => agentSql().query("update agency.onb_test_results set result = 'not_applicable', evidence = 'sans objet ici' where id = $1", [row.id]))).toMatch(/row-level|Seul un humain|permission/i);
    expect(await errorOf(() => humanSql().query("update agency.onb_test_results set result = 'waived', evidence = 'dérogation décidée' where id = $1", [row.id]))).toMatch(/violates check/i);   // un bloquant ne se dérogue pas
    expect(await errorOf(() => humanSql().query("update agency.onb_test_results set result = 'pass' where id = $1", [row.id]))).toMatch(/violates check/i);                                              // tout résultat est motivé
    await onbAgentRepo(db).recordAutomated(row.id, "pass", "Analyse des fichiers livrables : aucun secret trouvé (fictif)");
    expect((await onbAgentRepo(db).reports(id))[0]!.results.find((r) => r.code === "no_secrets")).toMatchObject({ result: "pass", source: "automated" });
    expect(await errorOf(() => onbHuman(db).finalizeReport(id, rep.id, {}))).toMatch(/non vérifié/);
    expect(await errorOf(() => agentSql().query("update agency.onb_test_reports set status = 'final' where id = $1", [rep.id]))).toMatch(/row-level|permission|DENIED/i);
    await passReport(db, id);
    expect(await errorOf(() => humanSql().query("update agency.onb_test_results set result = 'fail', evidence = 'changement après coup' where id = $1", [row.id]))).toMatch(/immuable/);
    expect(await errorOf(() => humanSql().query("update agency.onb_test_reports set status = 'draft' where id = $1", [rep.id]))).toMatch(/immuable/);
  });
});

describe("livraison : conditions SQL et procès-verbal", () => {
  it("sans solde confirmé, sans validation finale, sans dossier complet, sans projet mis en production : rien ne se signe", async () => {
    const f = await validatedSale(db); const id = await driveToLaunched(db, f);
    const repo = onbAgentRepo(db); const h = onbHuman(db);
    const d = (await repo.delivery(id))!;
    const sign = () => h.signDelivery(id, d.id, { pv: { x: 1 }, clientSignatory: "Mariama Test", signatureEvidence: "Procès-verbal signé (fictif)", deliveredOn: "2026-12-03" });
    const problems = (await repo.deliveryProblems(id)).join(" ");
    for (const re of [/solde n'est pas confirmé/, /validation finale du client est absente/, /document\(s\) de livraison non prêt/]) expect(problems).toMatch(re);
    expect(await errorOf(sign)).toMatch(/Livraison refusée/);
    // l'agent n'a aucun moyen de signer ni de marquer prêt
    expect(await errorOf(() => agentSql().query("update agency.onb_deliveries set status = 'signed' where id = $1", [d.id]))).toMatch(DENIED);
    expect(await errorOf(() => agentSql().query("update agency.onb_delivery_items set status = 'ready', note = 'prêt' where id = $1", [d.items[0]!.id]))).toMatch(DENIED);
    // règles propres aux éléments
    expect(await errorOf(() => h.setDeliveryItem(id, d.items.find((i) => i.code === "support_procedure")!.id, { status: "not_applicable", note: "inutile" }))).toMatch(/obligatoire/);
    expect(await errorOf(() => h.setDeliveryItem(id, d.items.find((i) => i.code === "documentation")!.id, { status: "ready" }))).toMatch(/violates check/i);   // un document est exigé
  });
  it("une livraison signée est définitive ; un projet avec base de données exige une procédure de sauvegarde", async () => {
    const f = await validatedSale(db); const id = await openProject(db, f);
    await unsafe("update agency.onb_projects set needs_database = true where id = $1", [id]);
    await provideInfo(db, id, { verify: true }); await prepare(db, id, f.businessId);
    expect((await onbAgentRepo(db).techConfigs(id)).map((c) => c.kind).sort()).toEqual(["domain", "supabase", "vercel"]);
    await unsafe("update agency.onb_projects set status = 'client_validation' where id = $1", [id]);
    await prepare(db, id, f.businessId);
    const d = (await onbAgentRepo(db).delivery(id))!;
    expect(await errorOf(() => onbHuman(db).setDeliveryItem(id, d.items.find((i) => i.code === "backup_procedure")!.id, { status: "not_applicable", note: "pas utile" }))).toMatch(/exige une procédure de sauvegarde/);
  });
});

describe("droits des rôles, isolation et historique", () => {
  it("le rôle de production n'accède à aucune table d'onboarding", async () => {
    const tables = (await db.query<{ tablename: string }>("select tablename from pg_tables where schemaname = 'agency' and tablename like 'onb\\_%'")).rows.map((r) => r.tablename);
    expect(tables.length).toBe(17);
    for (const t of tables) expect(await errorOf(() => prodSql().query(`select * from agency.${t}`)), t).toMatch(/permission denied/i);
    for (const fn of ["onb_entry_problems(gen_random_uuid())", "onb_delivery_problems(gen_random_uuid())"]) expect(await errorOf(() => prodSql().query(`select agency.${fn}`)), fn).toMatch(/permission denied/i);
  });
  it("l'agent n'a que les droits de préparation : aucun accès à la configuration technique validée, aux documents, aux validations", async () => {
    await specReady();
    for (const sql of [
      "delete from agency.onb_tasks", "delete from agency.onb_info_items", "delete from agency.onb_projects", "update agency.onb_tasks set title = 'x'", "update agency.onb_projects set company_name = 'x'",
      "insert into agency.onb_documents (project_id, kind, filename, mime, size_bytes, sha256, content, uploaded_by) values (gen_random_uuid(), 'logo', 'a', 'image/png', 1, repeat('0', 64), '\\x00', gen_random_uuid())",
      "insert into agency.onb_validations (project_id, kind, item_label, version_ref, decision, author_name, channel, evidence, recorded_by) values (gen_random_uuid(), 'preview', 'x', 'v', 'approved', 'aa', 'email', 'preuve fictive', gen_random_uuid())",
      "insert into agency.onb_protected_refs (ref, reason) values ('a', 'b')", "update agency.onb_milestones set reached_at = now()",
    ]) expect(await errorOf(() => agentSql().query(sql)), sql).toMatch(DENIED);
  });
  it("l'historique est en ajout seul, l'auteur est déduit de la connexion et consigne les changements de statut", async () => {
    const { f, id } = await fresh();
    await provideInfo(db, id, { verify: true }); await prepare(db, id, f.businessId);
    const events = await onbAgentRepo(db).events(id, 500);
    expect(events.length).toBeGreaterThan(20);
    expect(events.some((e) => e.actorKind === "agent" && e.entity === "projects" && (e.data["to"] ?? e.data["status"]) !== undefined)).toBe(true);
    expect(events.some((e) => e.actorKind === "human" && e.actor === `human:${db.adminId}`)).toBe(true);
    expect(await errorOf(() => humanSql().query("update agency.onb_events set action = 'x'"))).toMatch(/ajout seul/);
    expect(await errorOf(() => humanSql().query("delete from agency.onb_events"))).toMatch(/ajout seul|permission denied/);
    // l'auteur ne se falsifie pas
    await agentSql().query("insert into agency.onb_events (project_id, entity, action, actor_kind, actor, data) values ($1, 'x', 'y', 'human', 'human:pirate', '{}'::jsonb)", [id]);
    const forged = (await onbAgentRepo(db).events(id, 5))[0]!;
    expect(forged).toMatchObject({ actorKind: "agent", actor: "role:app_prospecting" });
    // les changements de contenu ne laissent que les NOMS des colonnes (pas de contenu de cahier ni de document)
    expect(JSON.stringify(events.map((e) => e.data))).not.toMatch(/Restaurant familial|PDF-1/);
  });
  it("isolation : toutes les lectures par projet ne ramènent que les lignes de ce projet", async () => {
    const a = await specReady(); const b = await specReady();
    const repo = onbAgentRepo(db);
    for (const pid of [a.id, b.id]) {
      expect((await repo.info(pid)).every((i) => i.projectId === pid)).toBe(true);
      expect((await repo.tasks(pid)).every((t) => t.projectId === pid)).toBe(true);
      expect((await repo.specs(pid)).every((s) => s.projectId === pid)).toBe(true);
      expect((await repo.techConfigs(pid)).every((c) => c.projectId === pid)).toBe(true);
    }
    expect(await count("select count(*)::int n from agency.onb_task_deps d join agency.onb_tasks t on t.id = d.task_id join agency.onb_tasks u on u.id = d.depends_on_task_id where t.project_id <> u.project_id")).toBe(0);
    expect(await count("select count(*)::int n from agency.onb_documents d join agency.onb_info_items i on i.id = d.info_item_id where d.project_id <> i.project_id")).toBe(0);
  });
});
