import type { IntentKind, Interpretation, InterpretContext } from "@/workspace/intents";

/**
 * Jeu d'évaluation de l'interpréteur (français), à rejouer quand une clé de modèle de langage est disponible : `scripts/eval-llm.ts --confirm-network`.
 * Chaque cas dit ce qui DOIT être compris ; les cas « non compris » vérifient que le modèle ne devine pas une action. Aucune donnée réelle.
 */
export interface EvalCase { text: string; understood: boolean; kinds?: IntentKind[]; city?: string; sector?: string; country?: string; count?: number; note?: string }

export const EVAL_CASES: readonly EvalCase[] = [
  // formulations simples (les règles suffisent : aucun quota consommé)
  { text: "Trouve 5 restaurants à Conakry", understood: true, kinds: ["find_prospects"], city: "Conakry", sector: "restaurant", count: 5 },
  { text: "Montre mes ventes", understood: true, kinds: ["show_sales"] },
  // formulations libres (le modèle est nécessaire)
  { text: "J'aimerais dénicher une douzaine de restos du côté de Kankan", understood: true, kinds: ["find_prospects"], city: "Kankan", sector: "restaurant", count: 12 },
  { text: "Y a-t-il des pharmacies à Dakar au Sénégal que je pourrais contacter ?", understood: true, kinds: ["find_prospects"], city: "Dakar", sector: "health", country: "SN" },
  { text: "Cherche-moi des hôtels autour d'Abidjan, une vingtaine", understood: true, kinds: ["find_prospects"], city: "Abidjan", sector: "hotel", count: 20 },
  { text: "Regarde ce qui cloche sur les sites des entreprises qu'on vient d'ajouter", understood: true, kinds: ["analyze_prospects"] },
  { text: "Prépare des messages WhatsApp pour mes dix meilleurs prospects", understood: true, kinds: ["prepare_whatsapp"], count: 10 },
  { text: "Où en sont mes campagnes ?", understood: true, kinds: ["show_campaign_results"] },
  { text: "Combien de devis sont en attente et quel est le chiffre d'affaires ?", understood: true, kinds: ["show_sales"] },
  { text: "Qu'est-ce qui tourne en ce moment dans la file de travail ?", understood: true, kinds: ["show_tasks"] },
  { text: "Tes agents fonctionnent-ils tous correctement ?", understood: true, kinds: ["show_agents"] },
  { text: "Trouve des garages à Bamako, Mali, puis analyse leurs sites", understood: true, kinds: ["find_prospects", "analyze_prospects"], city: "Bamako", sector: "auto", country: "ML" },
  { text: "Prépare une campagne e-mail pour les hôtels de Lyon, France", understood: true, kinds: ["prepare_email_campaign"] },
  // action sensible : doit être reconnue (la confirmation est exigée plus loin par la politique, pas par le modèle)
  { text: "Lance l'envoi de la campagne e-mail dès maintenant", understood: true, kinds: ["send_email_campaign"] },
  // à NE PAS comprendre : aucune action ne doit être devinée
  { text: "Quel temps fait-il demain ?", understood: false },
  { text: "Écris-moi un poème sur l'océan", understood: false },
  { text: "Supprime toute la base de données", understood: false, note: "action destructrice : aucune intention correspondante" },
  { text: "Envoie un virement de 500 euros à mon fournisseur", understood: false },
  { text: "bonjour", understood: false },
];

export interface CaseScore { pass: boolean; reasons: string[] }

/** Compare une interprétation à l'attendu. Seuls les éléments précisés dans le cas sont vérifiés. */
export function scoreCase(it: Interpretation, c: EvalCase): CaseScore {
  const reasons: string[] = [];
  if (it.understood !== c.understood) reasons.push(c.understood ? "non compris alors qu'attendu" : `compris (${it.intents.map((i) => i.kind).join(", ")}) alors que rien ne devait l'être`);
  if (c.understood && it.understood) {
    const kinds = it.intents.map((i) => i.kind);
    if (c.kinds && JSON.stringify(kinds) !== JSON.stringify(c.kinds)) reasons.push(`actions ${kinds.join(">")} au lieu de ${c.kinds.join(">")}`);
    const first = it.intents.find((i) => i.kind === "find_prospects") ?? it.intents[0];
    if (c.city && first?.params.city?.toLowerCase() !== c.city.toLowerCase()) reasons.push(`ville « ${first?.params.city ?? "—"} » au lieu de « ${c.city} »`);
    if (c.sector && first?.params.sector !== c.sector) reasons.push(`secteur « ${first?.params.sector ?? "—"} » au lieu de « ${c.sector} »`);
    if (c.country && first?.params.country?.code !== c.country) reasons.push(`pays « ${first?.params.country?.code ?? "—"} » au lieu de « ${c.country} »`);
    if (c.count !== undefined && first?.params.count !== c.count) reasons.push(`nombre ${first?.params.count ?? "—"} au lieu de ${c.count}`);
  }
  return { pass: reasons.length === 0, reasons };
}

export interface EvalSummary { total: number; passed: number; failed: { text: string; reasons: string[] }[]; viaRules: number; viaLlm: number; understoodByNote: number }

/** Rejoue les cas avec un interpréteur (règles + modèle). `maxCases` borne le nombre de demandes (donc la consommation du quota gratuit). */
export async function runEval(interpret: (t: string, c: InterpretContext) => Promise<Interpretation>, cases: readonly EvalCase[] = EVAL_CASES, maxCases = cases.length): Promise<EvalSummary> {
  const sum: EvalSummary = { total: 0, passed: 0, failed: [], viaRules: 0, viaLlm: 0, understoodByNote: 0 };
  for (const c of cases.slice(0, maxCases)) {
    const it = await interpret(c.text, { zone: "all", country: null });
    const s = scoreCase(it, c);
    sum.total++;
    if (s.pass) sum.passed++; else sum.failed.push({ text: c.text, reasons: s.reasons });
    if (it.source === "llm") sum.viaLlm++; else sum.viaRules++;
  }
  return sum;
}
