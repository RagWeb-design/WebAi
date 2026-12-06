import { loadIntegrationsConfig } from "../src/integrations/config";
import { EVAL_CASES, runEval } from "../src/integrations/llm/eval-cases";
import { LLM_REQUESTS, LLM_TOKENS, createAssistantInterpreter } from "../src/integrations/llm/interpreter";
import { createLlmProvider } from "../src/integrations/llm/openai-compatible";
import { MemoryQuotaLedger, QuotaGuard } from "../src/integrations/quota";

/**
 * Évalue l'interpréteur avec le VRAI modèle (offre gratuite) sur le jeu de cas français. À lancer une fois la clé posée, depuis un poste qui la possède :
 *   ASSISTANT_LLM_PROVIDER=groq ASSISTANT_LLM_MODEL=… ASSISTANT_LLM_ENABLED=true ASSISTANT_LLM_API_KEY=… npx tsx scripts/eval-llm.ts --confirm-network [--max 25]
 * Il refuse de partir sans --confirm-network. Au plus `--max` demandes (défaut 25, jamais plus de la moitié du plafond quotidien) ; la clé n'est jamais affichée.
 */
(async () => {
  if (!process.argv.includes("--confirm-network")) { console.error("Appel réseau au fournisseur de modèle : ajoutez --confirm-network pour confirmer (quota gratuit consommé : une demande par cas non compris par les règles)."); process.exit(2); }
  const cfg = loadIntegrationsConfig(process.env);
  const provider = createLlmProvider(cfg.llm);
  if (!provider) { console.error(`Modèle non activé : ${cfg.llm.missing.join(", ") || "ASSISTANT_LLM_ENABLED doit valoir true"}.`); process.exit(2); }
  const maxIdx = process.argv.indexOf("--max");
  const max = Math.max(1, Math.min(Number(maxIdx > 0 ? process.argv[maxIdx + 1] : 25) || 25, Math.floor(cfg.llm.requestsPerDay / 2)));
  const guard = new QuotaGuard(new MemoryQuotaLedger(), [
    { service: LLM_REQUESTS, period: "day", limit: max, label: "requêtes du modèle (évaluation)" },
    { service: LLM_TOKENS, period: "day", limit: cfg.llm.tokensPerDay, label: "jetons du modèle (évaluation)" },
  ]);
  const interpret = createAssistantInterpreter({ provider, guard, maxOutputTokens: cfg.llm.maxOutputTokens, timeoutMs: cfg.llm.timeoutMs });
  const s = await runEval(interpret, EVAL_CASES, EVAL_CASES.length);
  console.log(`Évaluation : ${s.passed}/${s.total} réussis (règles : ${s.viaRules}, modèle : ${s.viaLlm}). Requêtes au modèle plafonnées à ${max}.`);
  for (const f of s.failed) console.log(`  ✗ « ${f.text} » : ${f.reasons.join(" ; ")}`);
  process.exit(s.failed.length === 0 ? 0 : 1);
})();
