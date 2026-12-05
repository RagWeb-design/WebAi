import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GuardedProvider, OVERPASS_REQUESTS } from "@/agents/prospector/guarded-provider";
import { OverpassProvider } from "@/agents/prospector/overpass-provider";
import { ProspectorAgent } from "@/agents/prospector/prospector";
import { DisabledBrowserAnalyzer } from "@/agents/website-auditor/browser";
import { DisabledSiteBrowser } from "@/agents/website-builder/browser";
import { loadProspectingEnv } from "@/core/env";
import { createAssistantInterpreter, LLM_REQUESTS, LLM_TOKENS } from "@/integrations/llm/interpreter";
import { EventsQueryCache, EventsQuotaLedger, MemoryQuotaLedger, QuotaGuard } from "@/integrations/quota";
import { buildProspectingHandlers } from "@/runners/handlers";
import { startProspectingRunner } from "@/runners/prospecting";
import { runAssistant, type OrchestratorDeps } from "@/workspace/orchestrator";
import type { ZoneSelection } from "@/workspace/zones";
import { prospecting } from "./helpers/builder-db";
import { newTestDb, type TestDb } from "./helpers/db";
import { fakeFetch, reply } from "./helpers/fake-http";

let db: TestDb;
beforeEach(async () => { db = await newTestDb(); });
afterEach(async () => db.close());

const OSM = { elements: [{ type: "node", id: 11, lat: 9.5, lon: -13.7, tags: { name: "Maquis du Port", amenity: "restaurant", phone: "+224 622 33 44 55" } }, { type: "node", id: 12, lat: 9.5, lon: -13.7, tags: { name: "Café Central", amenity: "cafe" } }] };

/** Orchestrateur avec une source OpenStreetMap SIMULÉE (aucun réseau) : le flux réel (tâche discover, base, événements) est exercé. */
function osmDeps(cap: number, http = fakeFetch(() => reply(200, OSM))) {
  const env = loadProspectingEnv({ PROSPECTOR_PROVIDER: "openstreetmap" });
  const reader = prospecting(db);
  const { handlers } = buildProspectingHandlers({ db: reader, env: loadProspectingEnv({}), browser: new DisabledBrowserAnalyzer(), siteBrowser: new DisabledSiteBrowser(), fetcherFactory: () => { throw new Error("aucun réseau"); } });
  const provider = new GuardedProvider(new OverpassProvider({ fetchImpl: http.fetch }), { guard: new QuotaGuard(new EventsQuotaLedger(reader), [{ service: OVERPASS_REQUESTS, period: "day", limit: cap, label: "requêtes OpenStreetMap (Overpass)" }]), cache: new EventsQueryCache(reader), service: OVERPASS_REQUESTS, ttlMs: 86_400_000 });
  handlers.discover = new ProspectorAgent({ db: reader, provider, maxResultsCap: 40 });
  const deps: OrchestratorDeps = { db: reader, env, handlers, allowedSteps: startProspectingRunner({}).allowedSteps };
  return { deps, http };
}
const ask = (deps: OrchestratorDeps, text: string, interpreter?: Parameters<typeof runAssistant>[2]) => runAssistant(deps, { requestId: randomUUID(), text, zone: "africa" as ZoneSelection }, interpreter);

describe("assistant + OpenStreetMap (gratuit)", () => {
  it("annonce la source réelle gratuite et son attribution ; AUCUNE confirmation (non payante) ; prospects source openstreetmap", async () => {
    const { deps } = osmDeps(5);
    const r = await ask(deps, "Trouve 5 restaurants à Conakry");
    const s = r.steps[0]!;
    expect(s.status).toBe("done");
    expect(s.actionClass).not.toBe("sensitive");
    const text = JSON.stringify(r);
    expect(text).toMatch(/OpenStreetMap/);
    expect(text).toMatch(/ODbL/);
    expect(text).not.toMatch(/DONNÉES DE TEST/);
    expect((await db.query<{ source: string }>("select distinct source from agency.businesses")).rows).toEqual([{ source: "openstreetmap" }]);
  });

  it("cache : la même recherche refaite n'envoie AUCUNE nouvelle requête et le dit", async () => {
    const { deps, http } = osmDeps(5);
    await ask(deps, "Trouve 5 restaurants à Conakry");
    const again = await ask(deps, "Trouve 5 restaurants à Conakry");
    expect(http.calls).toHaveLength(1);
    expect(JSON.stringify(again)).toMatch(/déjà été faite récemment.*cache/);
  });

  it("QUOTA atteint : étape « Impossible actuellement » avec message clair, aucune requête, rien de facturé", async () => {
    const { deps, http } = osmDeps(1);
    await ask(deps, "Trouve 5 restaurants à Conakry");
    const blocked = await ask(deps, "Trouve 5 hôtels à Conakry");
    expect(blocked.steps[0]!.status).toBe("blocked");
    expect(blocked.steps[0]!.summary).toMatch(/Quota gratuit atteint.*requêtes OpenStreetMap/);
    expect(http.calls).toHaveLength(1);
  });

  it("source de test : toujours annoncée « données de test fictives » (jamais présentée comme réelle)", async () => {
    const env = loadProspectingEnv({});
    const { handlers } = buildProspectingHandlers({ db: prospecting(db), env, browser: new DisabledBrowserAnalyzer(), siteBrowser: new DisabledSiteBrowser(), fetcherFactory: () => { throw new Error("aucun réseau"); } });
    const r = await ask({ db: prospecting(db), env, handlers, allowedSteps: startProspectingRunner({}).allowedSteps }, "Trouve 3 restaurants à Conakry");
    expect(JSON.stringify(r)).toMatch(/DONNÉES DE TEST FICTIVES/);
  });
});

describe("assistant + modèle de langage gratuit : l'orchestrateur et la politique restent maîtres", () => {
  const llm = (steps: unknown[]) => ({ name: "fake", async complete() { return { toolArguments: JSON.stringify({ understood: true, steps }), text: null, totalTokens: 90 }; } });
  const guard = () => new QuotaGuard(new MemoryQuotaLedger(), [{ service: LLM_REQUESTS, period: "day", limit: 10, label: "requêtes" }, { service: LLM_TOKENS, period: "day", limit: 10000, label: "jetons" }]);

  it("une demande libre devient un plan exécuté par les VRAIS agents ; la réponse indique l'interprétation par le modèle", async () => {
    const { deps } = osmDeps(5);
    const interpreter = createAssistantInterpreter({ provider: llm([{ kind: "find_prospects", sector: "restaurant", city: "Conakry", country_code: "GN", count: 5 }]), guard: guard(), maxOutputTokens: 300, timeoutMs: 1000 });
    const r = await ask(deps, "j'aimerais dénicher quelques restaurants sympas du côté de Conakry", interpreter);
    expect(r.steps[0]!.kind).toBe("find_prospects");
    expect(r.steps[0]!.status).toBe("done");
    expect(r.text).toMatch(/modèle de langage gratuit/);
    expect(Number((await db.query<{ n: string }>("select count(*) n from agency.jobs where step = 'discover'")).rows[0]!.n)).toBe(1);
  });

  it("une action sensible proposée par le modèle exige TOUJOURS la confirmation : rien n'est lancé sans elle", async () => {
    const { deps } = osmDeps(5);
    const interpreter = createAssistantInterpreter({ provider: llm([{ kind: "send_email_campaign" }]), guard: guard(), maxOutputTokens: 300, timeoutMs: 1000 });
    const r = await ask(deps, "formule libre : expédie tout de suite la grande vague de courriels", interpreter);
    expect(JSON.stringify(r)).not.toMatch(/"status":"done"/);
    expect(Number((await db.query<{ n: string }>("select count(*) n from agency.jobs")).rows[0]!.n)).toBe(0);
    expect(Number((await db.query<{ n: string }>("select count(*) n from agency.outreach_messages")).rows[0]!.n)).toBe(0);
  });

  it("modèle hors quota : la réponse « non comprise » explique le plafond, sans erreur", async () => {
    const { deps } = osmDeps(5);
    const g = new QuotaGuard(new MemoryQuotaLedger(), [{ service: LLM_REQUESTS, period: "day", limit: 0 + 1, label: "requêtes du modèle" }, { service: LLM_TOKENS, period: "day", limit: 1000, label: "jetons du modèle" }]);
    const interpreter = createAssistantInterpreter({ provider: llm([]), guard: g, maxOutputTokens: 300, timeoutMs: 1000 });
    await ask(deps, "formule libre numéro un", interpreter); // consomme l'unique requête
    const r = await ask(deps, "formule libre numéro deux", interpreter);
    expect(r.understood).toBe(false);
    expect(r.text).toMatch(/plafond/);
  });
});
