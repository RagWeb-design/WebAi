import { PermanentError, TransientError } from "@/core/errors";
import type { PsiResult } from "./capture";

/**
 * Intégration FACULTATIVE de Google PageSpeed Insights (Core Web Vitals, score Lighthouse).
 * Désactivée sans configuration explicite : `AUDITOR_PSI_ENABLED=true` ET `PAGESPEED_API_KEY`.
 * L'API est gratuite dans ses quotas, mais elle fait contacter le site par Google : c'est un choix de l'agence.
 */
export interface PsiProvider {
  run(url: string): Promise<PsiResult>;
}

export type PsiFetch = (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const ENDPOINT = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed";

interface PsiResponse {
  lighthouseResult?: { categories?: { performance?: { score?: number | null } }; audits?: Record<string, { numericValue?: number } | undefined> };
  loadingExperience?: { metrics?: Record<string, unknown> };
}

export class PageSpeedInsightsProvider implements PsiProvider {
  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: PsiFetch = fetch as unknown as PsiFetch,
    private readonly timeoutMs = 60_000,
  ) {
    if (apiKey.length < 10) throw new PermanentError("Clé PageSpeed Insights invalide.");
  }

  async run(url: string): Promise<PsiResult> {
    const target = `${ENDPOINT}?${new URLSearchParams({ url, strategy: "mobile", category: "performance", key: this.apiKey }).toString()}`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(target, { signal: ctl.signal });
      // Jamais le corps ni l'URL dans les messages : ils contiennent la clé.
      if (res.status === 429 || res.status >= 500) throw new TransientError(`PageSpeed Insights a répondu ${res.status}.`, 120_000);
      if (!res.ok) throw new PermanentError(`PageSpeed Insights a refusé la requête (${res.status}).`);
      const body = (await res.json()) as PsiResponse;
      const lh = body.lighthouseResult;
      const score = lh?.categories?.performance?.score;
      return {
        performanceScore: typeof score === "number" ? Math.round(score * 100) : null,
        lcpMs: lh?.audits?.["largest-contentful-paint"]?.numericValue ?? null,
        cls: lh?.audits?.["cumulative-layout-shift"]?.numericValue ?? null,
        tbtMs: lh?.audits?.["total-blocking-time"]?.numericValue ?? null,
        fieldDataAvailable: Object.keys(body.loadingExperience?.metrics ?? {}).length > 0,
      };
    } catch (e) {
      if (e instanceof TransientError || e instanceof PermanentError) throw e;
      throw new TransientError("PageSpeed Insights injoignable.", undefined, { cause: e });
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Désactivé par défaut. Une activation sans clé est une erreur explicite, jamais un appel silencieux. */
export function createPsiProvider(env: { AUDITOR_PSI_ENABLED?: boolean | undefined; PAGESPEED_API_KEY?: string | undefined }): PsiProvider | null {
  if (!env.AUDITOR_PSI_ENABLED) return null;
  if (!env.PAGESPEED_API_KEY) throw new PermanentError("AUDITOR_PSI_ENABLED=true exige PAGESPEED_API_KEY.");
  return new PageSpeedInsightsProvider(env.PAGESPEED_API_KEY);
}
