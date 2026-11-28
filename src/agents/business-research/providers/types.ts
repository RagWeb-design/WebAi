import type { SafeFetcher } from "../../website-auditor/safe-fetch";
import type { Observation, ProviderId, ResearchSubject, SourceRecord } from "../types";

/**
 * Un fournisseur de recherche observe UNE famille de sources et rend des observations accompagnées de preuves.
 * Il ne décide de rien : fusion, fiabilité et conclusions sont faites ailleurs (reliability.ts, inference.ts).
 */

export type FetcherLike = Pick<SafeFetcher, "fetch" | "checkDestination" | "userAgent">;

export interface ProviderContext {
  subject: ResearchSubject;
  fetcher: FetcherLike;
  now: () => Date;
  /** Échéance absolue (ms depuis l'époque) : les étapes facultatives sont sautées au-delà. */
  deadline: number;
  limits: { maxPages: number; maxStylesheets: number; maxHtmlBytes: number };
  /** Attribue une référence de source unique au dossier (`s1`, `s2`…). */
  allocRef: () => string;
}

export interface ProviderOutput {
  sources: SourceRecord[];
  observations: Observation[];
  /** Textes publics analysés (statistiques de ton uniquement : aucun texte brut conservé au-delà des extraits). */
  texts: string[];
  colorCounts: Record<string, number>;
  fonts: string[];
  /** Ce que le fournisseur n'a PAS pu observer (limites honnêtes affichées dans le dossier). */
  limitations: string[];
  /** Pages importantes repérées mais non lues. */
  unexplored: string[];
  /** Vrai si un échec réseau PASSAGER (délai, DNS temporaire, 429/5xx) empêche la lecture : une nouvelle tentative a du sens. */
  transient?: boolean;
}

export interface ResearchProvider {
  id: ProviderId;
  label: string;
  run(ctx: ProviderContext): Promise<ProviderOutput>;
}

export const emptyOutput = (): ProviderOutput => ({ sources: [], observations: [], texts: [], colorCounts: {}, fonts: [], limitations: [], unexplored: [] });
