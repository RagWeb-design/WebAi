import type { IntegrationsConfig } from "./config";
import type { QuotaRule } from "./quota";

export const HUNTER_CREDITS = "hunter.credits";
export const RESEND_DAY = "resend.emails";
export const OVERPASS_SERVICE = "overpass.requests";

/** Tous les plafonds des services gratuits (une seule source : l'assistant, la page Configuration et les clients s'y réfèrent). */
export function quotaRules(cfg: IntegrationsConfig, overpassDailyCap: number): QuotaRule[] {
  return [
    { service: "llm.requests", period: "day", limit: cfg.llm.requestsPerDay, label: "requêtes du modèle de langage" },
    { service: "llm.tokens", period: "day", limit: cfg.llm.tokensPerDay, label: "jetons du modèle de langage" },
    { service: OVERPASS_SERVICE, period: "day", limit: overpassDailyCap, label: "requêtes OpenStreetMap (Overpass)" },
    { service: HUNTER_CREDITS, period: "month", limit: cfg.hunter.monthlyCap, label: "crédits Hunter" },
    { service: RESEND_DAY, period: "day", limit: cfg.resend.dailyCap, label: "e-mails Resend" },
    { service: RESEND_DAY, period: "month", limit: cfg.resend.monthlyCap, label: "e-mails Resend" },
  ];
}
