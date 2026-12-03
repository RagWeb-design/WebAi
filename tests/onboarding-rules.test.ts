import { describe, expect, it } from "vitest";
import { buildPlan, findCycle, milestonesFor, progressOfTasks, unmetDependencies } from "@/agents/client-onboarding/project-plan";
import { ALL_PAIRS, canTransition, nextStatus, progressOf, rank } from "@/agents/client-onboarding/rules";
import { checkEligibility, depositFloor, type EligibilityInput } from "@/agents/client-onboarding/eligibility";
import { parseHandoff } from "@/agents/client-onboarding/handoff";
import { completeness, itemsToCreate, plannedContacts, planInfoItems } from "@/agents/client-onboarding/intake";
import { buildSpecification, classifyRequest, coveredBySoldService, specOutOfScope } from "@/agents/client-onboarding/specification";
import { assertNoSecrets, containsSecret, DisabledInfrastructureGateway, dnsInstructions, domainPlan, ExternalCallsDisabledError, isDomain, supabasePlan, validateAccess, vercelPlan } from "@/agents/client-onboarding/infrastructure";
import { balanceRemaining, deliveryFinancialProblems, launchProblems, type MoneySnapshot } from "@/agents/client-onboarding/deployment";
import { checkHttpsUrls, checklistFor, findDemoData, findExposedSecrets, summarize } from "@/agents/client-onboarding/testing";
import { buildProcesVerbal, deliveryProblems, itemsProblems } from "@/agents/client-onboarding/delivery";
import { checkUpload, clientDecisionSchema, interpretSilence, taskStatusSchema } from "@/agents/client-onboarding/validation";
import { PROJECT_STATUSES, type TaskRow } from "@/agents/client-onboarding/types";
import { HANDOFF_CONTRACT_VERSION } from "@/agents/sales-manager/handoff";
import type { OnboardingHandoff } from "@/agents/sales-manager/handoff";

/** Dossier de transfert FICTIF conforme à `onboarding-handoff/1.0`. */
export function dossier(over: Partial<OnboardingHandoff> = {}, features: string[] = ["Formulaire de réservation"], projectType = "restaurant"): OnboardingHandoff {
  return {
    contract: HANDOFF_CONTRACT_VERSION, opportunityId: "11111111-1111-4111-8111-111111111111", businessId: "22222222-2222-4222-8222-222222222222",
    client: { companyName: "Chez Soleil", contactName: "Mariama Test", channels: [{ channel: "whatsapp", value: "+224611001122" }], sector: "restaurant" },
    quote: { versionId: "33333333-3333-4333-8333-333333333333", number: "DEV-2026-0001", version: 1, contentHash: "a".repeat(64), currency: "GNF", total: 2_500_000, validatedAt: null, acceptedAt: null, acceptedBy: null },
    services: [
      { code: "base_restaurant", label: "Site de restaurant (5 pages comprises)", quantity: 1, unitAmount: 2_000_000, billing: "one_time", lineTotal: 2_000_000 },
      { code: "booking_form", label: "Formulaire de réservation", quantity: 1, unitAmount: 500_000, billing: "one_time", lineTotal: 500_000 },
    ],
    brief: { projectType, siteGoal: "Présenter le restaurant et son menu", pageCount: 5, languages: ["fr"], features, specialNeeds: null, deadline: null, budget: null, urgency: null },
    money: { currency: "GNF", total: 2_500_000, depositBps: 5000, depositRequired: 1_250_000, depositConfirmed: 1_250_000, balanceRemaining: 1_250_000, fullyPaid: false },
    technicalRequirements: { packageHint: "static", basis: "Aucune base de données.", notes: [] },
    humanValidation: { required: true, status: "validated", validatedAt: null }, ...over,
  };
}

describe("cycle de vie : règles pures", () => {
  it("l'agent n'avance que l'accueil et la collecte ; tout le reste est humain ; on n'avance que d'un cran", () => {
    expect(canTransition("intake", "collecting", false)).toBe(true);
    expect(canTransition("collecting", "specification", false)).toBe(true);
    for (const to of ["development", "testing", "client_validation", "launch_ready", "launched", "delivered", "cancelled"] as const) expect(canTransition("specification", to, false), to).toBe(false);
    expect(canTransition("specification", "development", true)).toBe(true);
    expect(canTransition("intake", "specification", true)).toBe(false);          // pas de saut
    expect(canTransition("delivered", "launched", true)).toBe(false);            // terminé : définitif
    expect(canTransition("cancelled", "intake", true)).toBe(false);
    expect(canTransition("testing", "development", true)).toBe(true);            // corrections : retour humain
    expect(canTransition("testing", "development", false)).toBe(false);
    expect(nextStatus("launched")).toBe("delivered");
    expect(nextStatus("delivered")).toBeNull();
    expect(rank("intake")).toBe(1);
    expect(progressOf("intake")).toBe(0);
    expect(progressOf("delivered")).toBe(100);
  });
  it("couvre exactement la même table que la base (toutes les paires, humain ou non)", async () => {
    const { newTestDb } = await import("./helpers/db");
    const db = await newTestDb();
    try {
      for (const [a, b] of ALL_PAIRS) for (const human of [true, false]) {
        const sql = (await db.query<{ ok: boolean }>("select agency.onb_transition_allowed($1, $2, $3) as ok", [a, b, human])).rows[0]!.ok;
        expect(canTransition(a, b, human), `${a} → ${b} (humain : ${human})`).toBe(sql);
      }
    } finally { await db.close(); }
    expect(PROJECT_STATUSES.length).toBe(10);
  });
});

describe("conditions d'entrée (miroir de la base)", () => {
  const ok = (): EligibilityInput => ({
    handoff: { id: "h", status: "validated", contractVersion: HANDOFF_CONTRACT_VERSION, dossier: dossier() },
    opportunity: { status: "deposit_confirmed", acceptedQuoteVersionId: "q", total: 2_500_000, depositRequired: 1_250_000 },
    quote: { id: "q", status: "accepted", contentHash: "a".repeat(64) },
    decision: { decision: "accepted", contentHash: "a".repeat(64) },
    payments: [{ status: "confirmed", confirmedAmount: 1_250_000, confirmedByHuman: true }],
  });
  it("accepte un dossier complet : devis accepté, accord, acompte de 50 % confirmé par un humain", () => {
    const r = checkEligibility(ok());
    expect(r).toMatchObject({ ok: true, reasons: [] });
    expect(r.dossier?.client.companyName).toBe("Chez Soleil");
  });
  it("refuse sans devis accepté", () => {
    const i = ok(); i.opportunity!.acceptedQuoteVersionId = null; i.quote!.status = "sent_manually";
    const r = checkEligibility(i);
    expect(r.ok).toBe(false);
    expect(r.reasons.join(" ")).toMatch(/Aucun devis accepté/);
    expect(r.reasons.join(" ")).toMatch(/pas au statut accepté/);
  });
  it("refuse sans accord commercial enregistré, ou portant sur une autre version", () => {
    const i = ok(); i.decision = null;
    expect(checkEligibility(i).reasons.join(" ")).toMatch(/accord commercial n'est pas enregistré/);
    const j = ok(); j.decision = { decision: "accepted", contentHash: "b".repeat(64) };
    expect(checkEligibility(j).reasons.join(" ")).toMatch(/version exacte/);
    const k = ok(); k.decision = { decision: "refused", contentHash: "a".repeat(64) };
    expect(checkEligibility(k).ok).toBe(false);
  });
  it("refuse un acompte confirmé inférieur à 50 % — et un acompte exigé inférieur au plancher", () => {
    const i = ok(); i.payments = [{ status: "confirmed", confirmedAmount: 1_249_999, confirmedByHuman: true }];
    expect(checkEligibility(i).reasons.join(" ")).toMatch(/Acompte confirmé insuffisant/);
    const j = ok(); j.opportunity!.depositRequired = 1_000_000;                          // 40 % exigés : plancher violé
    expect(checkEligibility(j).reasons.join(" ")).toMatch(/inférieur à 50 %/);
    expect(depositFloor(2_500_001)).toBe(1_250_001);                                      // arrondi à l'avantage de l'agence
  });
  it("un paiement DÉCLARÉ ne compte pas ; un paiement non confirmé par un humain est refusé", () => {
    const i = ok(); i.payments = [{ status: "declared", confirmedAmount: null, confirmedByHuman: false }];
    expect(checkEligibility(i).reasons.join(" ")).toMatch(/Acompte confirmé insuffisant : 0/);
    const j = ok(); j.payments = [{ status: "confirmed", confirmedAmount: 1_250_000, confirmedByHuman: false }];
    expect(checkEligibility(j).reasons.join(" ")).toMatch(/pas confirmé par un humain/);
  });
  it("refuse un dossier incomplet ou d'une autre version de contrat", () => {
    const i = ok(); i.handoff!.dossier = { ...dossier(), brief: { ...dossier().brief, siteGoal: "" } };
    expect(checkEligibility(i).reasons.join(" ")).toMatch(/incomplet/);
    const j = ok(); j.handoff!.dossier = { ...dossier(), contract: "onboarding-handoff/9.9" };
    expect(checkEligibility(j).ok).toBe(false);
    const k = ok(); k.handoff!.status = "draft";
    expect(checkEligibility(k).reasons.join(" ")).toMatch(/pas validé par un humain/);
    expect(checkEligibility({ ...ok(), handoff: null }).reasons).toEqual(["Dossier commercial introuvable."]);
  });
  it("refuse quand le devis accepté ne correspond plus à la version enregistrée", () => {
    const i = ok(); i.opportunity!.acceptedQuoteVersionId = "autre-version";
    expect(checkEligibility(i).reasons.join(" ")).toMatch(/ne correspond plus à la version enregistrée/);
    const j = ok(); j.quote!.contentHash = "c".repeat(64);
    expect(checkEligibility(j).reasons.join(" ")).toMatch(/devis modifié/);
  });
  it("lit le contrat sans jamais le corriger", () => {
    expect(parseHandoff(dossier()).ok).toBe(true);
    const bad = parseHandoff({ ...dossier(), client: { ...dossier().client, channels: [] } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reasons.join(" ")).toMatch(/channels/);
    expect(parseHandoff(null).ok).toBe(false);
  });
});

describe("collecte des informations : rien n'est inventé", () => {
  it("reprend ce que le dossier commercial établit, laisse « manquant » le reste, écarte ce que le projet vendu n'exige pas", () => {
    const items = planInfoItems(dossier(), "hh");
    const get = (k: string) => items.find((i) => i.key === k)!;
    expect(get("commercial_name")).toMatchObject({ status: "to_verify", value: "Chez Soleil", sourceKind: "sales_handoff", sourceRef: "handoff:hh" });
    expect(get("languages")).toMatchObject({ status: "to_verify", value: ["fr"] });
    expect(get("contacts").status).toBe("to_verify");
    for (const k of ["logo", "brand_identity", "company_presentation", "products_services", "media", "address", "social_networks", "wanted_pages", "legal_mentions"]) {
      expect(get(k).status, k).toBe("missing");
      expect(get(k).value, k).toBeNull();
      expect(get(k).sourceKind, k).toBeNull();
    }
    expect(get("booking_order_info").status).toBe("missing");                    // réservation vendue : applicable
    const showcase = planInfoItems(dossier({ services: dossier().services.slice(0, 1) }, [], "showcase"), "hh");
    expect(showcase.find((i) => i.key === "booking_order_info")).toMatchObject({ status: "not_applicable" });
    expect(showcase.find((i) => i.key === "booking_order_info")!.applicabilityReason).toMatch(/Aucune réservation/);
    expect(showcase.find((i) => i.key === "prices")!.status).toBe("not_applicable");
    expect(items.filter((i) => i.status === "to_verify").every((i) => i.sourceRef)).toBe(true);   // toute information reçue porte sa source
  });
  it("la fusion est idempotente et ne réécrit jamais l'existant", () => {
    const planned = planInfoItems(dossier(), "hh");
    expect(itemsToCreate([], planned).length).toBe(planned.length);
    expect(itemsToCreate(planned.map((p) => ({ key: p.key })), planned)).toEqual([]);
    expect(itemsToCreate([{ key: "logo" }], planned).length).toBe(planned.length - 1);
  });
  it("mesure l'avancement : prêt = aucune information indispensable manquante", () => {
    const items = planInfoItems(dossier(), "hh").map((i, n) => ({ key: i.key, status: i.status, required: i.required, n }));
    const c = completeness(items);
    expect(c.ready).toBe(false);
    expect(c.requiredMissing).toContain("address");
    expect(completeness(items.map((i) => ({ ...i, status: i.status === "missing" ? ("verified" as const) : i.status }))).ready).toBe(true);
    expect(completeness([]).ready).toBe(false);
    expect(plannedContacts(dossier())[0]).toMatchObject({ name: "Mariama Test", channel: "whatsapp", isPrimary: true });
  });
});

describe("cahier des charges : périmètre strict", () => {
  const info = (over: Record<string, unknown> = {}) => planInfoItems(dossier(), "hh").map((i) => ({ key: i.key, label: i.label, status: i.status, value: over[i.key] ?? i.value, required: i.required }));
  it("contient toutes les sections, lie le devis accepté et ne contient que du vendu", () => {
    const { content, sourceHash } = buildSpecification({ dossier: dossier(), info: info() });
    for (const k of ["presentation", "objectives", "audience", "siteTree", "pages", "features", "design", "contents", "technologies", "integrations", "constraints", "deliverables", "acceptanceCriteria", "schedule", "scope"]) expect(content, k).toHaveProperty(k);
    expect(content.scope.quoteContentHash).toBe("a".repeat(64));
    expect(content.pages).toHaveLength(5);
    expect(content.pages.every((p) => p.status === "to_define")).toBe(true);          // titres jamais inventés
    expect(content.audience).toEqual({ status: "to_confirm", value: null });
    expect(specOutOfScope(content)).toEqual([]);
    expect(content.features.some((f) => /réservation/i.test(f.label) && f.inScope)).toBe(true);
    expect(content.deliverables.map((d) => d.code)).not.toContain("backup_procedure");  // projet statique
    expect(sourceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(buildSpecification({ dossier: dossier(), info: info() }).sourceHash).toBe(sourceHash);   // déterministe
  });
  it("marque « hors périmètre » toute fonctionnalité qu'aucune prestation du devis ne couvre", () => {
    const { content } = buildSpecification({ dossier: dossier({}, ["Formulaire de réservation", "Boutique en ligne avec paiement"]), info: info() });
    expect(specOutOfScope(content)).toEqual(["Boutique en ligne avec paiement"]);
    expect(content.scope.outOfScope).toContain("Boutique en ligne avec paiement");
    expect(content.features.find((f) => f.label.startsWith("Boutique"))).toMatchObject({ inScope: false, serviceCode: null });
  });
  it("les titres de pages fournis sont repris ; au-delà du nombre vendu, c'est hors périmètre", () => {
    const wanted = ["Accueil", "Menu", "Galerie", "À propos", "Contact", "Blog"];
    const { content } = buildSpecification({ dossier: dossier(), info: info({ wanted_pages: wanted }).map((i) => (i.key === "wanted_pages" ? { ...i, status: "to_verify" as const } : i)) });
    expect(content.pages.map((p) => p.title)).toEqual(wanted.slice(0, 5));
    expect(content.scope.outOfScope.join(" ")).toMatch(/Blog.*au-delà/);
  });
  it("une demande reconnue dans le périmètre par un humain est ajoutée avec sa référence", () => {
    const { content } = buildSpecification({ dossier: dossier(), info: info(), inScopeRequests: [{ id: "x", description: "Ajouter un bouton WhatsApp", matchedRef: "Formulaire de réservation" }] });
    expect(content.features.at(-1)).toMatchObject({ inScope: true, origin: "client_request" });
    expect(content.features.at(-1)!.note).toMatch(/reconnue dans le périmètre/);
  });
  it("la couverture d'une fonctionnalité se juge sur le sens, sans accents ni casse", () => {
    const sold = [{ code: "booking_form", label: "Formulaire de réservation" }];
    expect(coveredBySoldService("formulaire de reservation", sold).covered).toBe(true);
    expect(coveredBySoldService("Réservation en ligne", sold).covered).toBe(false);          // prudence : un seul mot en commun ne suffit pas
    expect(coveredBySoldService("Blog d'actualités", sold).covered).toBe(false);
    expect(coveredBySoldService("", sold).covered).toBe(false);
  });
  it("détecte les demandes hors périmètre, ne conclut jamais « inclus » et laisse le doute à un humain", () => {
    const sold = [{ code: "booking_form", label: "Formulaire de réservation" }];
    expect(classifyRequest("Nous voulons aussi une boutique en ligne avec panier", sold)).toMatchObject({ verdict: "out_of_scope", extra: "Vente en ligne / paiement" });
    expect(classifyRequest("Pouvez-vous ajouter 3 pages supplémentaires ?", sold).verdict).toBe("out_of_scope");
    expect(classifyRequest("Ajoutez un blog pour nos actualités", sold).verdict).toBe("out_of_scope");
    expect(classifyRequest("Ajoutez une version anglaise du site (traduction)", sold).verdict).toBe("out_of_scope");
    expect(classifyRequest("Un système de réservation en ligne, comme prévu", sold).verdict).toBe("needs_human");   // le devis semble le couvrir
    expect(classifyRequest("Changer la couleur du bouton", sold).verdict).toBe("needs_human");
    for (const d of ["Changer la couleur", "Un blog", "Réservation en ligne", "Une app mobile", "rien de précis"]) expect(classifyRequest(d, sold).verdict).not.toBe("in_scope" as never);
  });
});

describe("plan de réalisation : tâches, dépendances, progression", () => {
  const spec = () => buildSpecification({ dossier: dossier(), info: planInfoItems(dossier(), "h").map((i) => ({ key: i.key, label: i.label, status: i.status, value: i.value, required: i.required })) }).content;
  it("génère des tâches complètes (critères d'acceptation, dépendances connues) sans cycle", () => {
    const plan = buildPlan(spec(), false);
    expect(plan.length).toBeGreaterThan(10);
    expect(plan.every((t) => t.acceptance.length >= 1 && t.title.length >= 3)).toBe(true);
    const keys = new Set(plan.map((t) => t.key));
    expect(plan.every((t) => t.dependsOn.every((d) => keys.has(d)))).toBe(true);
    expect(findCycle(plan.flatMap((t) => t.dependsOn.map((d) => [t.key, d] as const)))).toBeNull();
    expect(plan.some((t) => t.phase === "backend")).toBe(false);                        // aucune base : aucun back-end
    expect(plan.filter((t) => t.phase === "frontend").length).toBeGreaterThanOrEqual(5);
    expect(plan.at(-1)!.phase).toBe("delivery_prep");
  });
  it("avec une base de données : tâche de schéma, et les fonctions dynamiques en dépendent", () => {
    const plan = buildPlan(spec(), true);
    expect(plan.some((t) => t.key === "db" && t.phase === "backend")).toBe(true);
    expect(findCycle(plan.flatMap((t) => t.dependsOn.map((d) => [t.key, d] as const)))).toBeNull();
    const booking = plan.find((t) => /réservation/i.test(t.title))!;
    expect(booking.phase).toBe("backend");
    expect(booking.dependsOn).toContain("db");
  });
  it("ne planifie jamais une fonctionnalité hors périmètre", () => {
    const d = dossier({}, ["Formulaire de réservation", "Boutique en ligne avec paiement"]);
    const s = buildSpecification({ dossier: d, info: planInfoItems(d, "h").map((i) => ({ key: i.key, label: i.label, status: i.status, value: i.value, required: i.required })) }).content;
    expect(buildPlan(s, false).some((t) => /boutique/i.test(t.title))).toBe(false);
  });
  it("détecte les cycles et les dépendances non terminées", () => {
    expect(findCycle([["a", "b"], ["b", "c"], ["c", "a"]])).toEqual(["a", "b", "c", "a"]);
    expect(findCycle([["a", "b"], ["b", "c"]])).toBeNull();
    expect(findCycle([["a", "a"]])).toEqual(["a", "a"]);
    const tasks = [{ id: "1", status: "done" }, { id: "2", status: "in_progress" }, { id: "3", status: "cancelled" }] as Pick<TaskRow, "id" | "status">[];
    expect(unmetDependencies({ id: "9", dependsOn: ["1", "2", "3"] }, tasks)).toEqual(["2"]);
    expect(unmetDependencies({ id: "9", dependsOn: [] }, tasks)).toEqual([]);
  });
  it("mesure la progression et les retards, jalons par phase", () => {
    const p = progressOfTasks([{ status: "done", dueOn: null }, { status: "in_progress", dueOn: "2026-01-01" }, { status: "blocked", dueOn: null }, { status: "todo", dueOn: null }, { status: "cancelled", dueOn: null }], "2026-06-01");
    expect(p).toEqual({ total: 4, done: 1, inProgress: 1, blocked: 1, todo: 1, percent: 25, overdue: 1 });
    expect(progressOfTasks([], "2026-06-01").percent).toBe(0);
    expect(milestonesFor(["tests", "design", "preparation"]).map((m) => m.code)).toEqual(["preparation", "design", "tests"]);
  });
});

describe("infrastructure : contrats uniquement, comptes du client, aucun secret", () => {
  it("détecte les secrets en clé et en valeur, et refuse de les consigner", () => {
    expect(containsSecret({ password: "x" })).toBe(true);
    expect(containsSecret({ nested: { apiKey: "x" } })).toBe(true);
    expect(containsSecret({ list: [{ service_role: "x" }] })).toBe(true);
    expect(containsSecret({ v: "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZSJ9.abcdefghij" })).toBe(true);
    expect(containsSecret({ v: "-----BEGIN PRIVATE KEY-----" })).toBe(true);
    expect(containsSecret({ v: "postgresql://user:motdepasse@host/db" })).toBe(true);
    expect(containsSecret({ v: "sk_live_abcdefgh1234" })).toBe(true);
    expect(containsSecret({ name: "NEXT_PUBLIC_SITE_URL", sensitive: true })).toBe(false);
    expect(() => assertNoSecrets({ token: "x" }, "la configuration")).toThrow(/Secret détecté/);
    expect(() => assertNoSecrets({ name: "x" }, "la configuration")).not.toThrow();
  });
  it("les plans décrivent des noms de variables, jamais des valeurs ; aucun secret", () => {
    const v = vercelPlan({ reference: "ONB-2026-0001", needsDatabase: true });
    expect(containsSecret(v)).toBe(false);
    const env = v["envVars"] as { name: string; sensitive: boolean; value?: unknown }[];
    expect(env.every((e) => !("value" in e))).toBe(true);
    expect(env.find((e) => e.name === "SUPABASE_SERVICE_ROLE_KEY")?.sensitive).toBe(true);
    expect((v["deployStrategy"] as { productionApproval: string }).productionApproval).toBe("human");
    expect(vercelPlan({ reference: "R", needsDatabase: false })["envVars"]).toHaveLength(1);
    const s = supabasePlan({ reference: "ONB-2026-0001" });
    expect(s["isolation"]).toBe("dedicated_client_project");
    expect(containsSecret(s)).toBe(false);
    expect(containsSecret(domainPlan("exemple-client.test"))).toBe(false);
  });
  it("l'accès de l'agence est une invitation officielle, limitée, temporaire (≤ 90 jours) et jamais un mot de passe", () => {
    const today = "2026-12-03";
    expect(validateAccess({ mode: "official_invitation", role: "collaborator", expiresOn: "2027-01-02" }, today)).toEqual([]);
    expect(validateAccess({ mode: "password", role: "collaborator", expiresOn: "2027-01-02" }, today).join(" ")).toMatch(/jamais un mot de passe/);
    expect(validateAccess({ mode: "official_invitation", role: "owner", expiresOn: "2027-01-02" }, today).join(" ")).toMatch(/jamais propriétaire/);
    expect(validateAccess({ mode: "official_invitation", role: "collaborator", expiresOn: null }, today).join(" ")).toMatch(/expiration est exigée/);
    expect(validateAccess({ mode: "official_invitation", role: "collaborator", expiresOn: "2026-12-01" }, today).join(" ")).toMatch(/dans le futur/);
    expect(validateAccess({ mode: "official_invitation", role: "collaborator", expiresOn: "2027-06-01" }, today).join(" ")).toMatch(/trop long/);
    expect(validateAccess({ mode: "client_operated", role: "none", expiresOn: null }, today)).toEqual([]);
  });
  it("domaine : validation du nom, instructions DNS sans valeur inventée", () => {
    expect(isDomain("chez-soleil.gn")).toBe(true);
    expect(isDomain("www.chez-soleil.com")).toBe(true);
    expect(isDomain("pas un domaine")).toBe(false);
    expect(isDomain("http://x.com")).toBe(false);
    const dns = dnsInstructions("chez-soleil.gn");
    expect(dns.map((r) => r.type)).toEqual(["A", "CNAME", "TXT"]);
    expect(dns.every((r) => !/\d+\.\d+\.\d+\.\d+/.test(r.value))).toBe(true);          // aucune adresse IP devinée
    expect((domainPlan("pas un domaine")["dnsInstructions"] as unknown[]).length).toBe(0);
  });
  it("la seule passerelle fournie refuse tout appel externe", async () => {
    const g = new DisabledInfrastructureGateway();
    for (const call of [() => g.createProject(), () => g.deploy(), () => g.checkHttps(), () => g.verifyDomainOwnership(), () => g.inviteCollaborator()]) {
      await expect(call()).rejects.toBeInstanceOf(ExternalCallsDisabledError);
    }
    await expect(g.deploy()).rejects.toThrow(/Appel externe désactivé/);
  });
});

describe("conditions financières de mise en production et de livraison", () => {
  const m = (over: Partial<MoneySnapshot> = {}): MoneySnapshot => ({ total: 2_000_000, depositRequired: 1_000_000, confirmed: 1_000_000, declaredUnconfirmed: 0, agreementRecorded: true, quoteMatches: true, ...over });
  it("mise en production : accord enregistré + acompte ≥ 50 % confirmé ; les paiements déclarés ne comptent pas", () => {
    expect(launchProblems(m())).toEqual([]);
    expect(launchProblems(m({ confirmed: 999_999, declaredUnconfirmed: 1_000_000 })).join(" ")).toMatch(/Acompte non confirmé/);
    expect(launchProblems(m({ agreementRecorded: false })).join(" ")).toMatch(/accord commercial/);
    expect(launchProblems(m({ quoteMatches: false })).join(" ")).toMatch(/ne correspond plus/);
    expect(launchProblems(m({ depositRequired: 900_000 })).join(" ")).toMatch(/inférieur à 50 %/);
  });
  it("livraison : le solde complet confirmé est exigé", () => {
    expect(deliveryFinancialProblems(m({ confirmed: 1_999_999 })).join(" ")).toMatch(/Solde non confirmé : 1999999 sur 2000000/);
    expect(deliveryFinancialProblems(m({ confirmed: 2_000_000 }))).toEqual([]);
    expect(balanceRemaining(m())).toBe(1_000_000);
    expect(balanceRemaining(m({ confirmed: 3_000_000 }))).toBe(0);
  });
  it("la livraison réunit toutes les conditions", () => {
    const base = { money: m({ confirmed: 2_000_000 }), finalValidated: true, reportClean: true, blockedTasks: 0, blocked: null, items: [{ code: "final_site" as const, status: "ready" as const }], hasDelivery: true };
    expect(deliveryProblems(base)).toEqual([]);
    expect(deliveryProblems({ ...base, finalValidated: false })).toEqual(["La validation finale du client est absente."]);
    expect(deliveryProblems({ ...base, reportClean: false }).join(" ")).toMatch(/rapport de tests/);
    expect(deliveryProblems({ ...base, blockedTasks: 2 }).join(" ")).toMatch(/2 tâche/);
    expect(deliveryProblems({ ...base, blocked: "x" }).join(" ")).toMatch(/projet est bloqué/);
    expect(deliveryProblems({ ...base, items: [{ code: "documentation", status: "pending" }] }).join(" ")).toMatch(/Documentation/);
    expect(deliveryProblems({ ...base, hasDelivery: false }).join(" ")).toMatch(/Aucun dossier de livraison/);
    expect(itemsProblems([{ code: "final_site", status: "not_applicable" }])).toEqual([]);
    expect(buildProcesVerbal({ reference: "R", companyName: "C", projectType: "t", quoteNumber: "Q", currency: "GNF", total: 10, confirmedPaid: 10, specVersion: 2, reportNumber: 1, items: [], deliveredOn: "2026-12-03", clientSignatory: "M", signedByRef: "h" })).toMatchObject({ money: { fullyPaid: true } });
  });
});

describe("tests avant livraison", () => {
  it("la liste couvre tous les contrôles demandés ; fonctions dynamiques et intégrations seulement si le projet en a", () => {
    const codes = (p: { needsDatabase: boolean; hasIntegrations: boolean }) => checklistFor(p).map((c) => c.code);
    for (const c of ["mobile", "desktop", "navigation", "links", "forms", "images", "performance", "seo", "accessibility", "security", "https", "no_demo_data", "no_secrets"]) expect(codes({ needsDatabase: false, hasIntegrations: false })).toContain(c);
    expect(codes({ needsDatabase: false, hasIntegrations: false })).not.toContain("dynamic_features");
    expect(codes({ needsDatabase: true, hasIntegrations: true })).toEqual(expect.arrayContaining(["dynamic_features", "integrations"]));
    expect(checklistFor({ needsDatabase: true, hasIntegrations: true }).filter((c) => ["https", "security", "no_secrets", "no_demo_data"].includes(c.code)).every((c) => c.blocking)).toBe(true);
  });
  it("un problème bloquant = contrôle bloquant en échec OU non vérifié", () => {
    const s = summarize([{ blocking: true, result: "pass" }, { blocking: true, result: "fail" }, { blocking: true, result: "pending" }, { blocking: false, result: "fail" }, { blocking: true, result: "not_applicable" }]);
    expect(s).toMatchObject({ total: 5, blocking: 2, warnings: 1, clean: false });
    expect(summarize([{ blocking: true, result: "pass" }, { blocking: false, result: "fail" }]).clean).toBe(true);
    expect(summarize([]).clean).toBe(false);
  });
  it("repère les données de démonstration et les secrets exposés (sans jamais renvoyer l'extrait complet d'un secret)", () => {
    expect(findDemoData([{ path: "a.html", content: "<p>Lorem ipsum dolor sit amet</p>" }, { path: "b.html", content: "contact@exemple-fictif.test" }, { path: "c.html", content: "Bienvenue chez Soleil" }]).map((x) => x.path)).toEqual(["a.html", "a.html", "b.html"]);
    expect(findDemoData([{ path: "c.html", content: "Bienvenue chez Soleil" }])).toEqual([]);
    const leaks = findExposedSecrets([
      { path: ".env", content: "SUPABASE_SERVICE_ROLE_KEY=abcdefghijklmnop1234" }, { path: ".env.example", content: "" }, { path: "src/a.ts", content: "const k = 'sk_live_abcdefgh1234';" },
      { path: "config.json", content: '{"apiKey":"x"}' }, { path: "ok.ts", content: "export const a = 1;" },
    ]);
    expect(leaks.map((l) => l.path)).toEqual(expect.arrayContaining([".env", "src/a.ts", "config.json"]));
    expect(leaks.map((l) => l.path)).not.toContain("ok.ts");
    expect(JSON.stringify(leaks)).not.toMatch(/sk_live_abcdefgh1234|abcdefghijklmnop1234/);
    expect(checkHttpsUrls(["http://client.gn", "https://client.gn", "pas une url", "http://localhost:3000"]).map((p) => p.url)).toEqual(["http://client.gn", "pas une url"]);
  });
});

describe("validations du client : le silence n'est jamais une validation", () => {
  it("interpréter un silence ne produit aucune décision", () => {
    expect(interpretSilence()).toMatchObject({ valid: false, decision: null });
  });
  it("une décision exige une personne nommée, un canal et une preuve ; le cahier désigne la version exacte", () => {
    const base = { kind: "preview", itemLabel: "Version de prévisualisation", versionRef: "build-42", decision: "approved", authorName: "Mariama Test", channel: "whatsapp", evidence: "Message du client : « validé »" };
    expect(clientDecisionSchema.safeParse(base).success).toBe(true);
    expect(clientDecisionSchema.safeParse({ ...base, evidence: "ok" }).success).toBe(false);
    expect(clientDecisionSchema.safeParse({ ...base, authorName: "" }).success).toBe(false);
    expect(clientDecisionSchema.safeParse({ ...base, decision: "tacit" }).success).toBe(false);
    expect(clientDecisionSchema.safeParse({ ...base, decision: "silence" }).success).toBe(false);
    expect(clientDecisionSchema.safeParse({ ...base, kind: "spec" }).success).toBe(false);
    expect(clientDecisionSchema.safeParse({ ...base, kind: "spec", specVersionId: "44444444-4444-4444-8444-444444444444" }).success).toBe(true);
  });
  it("un blocage de tâche exige un motif ; un fichier déposé est contrôlé (type, taille, nom)", () => {
    expect(taskStatusSchema.safeParse({ status: "blocked" }).success).toBe(false);
    expect(taskStatusSchema.safeParse({ status: "blocked", blockedReason: "Attente du logo" }).success).toBe(true);
    expect(checkUpload({ name: "logo.png", type: "image/png", size: 1000 })).toBeNull();
    expect(checkUpload({ name: "a.exe", type: "application/x-msdownload", size: 10 })).toMatch(/non autorisé/);
    expect(checkUpload({ name: "image.svg", type: "image/svg+xml", size: 10 })).toMatch(/non autorisé/);   // SVG : peut contenir du script
    expect(checkUpload({ name: "logo.png", type: "image/png", size: 5_000_001 })).toMatch(/volumineux/);
    expect(checkUpload({ name: "../x.png", type: "image/png", size: 10 })).toMatch(/Nom de fichier/);
    expect(checkUpload({ name: "x.png", type: "image/png", size: 0 })).toMatch(/vide/);
  });
});
