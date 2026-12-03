import { describe, expect, it } from "vitest";
import { AGENTS } from "@/agents";
import { automaticEdges, downstreamOf, HUMAN_HANDOFFS, upstreamOf, workflowEdges, agentForStep } from "@/agents/agency-orchestrator/dependencies";
import { DISPATCH_VERSION, MANUAL_DISPATCH_STEPS, MAX_MANUAL_RELAUNCHES, ROLE_PERMISSIONS, can, decideRight, dispatchRefusal, relaunchRefusal } from "@/agents/agency-orchestrator/policies";
import { emptyStats, healthState, operationalState, successRate } from "@/agents/agency-orchestrator/registry";
import { detectCycle, order, readiness } from "@/agents/agency-orchestrator/scheduler";
import { PERMISSIONS, ROLES } from "@/agents/agency-orchestrator/types";
import { decisionSchema, dispatchSchema, incidentResolveSchema, relaunchSchema } from "@/agents/agency-orchestrator/validation";
import { csvCell, toCsv } from "@/agents/agency-orchestrator/analytics";
import { JOB_STEPS } from "@/core/jobs";

describe("Dépendances : uniquement celles des contrats", () => {
  it("les arêtes automatiques sont exactement celles de produces → consumes", () => {
    expect(automaticEdges().map((e) => `${e.from}>${e.to}:${e.step}`).sort()).toEqual([
      "business-research>website-builder:build_demo", "prospector>website-auditor:audit", "website-auditor>business-research:research", "website-builder>demo-publisher:publish_demo",
    ]);
  });
  it("aucun agent aval (publisher, outreach, sales, onboarding) n'a de suite automatique", () => {
    for (const id of ["demo-publisher", "outreach", "sales-manager", "client-onboarding"] as const) expect(automaticEdges().filter((e) => e.from === id)).toEqual([]);
  });
  it("les passages de relais humains sont étiquetés humains, justifiés, et jamais confondus avec des arêtes automatiques", () => {
    expect(HUMAN_HANDOFFS.every((e) => e.kind === "human" && e.step === null && e.label.length > 20)).toBe(true);
    expect(HUMAN_HANDOFFS.map((e) => `${e.from}>${e.to}`)).toEqual(["demo-publisher>outreach", "outreach>sales-manager", "sales-manager>client-onboarding"]);
    const auto = new Set(automaticEdges().map((e) => `${e.from}>${e.to}`));
    for (const h of HUMAN_HANDOFFS) expect(auto.has(`${h.from}>${h.to}`)).toBe(false);
    expect(workflowEdges()).toHaveLength(7);
  });
  it("chaque étape (sauf purge) a un agent propriétaire d'après les contrats ; amont et aval se déduisent du graphe", () => {
    for (const s of JOB_STEPS) expect(agentForStep(s)).not.toBeUndefined();
    expect(agentForStep("audit")).toBe("website-auditor");
    expect(upstreamOf("website-builder").map((e) => e.from)).toEqual(["business-research"]);
    expect(downstreamOf("prospector").map((e) => e.to)).toEqual(["website-auditor"]);
  });
  it("l'orchestrateur n'est pas un neuvième agent : le registre en contient huit", () => { expect(AGENTS).toHaveLength(8); expect(AGENTS.map((a) => a.id)).not.toContain("orchestrator" as never); });
});

describe("Politiques : relance et planification", () => {
  const base = { step: "audit", status: "failed", errorClass: "transient", businessStatus: "analyzed", businessId: "b", priorRelaunches: 0, equivalentActive: false } as const;
  it("une tâche échouée transitoire se relance", () => expect(relaunchRefusal(base)).toBeNull());
  it.each([
    [{ status: "done" }, /échouée/], [{ status: "running" }, /échouée/], [{ status: "needs_human" }, /échouée/], [{ errorClass: "permanent" }, /permanente/],
    [{ step: "provision" }, /jamais relancée/], [{ businessStatus: "excluded" }, /arrêté/], [{ priorRelaunches: MAX_MANUAL_RELAUNCHES }, /Limite/], [{ equivalentActive: true }, /équivalente/],
  ] as const)("relance refusée : %j", (over, msg) => expect(relaunchRefusal({ ...base, ...over } as never)).toMatch(msg));
  it("planification : seulement audit / recherche / démonstration, avec prospect actif et prérequis", () => {
    expect(MANUAL_DISPATCH_STEPS).toEqual(["audit", "research", "build_demo"]);
    const d = { step: "audit", businessId: "b", businessStatus: "detected", equivalentActive: false, hasPrerequisite: true } as const;
    expect(dispatchRefusal(d)).toBeNull();
    expect(dispatchRefusal({ ...d, step: "provision" })).toMatch(/interdite/);
    expect(dispatchRefusal({ ...d, step: "publish_demo" })).toMatch(/non planifiable/);
    expect(dispatchRefusal({ ...d, businessId: null })).toMatch(/prospect/i);
    expect(dispatchRefusal({ ...d, businessStatus: "refused" })).toMatch(/arrêté/);
    expect(dispatchRefusal({ ...d, step: "build_demo", hasPrerequisite: false })).toMatch(/dossier de recherche complet/);
    expect(DISPATCH_VERSION).toBe("cmd-1");
  });
});

describe("Droits : matrice des rôles", () => {
  it("tous les droits existent, aucun rôle n'en invente", () => { for (const r of ROLES) for (const p of ROLE_PERMISSIONS[r]) expect(PERMISSIONS).toContain(p); });
  it("l'observateur est en lecture seule ; le chef de projet ne décide que sur l'onboarding ; le responsable technique ne touche pas à la finance", () => {
    expect(ROLE_PERMISSIONS.observer.every((p) => p.endsWith(".view") || p === "search.use")).toBe(true);
    expect(ROLE_PERMISSIONS.project_manager.filter((p) => p.startsWith("approvals.decide"))).toEqual(["approvals.decide.onboarding"]);
    expect(can("tech_manager", "finance.view")).toBe(false);
    expect(can("sales_manager", "tasks.control")).toBe(false);
    expect(can(null, "dashboard.view")).toBe(false);
  });
  it("chaque type de validation correspond à un droit de décision distinct", () => {
    expect(decideRight("build_review")).toBe("approvals.decide.builder"); expect(decideRight("outreach_message")).toBe("approvals.decide.outreach");
    expect(decideRight("quote_version")).toBe("approvals.decide.sales"); expect(decideRight("handoff")).toBe("approvals.decide.sales"); expect(decideRight("spec_version")).toBe("approvals.decide.onboarding");
  });
});

describe("États : opérationnel et santé sont deux axes indépendants", () => {
  const s = (over: Partial<ReturnType<typeof emptyStats>> = {}) => ({ ...emptyStats("prospector"), ...over });
  it("état opérationnel d'après la charge réelle", () => {
    const d = { status: "in_progress" } as const;
    expect(operationalState(d, s())).toBe("available");
    expect(operationalState(d, s({ queued: 2 }))).toBe("waiting");
    expect(operationalState(d, s({ needsHuman: 1 }))).toBe("waiting");
    expect(operationalState(d, s({ running: 1, queued: 5 }))).toBe("working");
    expect(operationalState({ status: "planned" }, s({ running: 1 }))).toBe("not_wired");
  });
  it("santé d'après les issues récentes seulement, « inconnu » sans assez de données", () => {
    const w = (o: Partial<ReturnType<typeof emptyStats>["window"]>) => ({ ...emptyStats("prospector").window, ...o });
    expect(healthState(s())).toBe("unknown");
    expect(healthState(s({ window: w({ done: 2 }) }))).toBe("unknown");
    expect(healthState(s({ window: w({ done: 9 }) }))).toBe("healthy");
    expect(healthState(s({ window: w({ done: 7, retry: 2 }) }))).toBe("degraded");
    expect(healthState(s({ window: w({ done: 1, failed: 2 }) }))).toBe("failing");
    expect(healthState(s({ window: w({ done: 9 }), stuck: 1 }))).toBe("degraded");
    expect(healthState(s({ window: w({ done: 4, needsHuman: 4 }) }))).toBe("healthy");   // un besoin d'humain n'est pas une panne
  });
  it("un agent peut être à la fois « en cours de travail » et « en erreur » ; « disponible » et « sain » : jamais déduits l'un de l'autre", () => {
    const failing = s({ running: 1, window: { done: 0, retry: 0, failed: 5, expired: 0, needsHuman: 0 } });
    expect([operationalState({ status: "in_progress" }, failing), healthState(failing)]).toEqual(["working", "failing"]);
    const idle = s({ window: { done: 9, retry: 0, failed: 0, expired: 0, needsHuman: 0 } });
    expect([operationalState({ status: "in_progress" }, idle), healthState(idle)]).toEqual(["available", "healthy"]);
  });
  it("taux de réussite : tâches terminées / (terminées + échouées), null sans donnée", () => {
    expect(successRate(s())).toBeNull();
    expect(successRate(s({ total: { done: 3, failed: 1, attempts: 6 } }))).toBe(0.75);
  });
});

describe("Ordonnancement : priorité, ancienneté, dépendances", () => {
  const p = (id: string, priority: number, createdAt: string, afterId: string | null = null) => ({ id, priority, createdAt, afterId, notBefore: null, expiresAt: null });
  it("priorité d'abord, puis ancienneté, puis identifiant (ordre stable)", () => {
    expect(order([p("c", 5, "2026-01-02"), p("a", 5, "2026-01-01"), p("z", 1, "2026-01-09"), p("b", 5, "2026-01-01")]).map((x) => x.id)).toEqual(["z", "a", "b", "c"]);
  });
  it("une demande n'est prête que si sa dépendance est terminée, qu'elle n'a pas expiré et que l'heure est venue", () => {
    const now = new Date("2026-06-01T12:00:00Z");
    expect(readiness(p("a", 5, "x"), "none", now).ready).toBe(true);
    expect(readiness(p("a", 5, "x", "dep"), "dispatched_open", now).ready).toBe(false);
    expect(readiness(p("a", 5, "x", "dep"), "dispatched_done", now).ready).toBe(true);
    expect(readiness(p("a", 5, "x", "dep"), "failed", now).reason).toMatch(/échoué/);
    expect(readiness({ ...p("a", 5, "x"), expiresAt: "2026-05-01T00:00:00Z" }, "none", now).reason).toBe("expirée");
    expect(readiness({ ...p("a", 5, "x"), notBefore: "2026-07-01T00:00:00Z" }, "none", now).ready).toBe(false);
  });
  it("une dépendance circulaire est détectée", () => {
    expect(detectCycle([{ id: "a", afterId: "b" }, { id: "b", afterId: "a" }])).not.toBeNull();
    expect(detectCycle([{ id: "a", afterId: "b" }, { id: "b", afterId: null }])).toBeNull();
  });
});

describe("Validation des entrées", () => {
  const u = "6f1c2c9e-3b1a-4a4e-9d6a-1f0f4a8b9c10";
  it("une action sensible exige la confirmation explicite", () => {
    expect(relaunchSchema.safeParse({ jobId: u, reason: "Panne résolue" }).success).toBe(false);
    expect(relaunchSchema.safeParse({ jobId: u, reason: "Panne résolue", confirm: "yes" }).success).toBe(true);
    expect(dispatchSchema.safeParse({ step: "audit", businessId: u, reason: "Avant la visite", confirm: "yes" }).success).toBe(true);
    expect(dispatchSchema.safeParse({ step: "audit", businessId: "pas-un-uuid", reason: "Avant la visite", confirm: "yes" }).success).toBe(false);
    expect(dispatchSchema.safeParse({ step: "audit", businessId: u, priority: 12, reason: "Avant la visite", confirm: "yes" }).success).toBe(false);
  });
  it("un refus exige un motif ; une approbation non ; une note de résolution exige 5 caractères", () => {
    const d = { type: "handoff", objectId: u, version: "abcdef12", confirm: "yes" };
    expect(decisionSchema.safeParse({ ...d, decision: "approved" }).success).toBe(true);
    expect(decisionSchema.safeParse({ ...d, decision: "rejected" }).success).toBe(false);
    expect(decisionSchema.safeParse({ ...d, decision: "rejected", reason: "Montant erroné" }).success).toBe(true);
    expect(decisionSchema.safeParse({ ...d, type: "payment", decision: "approved" }).success).toBe(false);   // jamais un paiement
    expect(incidentResolveSchema.safeParse({ incidentId: u, note: "ok" }).success).toBe(false);
  });
});

describe("Export CSV", () => {
  it("neutralise les formules (injection) et protège séparateurs et guillemets", () => {
    for (const bad of ["=2+2", "+33123", "-1", "@SUM(A1)", "\tcmd", "=HYPERLINK(\"http://x\")"]) expect(csvCell(bad).replace(/^"/, "").startsWith("'")).toBe(true);
    expect(csvCell("a,b")).toBe('"a,b"'); expect(csvCell('dit "oui"')).toBe('"dit ""oui"""'); expect(csvCell(null)).toBe(""); expect(csvCell(42)).toBe("42");
    expect(toCsv([["a", "=1"]]).startsWith("﻿a,'=1")).toBe(true);
  });
});
