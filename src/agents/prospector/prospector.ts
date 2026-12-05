import { z } from "zod";
import type { AgentContext, AgentHandler, AgentOutcome } from "@/core/agent";
import { PermanentError } from "@/core/errors";
import type { ProspectingEnv } from "@/core/env";
import type { Job } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import { classifySector } from "./classify";
import { findDuplicate, type Comparable } from "./dedupe";
import { FixtureProvider } from "./fixture-provider";
import { GooglePlacesProvider } from "./google-places-provider";
import { GuardedProvider, OVERPASS_REQUESTS } from "./guarded-provider";
import { OverpassProvider } from "./overpass-provider";
import { EventsQueryCache, EventsQuotaLedger, QuotaGuard } from "@/integrations/quota";
import { classifyWebPresence, normalizeName, normalizePhone } from "./normalize";
import { ProspectorRepository } from "./repository";
import type { PlaceCandidate, PlacesProvider, RunCounters } from "./types";

export const HARD_LIMIT = 200;

export interface DiscoveryParams {
  sector: string;
  city: string;
  countryCode?: string;
  limit: number;
  trigger: "manual" | "scheduled";
}

export interface DiscoveryDeps {
  db: SqlClient;
  provider: PlacesProvider;
  /** Plafond de l'exécution (PROSPECTOR_MAX_RESULTS_PER_RUN). */
  maxResultsCap: number;
}

export interface DiscoveryResult {
  runId: string;
  counters: RunCounters;
  businessIds: string[];
}

type Outcome = "created" | "duplicate" | "suppressed" | "invalid";

/**
 * Cherche des entreprises, ignore les exclus et les doublons, enregistre les nouvelles avec leurs faits
 * sourcés, et met en file l'audit de chacune. Rejouer la même recherche ne crée rien de plus.
 */
export async function runDiscovery(deps: DiscoveryDeps, params: DiscoveryParams): Promise<DiscoveryResult> {
  const countryCode = (params.countryCode ?? "GN").toUpperCase();
  if (!/^[A-Z]{2}$/.test(countryCode)) throw new PermanentError(`Code pays invalide : ${countryCode}`);
  if (params.city.trim() === "" || params.sector.trim() === "") throw new PermanentError("Secteur et ville sont obligatoires.");
  const limit = Math.max(1, Math.min(params.limit, deps.maxResultsCap, HARD_LIMIT));

  const repo = new ProspectorRepository(deps.db);
  const campaign = await repo.getOrCreateCampaign(params.sector.trim().toLowerCase(), params.city.trim(), countryCode, limit);
  const runId = await repo.createRun(campaign.id, params.trigger);
  const counters: RunCounters = { found: 0, created: 0, duplicates: 0, suppressed: 0, invalid: 0, errors: 0 };
  const businessIds: string[] = [];

  let candidates: PlaceCandidate[];
  try {
    candidates = await deps.provider.search({ sector: params.sector.trim().toLowerCase(), city: params.city.trim(), countryCode, limit });
  } catch (e) {
    await repo.finishRun(runId, "failed", counters);
    await repo.logEvent("prospector.run_failed", null, { runId, errorClass: (e as { errorClass?: string }).errorClass ?? "unknown" });
    throw e; // l'orchestrateur décide du nouvel essai selon la classe d'erreur
  }
  counters.found = candidates.length;
  const meta = (deps.provider as { lastMeta?: { cached: boolean; previousCount?: number } }).lastMeta;
  if (meta?.cached) await repo.logEvent("prospector.query_cached", null, { runId, previousCount: meta.previousCount ?? 0 });

  for (const candidate of candidates) {
    try {
      const outcome = await processCandidate(repo, candidate, { campaignId: campaign.id, runId });
      if (outcome.kind === "created") {
        counters.created++;
        businessIds.push(outcome.id);
      } else if (outcome.kind === "duplicate") counters.duplicates++;
      else if (outcome.kind === "suppressed") counters.suppressed++;
      else counters.invalid++;
    } catch (e) {
      // un candidat défectueux ne fait jamais perdre les autres ; seule la classe d'erreur est journalisée
      counters.errors++;
      await repo.logEvent("prospector.candidate_error", null, {
        runId,
        sourceId: candidate.sourceId,
        errorClass: (e as { errorClass?: string }).errorClass ?? "unknown",
      });
    }
  }

  await repo.finishRun(runId, "succeeded", counters);
  await repo.logEvent("prospector.run_finished", null, { runId, ...counters });
  return { runId, counters, businessIds };
}

async function processCandidate(
  repo: ProspectorRepository,
  c: PlaceCandidate,
  ctx: { campaignId: string; runId: string },
): Promise<{ kind: Outcome; id: string } | { kind: Exclude<Outcome, "created">; id?: undefined }> {
  const name = c.name.trim();
  const normalizedName = normalizeName(name);
  const lat = c.lat ?? null;
  const lng = c.lng ?? null;
  const geoOk = (lat === null && lng === null) || (lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180);
  if (name === "" || normalizedName === "" || c.sourceId.trim() === "" || !geoOk) return { kind: "invalid" };

  const phone = normalizePhone(c.phone);
  const web = classifyWebPresence(c.websiteUrl);

  // Exclusion avant tout enregistrement : un prospect opposé n'est jamais recréé.
  if (await repo.isSuppressed({ sourceId: c.sourceId, phone, websiteDomain: web.websiteDomain })) return { kind: "suppressed" };

  const comparable: Comparable = {
    source: c.source, sourceId: c.sourceId, normalizedName, city: c.city ?? null, phone, websiteDomain: web.websiteDomain, lat, lng,
  };
  if (findDuplicate(comparable, await repo.findCandidates(comparable))) return { kind: "duplicate" };

  const guess = classifySector(c.types, normalizedName);
  const id = await repo.createBusiness(
    {
      campaignId: ctx.campaignId, runId: ctx.runId, source: c.source, sourceId: c.sourceId, name, normalizedName,
      category: c.types.join(",") || "unknown", sector: guess.sector, sectorConfidence: guess.confidence,
      address: c.address ?? null, city: c.city ?? null, countryCode: c.countryCode, lat, lng, phone,
      websiteUrl: web.websiteUrl, websiteDomain: web.websiteDomain, facebookUrl: web.facebookUrl,
    },
    c.source === "google_places" ? "google_places" : c.source === "fixture" ? "fixture" : "manual",
  );
  return id === null ? { kind: "duplicate" } : { kind: "created", id };
}

/**
 * Choisit la source de données. Les appels payants exigent un choix explicite ET une clé. OpenStreetMap (gratuit) exige l'accès base :
 * plafond quotidien et cache de requête y sont conservés.
 */
export function createProvider(
  env: Pick<ProspectingEnv, "PROSPECTOR_PROVIDER" | "GOOGLE_PLACES_API_KEY"> & Partial<Pick<ProspectingEnv, "OVERPASS_ENDPOINTS" | "OVERPASS_DAILY_REQUEST_CAP" | "OVERPASS_CACHE_DAYS" | "OSM_CONTACT_URL">>,
  deps?: { db: SqlClient },
): PlacesProvider {
  if (env.PROSPECTOR_PROVIDER === "google_places") {
    if (!env.GOOGLE_PLACES_API_KEY) {
      throw new PermanentError("PROSPECTOR_PROVIDER=google_places exige GOOGLE_PLACES_API_KEY.");
    }
    return new GooglePlacesProvider(env.GOOGLE_PLACES_API_KEY);
  }
  if (env.PROSPECTOR_PROVIDER === "openstreetmap") {
    if (!deps?.db) throw new PermanentError("PROSPECTOR_PROVIDER=openstreetmap exige l'accès base (plafond et cache).");
    const endpoints = (env.OVERPASS_ENDPOINTS ?? "").split(",").map((e) => e.trim()).filter(Boolean);
    const cap = env.OVERPASS_DAILY_REQUEST_CAP ?? 20;
    const guard = new QuotaGuard(new EventsQuotaLedger(deps.db), [{ service: OVERPASS_REQUESTS, period: "day", limit: cap, label: "requêtes OpenStreetMap (Overpass)" }]);
    return new GuardedProvider(new OverpassProvider({ endpoints, contactUrl: env.OSM_CONTACT_URL }), { guard, cache: new EventsQueryCache(deps.db), service: OVERPASS_REQUESTS, ttlMs: (env.OVERPASS_CACHE_DAYS ?? 7) * 86_400_000 });
  }
  return new FixtureProvider();
}

const discoverPayload = z.object({
  sector: z.string().min(1),
  city: z.string().min(1),
  countryCode: z.string().length(2).optional(),
  limit: z.number().int().min(1).max(HARD_LIMIT),
  trigger: z.enum(["manual", "scheduled"]).default("manual"),
});

/** Gestionnaire de l'étape `discover` pour l'orchestrateur. */
export class ProspectorAgent implements AgentHandler {
  constructor(private readonly deps: DiscoveryDeps) {}

  async run(job: Job, ctx: AgentContext): Promise<AgentOutcome> {
    const parsed = discoverPayload.safeParse(job.payload);
    if (!parsed.success) throw new PermanentError(`Charge utile invalide pour discover : ${parsed.error.message}`);
    const result = await runDiscovery(this.deps, parsed.data);
    ctx.log("prospector.done", { runId: result.runId, ...result.counters });
    // les tâches `audit` ont déjà été mises en file, dans la même transaction que chaque prospect
    return { kind: "done", next: [] };
  }
}
