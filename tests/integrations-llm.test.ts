import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAiCompatibleProvider, createLlmProvider } from "@/integrations/llm/openai-compatible";
import { LLM_REQUESTS, LLM_TOKENS, createAssistantInterpreter, redact } from "@/integrations/llm/interpreter";
import type { LlmProvider, LlmRequest, LlmResult } from "@/integrations/llm/types";
import { loadIntegrationsConfig } from "@/integrations/config";
import { MemoryQuotaLedger, QuotaGuard } from "@/integrations/quota";
import { fakeFetch, reply } from "./helpers/fake-http";

const realGlobalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realGlobalFetch; vi.restoreAllMocks(); });

const rulesFor = (req = 5, tok = 1000) => [{ service: LLM_REQUESTS, period: "day" as const, limit: req, label: "requêtes du modèle" }, { service: LLM_TOKENS, period: "day" as const, limit: tok, label: "jetons du modèle" }];
class FakeLlm implements LlmProvider {
  readonly name = "fake"; calls: LlmRequest[] = [];
  constructor(private readonly out: () => Promise<LlmResult> | LlmResult) {}
  async complete(req: LlmRequest): Promise<LlmResult> { this.calls.push(req); return this.out(); }
}
const plan = (o: unknown, tokens = 100): LlmResult => ({ toolArguments: JSON.stringify(o), text: null, totalTokens: tokens });
const mk = (llm: LlmProvider | null, guard = new QuotaGuard(new MemoryQuotaLedger(), rulesFor())) => createAssistantInterpreter({ provider: llm, guard, maxOutputTokens: 300, timeoutMs: 1000 });

describe("client compatible OpenAI (Groq) : aucune requête réelle", () => {
  it("construit une requête chat/completions vers l'adresse du fournisseur, sans jamais exposer la clé dans une erreur", async () => {
    globalThis.fetch = vi.fn(() => { throw new Error("le vrai réseau ne doit jamais être appelé"); }) as unknown as typeof fetch;
    const { fetch: f, calls } = fakeFetch(() => reply(200, { choices: [{ message: { tool_calls: [{ function: { name: "submit_plan", arguments: "{\"understood\":false,\"steps\":[]}" } }] } }], usage: { total_tokens: 77 } }));
    const secret = "gsk_SECRET_KEY_VALUE_123456";
    const p = new OpenAiCompatibleProvider({ name: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: secret, model: "modele-test" }, f);
    const r = await p.complete({ system: "s", user: "u", tool: { name: "submit_plan", description: "d", parameters: {} }, maxOutputTokens: 50, timeoutMs: 1000 });
    expect(r.totalTokens).toBe(77);
    expect(calls[0]!.url).toBe("https://api.groq.com/openai/v1/chat/completions");
    const body = JSON.parse(calls[0]!.body!);
    expect(body).toMatchObject({ model: "modele-test", temperature: 0, max_tokens: 50 });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    const bad = fakeFetch(() => reply(401, { error: { message: secret } }));
    const err = await new OpenAiCompatibleProvider({ name: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: secret, model: "m" }, bad.fetch).complete({ system: "s", user: "u", tool: { name: "submit_plan", description: "d", parameters: {} }, maxOutputTokens: 50, timeoutMs: 1000 }).catch((e) => e as Error);
    expect(String(err)).not.toContain(secret);
    expect((err as Error).message).toMatch(/clé refusée/);
  });
  it("429 : erreur passagère avec le délai demandé ; http refusé ; fournisseur absent si désactivé", async () => {
    const { fetch: f } = fakeFetch(() => reply(429, {}, { "retry-after": "12" }));
    const e = await new OpenAiCompatibleProvider({ name: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "k".repeat(20), model: "m" }, f).complete({ system: "s", user: "u", tool: { name: "t", description: "d", parameters: {} }, maxOutputTokens: 10, timeoutMs: 1000 }).catch((x) => x);
    expect(e).toMatchObject({ errorClass: "transient", retryAfterMs: 12000 });
    expect(() => new OpenAiCompatibleProvider({ name: "x", baseUrl: "http://exemple.test", apiKey: "k".repeat(20), model: "m" })).toThrow(/https/);
    expect(createLlmProvider(loadIntegrationsConfig({}).llm)).toBeNull();
    const cfg = loadIntegrationsConfig({ ASSISTANT_LLM_PROVIDER: "groq", ASSISTANT_LLM_API_KEY: "k".repeat(20), ASSISTANT_LLM_MODEL: "m", ASSISTANT_LLM_ENABLED: "true" });
    expect(createLlmProvider(cfg.llm)?.name).toBe("groq");
  });
});

describe("interpréteur : règles d'abord, modèle en complément", () => {
  it("une demande comprise par les règles ne consomme AUCUN quota et n'appelle pas le modèle", async () => {
    const llm = new FakeLlm(() => plan({ understood: false, steps: [] }));
    const ledger = new MemoryQuotaLedger();
    const it = await mk(llm, new QuotaGuard(ledger, rulesFor()))("Trouve 5 restaurants à Conakry", {});
    expect(it).toMatchObject({ understood: true, source: "rules" });
    expect(llm.calls).toHaveLength(0);
    expect(ledger.entries).toHaveLength(0);
  });

  it("sans modèle activé : comportement inchangé (non compris, aucune exception)", async () => {
    const it = await mk(null)("peux-tu faire quelque chose d'incroyable ?", {});
    expect(it.understood).toBe(false);
  });

  it("le modèle transforme une demande libre en intentions TYPÉES et validées ; le pays vient du code ISO connu", async () => {
    const llm = new FakeLlm(() => plan({ understood: true, steps: [{ kind: "find_prospects", sector: "restaurant", city: "Dakar", country_code: "sn", count: 12 }, { kind: "analyze_prospects", scope: "previous" }] }, 120));
    const ledger = new MemoryQuotaLedger();
    const it = await mk(llm, new QuotaGuard(ledger, rulesFor()))("j'aimerais dénicher une douzaine de restos sénégalais, puis regarde leurs sites", { zone: "africa" });
    expect(it).toMatchObject({ understood: true, source: "llm" });
    expect(it.intents.map((i) => i.kind)).toEqual(["find_prospects", "analyze_prospects"]);
    expect(it.intents[0]!.params).toMatchObject({ sector: "restaurant", city: "Dakar", count: 12, zone: "africa" });
    expect(it.intents[0]!.params.country?.code).toBe("SN");
    expect(ledger.entries.map((e) => [e.service, e.units])).toEqual([[LLM_REQUESTS, 1], [LLM_TOKENS, 120]]);
  });

  it("un secteur inconnu devient « non pris en charge », jamais un secteur inventé ; un type d'action inconnu est rejeté", async () => {
    const a = await mk(new FakeLlm(() => plan({ understood: true, steps: [{ kind: "find_prospects", sector: "astronomie", city: "Paris" }] })))("j'aimerais dénicher des observatoires astronomiques", {});
    expect(a.intents[0]!.params.unsupportedSector).toBe("astronomie");
    expect(a.intents[0]!.params.sector).toBeUndefined();
    const b = await mk(new FakeLlm(() => plan({ understood: true, steps: [{ kind: "delete_everything" }] })))("détruis tout", {});
    expect(b).toMatchObject({ understood: false, source: "rules" });
    expect(b.note).toMatch(/invalide/);
  });

  it("le modèle peut déclarer la demande non comprise avec une question ; rien n'est lancé", async () => {
    const it = await mk(new FakeLlm(() => plan({ understood: false, steps: [], clarification: "Dans quelle ville ?" })))("nous aimerions des clients", {});
    expect(it).toMatchObject({ understood: false, source: "llm", note: "Dans quelle ville ?", intents: [] });
  });

  it("QUOTA atteint : repli propre sur les règles avec explication, sans appeler le modèle", async () => {
    const llm = new FakeLlm(() => plan({ understood: true, steps: [{ kind: "show_sales" }] }));
    const guard = new QuotaGuard(new MemoryQuotaLedger(), rulesFor(1));
    const ask = mk(llm, guard);
    expect((await ask("formule vague numéro un", {})).source).toBe("llm");
    const second = await ask("formule vague numéro deux", {});
    expect(second).toMatchObject({ understood: false, source: "rules" });
    expect(second.note).toMatch(/plafond.*requêtes du modèle/);
    expect(llm.calls).toHaveLength(1);
  });

  it("plafond de JETONS atteint : plus d'appel", async () => {
    const llm = new FakeLlm(() => plan({ understood: true, steps: [{ kind: "show_sales" }] }, 600));
    const ask = mk(llm, new QuotaGuard(new MemoryQuotaLedger(), rulesFor(50, 500)));
    await ask("demande libre un", {});
    const r = await ask("demande libre deux", {});
    expect(r.note).toMatch(/jetons/);
    expect(llm.calls).toHaveLength(1);
  });

  it("panne, délai ou JSON cassé : repli sur les règles, jamais d'exception", async () => {
    for (const out of [() => { throw new Error("réseau"); }, () => ({ toolArguments: "pas du json", text: null, totalTokens: 1 }), () => ({ toolArguments: null, text: "bonjour", totalTokens: 1 })]) {
      const it = await mk(new FakeLlm(out as () => LlmResult))("formule libre", {});
      expect(it.understood).toBe(false);
      expect(it.note).toBeTruthy();
    }
  });

  it("CONFIDENTIALITÉ : e-mails et numéros sont masqués avant l'envoi ; aucune donnée de prospect dans la requête", async () => {
    expect(redact("écris à jean@exemple.fr ou appelle +224 611 00 11 22")).toBe("écris à [e-mail] ou appelle [numéro]");
    const llm = new FakeLlm(() => plan({ understood: false, steps: [] }));
    await mk(llm)("je voudrais quelque chose de bien pour demain, écris à jean@exemple.fr ou +224611001122", { zone: "africa" });
    const sent = JSON.stringify(llm.calls[0]);
    expect(sent).not.toMatch(/jean@|611001122/);
    expect(sent).toMatch(/\[e-mail\]/);
  });
});
