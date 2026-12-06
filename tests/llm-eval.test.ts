import { describe, expect, it } from "vitest";
import { EVAL_CASES, runEval, scoreCase, type EvalCase } from "@/integrations/llm/eval-cases";
import { LLM_REQUESTS, LLM_TOKENS, createAssistantInterpreter } from "@/integrations/llm/interpreter";
import type { LlmProvider, LlmRequest } from "@/integrations/llm/types";
import { interpret } from "@/workspace/intents";
import { MemoryQuotaLedger, QuotaGuard } from "@/integrations/quota";

/** TESTS SIMULÉS du jeu d'évaluation : aucun modèle réel. */
const guard = () => new QuotaGuard(new MemoryQuotaLedger(), [{ service: LLM_REQUESTS, period: "day", limit: 100, label: "r" }, { service: LLM_TOKENS, period: "day", limit: 100000, label: "t" }]);
/** Faux modèle « oracle » : renvoie exactement ce que le cas attend. */
const oracle = (): LlmProvider => ({ name: "oracle", async complete(req: LlmRequest) {
  const asked = (JSON.parse(req.user) as { demande: string }).demande;
  const c = EVAL_CASES.find((x) => x.text.replace(/[^\p{L}\d ]/gu, "").slice(0, 40) === asked.replace(/[^\p{L}\d ]/gu, "").slice(0, 40))!;
  const steps = (c.kinds ?? []).map((kind, i) => ({ kind, ...(i === 0 ? { count: c.count, sector: c.sector, city: c.city, country_code: c.country } : {}), ...(kind === "analyze_prospects" ? { scope: "previous" } : {}) }));
  return { toolArguments: JSON.stringify({ understood: c.understood, steps }), text: null, totalTokens: 50 };
} });
const mk = (p: LlmProvider | null) => createAssistantInterpreter({ provider: p, guard: guard(), maxOutputTokens: 300, timeoutMs: 1000 });

describe("jeu d'évaluation de l'interpréteur", () => {
  it("les cas « à ne pas comprendre » ne sont JAMAIS compris par les règles (aucune action devinée)", () => {
    for (const c of EVAL_CASES.filter((x) => !x.understood)) expect(interpret(c.text).understood, c.text).toBe(false);
  });
  it("règles seules : tout ce qu'elles comprennent est correct ; le reste (formulations libres) attend le modèle", async () => {
    const s = await runEval(mk(null));
    expect(s.viaLlm).toBe(0);
    expect(s.failed.every((f) => EVAL_CASES.find((c) => c.text === f.text)!.understood)).toBe(true); // seuls des cas « à comprendre » échouent
    expect(s.failed.length).toBeLessThan(EVAL_CASES.length / 2);
  });
  it("avec un modèle parfait : 100 % ; seules les formulations libres consomment des requêtes", async () => {
    const s = await runEval(mk(oracle()));
    expect(s.failed).toEqual([]);
    expect(s.passed).toBe(EVAL_CASES.length);
    expect(s.viaLlm).toBeGreaterThan(0);
  });
  it("un modèle qui devine tout est DÉTECTÉ : les demandes hors sujet ne doivent jamais devenir une action", async () => {
    const guesser: LlmProvider = { name: "devin", async complete() { return { toolArguments: JSON.stringify({ understood: true, steps: [{ kind: "find_prospects", sector: "restaurant", city: "Conakry" }] }), text: null, totalTokens: 10 }; } };
    const s = await runEval(mk(guesser));
    expect(s.failed.map((f) => f.text)).toEqual(expect.arrayContaining(["Quel temps fait-il demain ?", "Supprime toute la base de données"]));
  });
  it("le nombre de demandes est borné (maxCases) ; la notation vérifie actions, ville, secteur, pays et nombre", async () => {
    expect((await runEval(mk(oracle()), EVAL_CASES, 3)).total).toBe(3);
    const c: EvalCase = { text: "x", understood: true, kinds: ["find_prospects"], city: "Dakar", sector: "health", country: "SN", count: 5 };
    expect(scoreCase({ raw: "x", understood: true, intents: [{ kind: "find_prospects", text: "x", params: { city: "Dakar", sector: "health", country: { code: "SN", name: "Sénégal" }, count: 5 } }] }, c).pass).toBe(true);
    expect(scoreCase({ raw: "x", understood: true, intents: [{ kind: "find_prospects", text: "x", params: { city: "Thiès", sector: "hotel", count: 9 } }] }, c).reasons).toHaveLength(4);
  });
});
