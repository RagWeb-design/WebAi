import { PermanentError } from "@/core/errors";
import { httpError, realFetch, request, type FetchLike } from "../http";
import { GROQ_BASE_URL, type LlmConfig } from "../config";
import type { LlmProvider, LlmRequest, LlmResult } from "./types";

/**
 * Client « chat/completions » compatible OpenAI. Groq en est une configuration (`https://api.groq.com/openai/v1`) ; changer de fournisseur
 * revient à changer `ASSISTANT_LLM_PROVIDER`, `ASSISTANT_LLM_BASE_URL` et le modèle, sans toucher à l'orchestrateur.
 * La clé n'apparaît dans aucune erreur ni aucun journal.
 */
interface ChatResponse { choices?: { message?: { content?: string | null; tool_calls?: { function?: { name?: string; arguments?: string } }[] } }[]; usage?: { total_tokens?: number } }

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name: string;
  constructor(private readonly cfg: { name: string; baseUrl: string; apiKey: string; model: string }, private readonly fetchImpl: FetchLike = realFetch) {
    if (!/^https:\/\//.test(cfg.baseUrl)) throw new PermanentError("L'adresse du fournisseur de modèle doit être en https.");
    this.name = cfg.name;
  }

  async complete(req: LlmRequest): Promise<LlmResult> {
    const body = {
      model: this.cfg.model, temperature: 0, max_tokens: req.maxOutputTokens,
      messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
      tools: [{ type: "function", function: { name: req.tool.name, description: req.tool.description, parameters: req.tool.parameters } }],
      tool_choice: { type: "function", function: { name: req.tool.name } },
    };
    const res = await request(this.fetchImpl, `${this.cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${this.cfg.apiKey}` }, body: JSON.stringify(body),
    }, req.timeoutMs);
    if (!res.ok) throw httpError(this.name, res);
    const json = (await res.json()) as ChatResponse;
    const msg = json.choices?.[0]?.message;
    const call = msg?.tool_calls?.find((c) => c.function?.name === req.tool.name);
    return { toolArguments: call?.function?.arguments ?? null, text: msg?.content ?? null, totalTokens: Math.max(0, Number(json.usage?.total_tokens ?? 0)) };
  }
}

/** Fournisseur configuré, ou `null` si le modèle de langage n'est pas activé (aucun appel possible). */
export function createLlmProvider(cfg: LlmConfig, fetchImpl: FetchLike = realFetch): LlmProvider | null {
  if (!cfg.enabled || !cfg.apiKey || !cfg.model || !cfg.provider) return null;
  return new OpenAiCompatibleProvider({ name: cfg.provider, baseUrl: cfg.provider === "groq" ? GROQ_BASE_URL : (cfg.baseUrl ?? ""), apiKey: cfg.apiKey, model: cfg.model }, fetchImpl);
}
