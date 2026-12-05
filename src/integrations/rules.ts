import type { IntegrationsConfig } from "./config";
import type { QuotaRule } from "./quota";

/** Offres gratuites : coût estimé nul. Une offre payante future renseignerait ici un coût par unité et un `budgetMicros` (blocage automatique). */
const FREE = 0;
export const HUNTER_CREDITS = "hunter.credits";
export const RESEND_DAY = "resend.emails";
export const OVERPASS_SERVICE = "overpass.requests";

/** Tous les plafonds des services gratuits (une seule source : l'assistant, la page Configuration et les clients s'y réfèrent). */
export function quotaRules(cfg: IntegrationsConfig, overpassDailyCap: number): QuotaRule[] {
  return [
    { service: "llm.requests", period: "day", limit: cfg.llm.requestsPerDay, label: "requêtes du modèle de langage", provider: cfg.llm.provider ?? "llm", unitCostMicros: FREE },
    { service: "llm.tokens", period: "day", limit: cfg.llm.tokensPerDay, label: "jetons du modèle de langage", provider: cfg.llm.provider ?? "llm", unitCostMicros: FREE },
    { service: OVERPASS_SERVICE, period: "day", limit: overpassDailyCap, label: "requêtes OpenStreetMap (Overpass)", provider: "overpass", unitCostMicros: FREE },
    { service: HUNTER_CREDITS, period: "month", limit: cfg.hunter.monthlyCap, label: "crédits Hunter", provider: "hunter", unitCostMicros: FREE },
    { service: RESEND_DAY, period: "day", limit: cfg.resend.dailyCap, label: "e-mails Resend", provider: "resend", unitCostMicros: FREE },
    { service: RESEND_DAY, period: "month", limit: cfg.resend.monthlyCap, label: "e-mails Resend", provider: "resend", unitCostMicros: FREE },
  ];
}
