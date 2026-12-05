import { z } from "zod";
import { SECTORS, type Sector } from "@/agents/prospector/classify";
import { INTENT_KINDS, interpret as interpretRules, type InterpretContext, type Intent, type Interpretation } from "@/workspace/intents";
import { countryName } from "@/workspace/zones";
import { QuotaExhaustedError, type QuotaGuard } from "../quota";
import type { LlmProvider, LlmTool } from "./types";

/**
 * Interpréteur à modèle de langage, EN COMPLÉMENT des règles. Principes :
 *  1. Les règles passent d'abord : une demande qu'elles comprennent ne consomme AUCUN quota et se comporte exactement comme avant.
 *  2. Le modèle n'agit jamais : il propose des intentions typées, validées ici (types, bornes, secteurs, pays) ; l'orchestrateur, la politique
 *     d'actions et les agents existants font le reste (confirmation des actions sensibles comprise).
 *  3. Aucune donnée personnelle n'est envoyée : seul le texte de la demande (e-mails et numéros masqués) et la zone choisie.
 *  4. Quota atteint, panne, réponse invalide : repli sur les règles (« non compris »), avec une explication honnête. Aucune exception.
 */
export const LLM_REQUESTS = "llm.requests";
export const LLM_TOKENS = "llm.tokens";

const STEP = z.object({
  kind: z.enum(INTENT_KINDS),
  count: z.number().int().min(1).max(200).optional(),
  sector: z.string().max(40).optional(),
  city: z.string().max(80).optional(),
  country_code: z.string().regex(/^[A-Za-z]{2}$/).optional(),
  scope: z.enum(["previous", "new", "best", "context", "all"]).optional(),
  period: z.enum(["today", "week", "month"]).optional(),
  business_name: z.string().max(120).optional(),
});
const PLAN = z.object({ understood: z.boolean(), steps: z.array(STEP).max(5).default([]), clarification: z.string().max(300).optional() });

export const PLAN_TOOL: LlmTool = {
  name: "submit_plan",
  description: "Transforme la demande de l'utilisateur en étapes WebAI. N'invente rien : si la demande n'est pas une demande WebAI claire, mets understood=false.",
  parameters: {
    type: "object", additionalProperties: false, required: ["understood", "steps"],
    properties: {
      understood: { type: "boolean" },
      clarification: { type: "string", description: "Question courte en français si une information manque." },
      steps: { type: "array", maxItems: 5, items: {
        type: "object", additionalProperties: false, required: ["kind"],
        properties: {
          kind: { type: "string", enum: [...INTENT_KINDS] },
          count: { type: "integer", minimum: 1, maximum: 200 },
          sector: { type: "string", description: `Un de : ${SECTORS.filter((s) => s !== "unknown").join(", ")}, ou any.` },
          city: { type: "string" }, country_code: { type: "string", description: "Code pays ISO à 2 lettres." },
          scope: { type: "string", enum: ["previous", "new", "best", "context", "all"] }, period: { type: "string", enum: ["today", "week", "month"] }, business_name: { type: "string" },
        },
      } },
    },
  },
};

const SYSTEM = `Tu es le routeur de demandes de WebAI, une plateforme d'agence web. Tu ne réponds jamais à la demande : tu appelles uniquement l'outil submit_plan.
Actions possibles (kind) : find_prospects (chercher des entreprises : sector, city, country_code, count), analyze_prospects (analyser les sites), prepare_whatsapp (messages WhatsApp, Afrique), prepare_email_campaign (campagne e-mail, autres zones), prepare_campaign, send_email_campaign, show_campaign_results, create_site (business_name), show_sales, show_prospects, show_tasks, show_agents, help.
Règles : ne devine pas une ville, un pays ou un nombre absent ; une demande hors WebAI ou ambiguë donne understood=false avec une question courte dans clarification ; plusieurs actions enchaînées = plusieurs steps dans l'ordre ; scope=previous pour agir sur les entreprises de l'étape précédente.`;

/** Masque e-mails et numéros avant envoi au fournisseur. */
export function redact(text: string): string {
  return text.replace(/[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}/g, "[e-mail]").replace(/\+?\d[\d .()-]{6,}\d/g, "[numéro]").slice(0, 500);
}

const note = (n: string, raw: string): Interpretation => ({ raw, intents: [], understood: false, note: n });

function toIntents(plan: z.infer<typeof PLAN>, raw: string, ctx: InterpretContext): Intent[] {
  const supported = new Set<string>(SECTORS.filter((s) => s !== "unknown"));
  return plan.steps.map((s) => {
    const params: Intent["params"] = {};
    if (s.count !== undefined) params.count = s.count;
    if (s.sector) {
      const sec = s.sector.trim().toLowerCase();
      if (sec === "any" || supported.has(sec)) params.sector = sec as Sector | "any"; else params.unsupportedSector = s.sector.trim().slice(0, 60);
    }
    if (s.city) params.city = s.city.trim();
    const code = s.country_code?.toUpperCase();
    if (code && countryName(code)) params.country = { code, name: countryName(code)! };
    else if (ctx.country) params.country = ctx.country;
    if (ctx.zone) params.zone = ctx.zone;
    if (s.scope) params.scope = s.scope;
    if (s.period) params.period = s.period;
    if (s.business_name) params.businessName = s.business_name.trim();
    return { kind: s.kind, params, text: raw };
  });
}

export interface LlmInterpreterDeps { provider: LlmProvider | null; guard: QuotaGuard; maxOutputTokens: number; timeoutMs: number }

/** Interprète avec les règles, puis avec le modèle seulement si les règles ne comprennent pas. Ne lève jamais d'exception. */
export function createAssistantInterpreter(deps: LlmInterpreterDeps): (text: string, ctx: InterpretContext) => Promise<Interpretation> {
  return async (text, ctx) => {
    const rules = interpretRules(text, ctx);
    if (rules.understood || !deps.provider) return { ...rules, source: "rules" };
    try {
      await deps.guard.check(LLM_TOKENS, 1);       // plafond de jetons du jour
      await deps.guard.reserve(LLM_REQUESTS, 1);   // plafond de requêtes du jour, réservé AVANT l'appel
    } catch (e) {
      if (e instanceof QuotaExhaustedError) return { ...note(`Le modèle de langage gratuit a atteint son plafond (${e.usage.label}) : seules les commandes simples sont comprises jusqu'au ${e.usage.resetsAt.toISOString().slice(0, 10)} (UTC).`, rules.raw), source: "rules" };
      return { ...note("Le modèle de langage n'est pas disponible : seules les commandes simples sont comprises.", rules.raw), source: "rules" };
    }
    try {
      const res = await deps.provider.complete({ system: SYSTEM, user: JSON.stringify({ demande: redact(text), zone: ctx.zone ?? null, pays: ctx.country?.code ?? null }), tool: PLAN_TOOL, maxOutputTokens: deps.maxOutputTokens, timeoutMs: deps.timeoutMs });
      await deps.guard.record(LLM_TOKENS, res.totalTokens);
      if (!res.toolArguments) return { ...note("Le modèle n'a pas pu structurer la demande : rien n'est lancé.", rules.raw), source: "rules" };
      const parsed = PLAN.safeParse(JSON.parse(res.toolArguments));
      if (!parsed.success) return { ...note("La réponse du modèle est invalide : rien n'est lancé.", rules.raw), source: "rules" };
      const plan = parsed.data;
      if (!plan.understood || plan.steps.length === 0) return { raw: rules.raw, intents: [], understood: false, source: "llm", ...(plan.clarification ? { note: plan.clarification } : {}) };
      return { raw: rules.raw, intents: toIntents(plan, rules.raw, ctx), understood: true, source: "llm" };
    } catch {
      return { ...note("Le modèle de langage n'a pas répondu : seules les commandes simples sont comprises pour le moment.", rules.raw), source: "rules" };
    }
  };
}
