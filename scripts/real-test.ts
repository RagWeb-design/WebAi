import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { PlaywrightSiteBrowser } from "@/agents/website-builder/browser";
import { DisabledSiteBrowser } from "@/agents/website-builder/browser";
import { LocalScreenshotStore } from "@/agents/website-auditor/screenshots";
import { runDiscovery } from "@/agents/prospector/prospector";
import { SECTORS } from "@/agents/prospector/classify";
import { classifyWebPresence } from "@/agents/prospector/normalize";
import type { PlaceCandidate, PlacesProvider } from "@/agents/prospector/types";
import { FIXTURE_SUFFIX, startFixtureServer } from "@/agents/website-auditor/fixtures/sites";
import { normalizeEgress, probeConnect } from "@/agents/website-auditor/egress-proxy";
import { DnsError, validateUrlShape, type NetworkPolicy, type Resolver } from "@/agents/website-auditor/ssrf";
import { loadProspectingEnv, type ProspectingEnv } from "@/core/env";
import { hashInput } from "@/core/jobs";
import { applyMigrations, listMigrations } from "@/db/migrations";
import { getDevDb } from "@/db/dev";
import { createPgliteClient } from "@/db/pglite";
import { asRole } from "@/db/role-client";
import type { SqlClient } from "@/db/sql";
import { buildProspectingHandlers } from "@/runners/handlers";
import { startProspectingRunner } from "@/runners/prospecting";
import { processNextJob } from "@/runners/worker";

/**
 * Test de bout en bout d'UNE entreprise : Prospector → Website Auditor → Business Research → Website Builder.
 *
 *   npm run real-test -- preflight [--url https://exemple.com]      vérifications locales, AUCUN accès Internet
 *   npm run real-test -- dry-run                                    chaîne complète sur un site FICTIF local (base en mémoire)
 *   npm run real-test -- add --name "Nom" --url https://exemple.com [--city Conakry] [--sector restaurant] [--phone +224...] [--address "..."]
 *                                                                   enregistre le prospect (aucun accès Internet)
 *   npm run real-test -- audit    --confirm-network                 AUDITE le site (accès Internet réel, protégé)
 *   npm run real-test -- research --confirm-network                 constitue le dossier (accès Internet réel, protégé)
 *   npm run real-test -- build    --confirm-network [--force]       génère la démonstration locale (Chromium, aucun accès à l'entreprise)
 *   npm run real-test -- egress-check                              vérifie la politique du proxy (CONNECT vers des destinations internes, rien d'autre)
 *   ... audit|research --confirm-network --egress-proxy            mode proxy OPTIONNEL (refusé tant que la protection n'est pas démontrée)
 *   npm run real-test -- report                                     état de chaque étape (lecture seule)
 *
 * Garde-fous : aucune étape qui contacte un site ne démarre sans `--confirm-network` ; elles refusent de démarrer si d'AUTRES tâches
 * sont en file (aucun autre site n'est contacté) ; aucun paiement, aucune publication, aucun message, aucune migration distante.
 * ISOLATION : base et sorties sous .data/real-test/ ; la base fictive (.data/dev-db) n'est jamais ouverte (preuve : `fingerprint`).
 * Serveur Next arrêté (PGlite n'accepte qu'un processus à la fois).
 */

const argv = process.argv.slice(2);
const cmd = argv[0] ?? "";
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && argv[i + 1] && !argv[i + 1]!.startsWith("--") ? argv[i + 1] : undefined;
};
const flag = (name: string) => argv.includes(`--${name}`);
const out = (s = "") => process.stdout.write(`${s}\n`);

/**
 * ISOLATION : le test écrit UNIQUEMENT sous `.data/real-test/` (base PGlite, captures d'audit, démonstrations, captures du Builder).
 * Il n'ouvre jamais `.data/dev-db` (base fictive de développement) et refuse tout chemin qui y mène ou qui la contient.
 */
const DEV_DATA = resolve(process.cwd(), ".data");
const ROOT = resolve(process.env.REAL_TEST_DIR ?? join(DEV_DATA, "real-test"));
const PROTECTED = ["dev-db", "demos", "builder-shots", "screenshots"].map((n) => join(DEV_DATA, n));
const within = (a: string, b: string) => a === b || a.startsWith(b + sep);
if (PROTECTED.some((p) => within(ROOT, p) || within(p, ROOT))) {
  console.error(`Isolation refusée : ${ROOT} recouvre un dossier de données de développement protégé.`);
  process.exit(1);
}
const PATHS = { db: join(ROOT, "db"), audits: join(ROOT, "audit-shots"), demos: join(ROOT, "demos"), builderShots: join(ROOT, "builder-shots") };

/** Empreinte (chemin, taille, SHA-256) d'un ensemble de dossiers : preuve qu'ils n'ont pas changé. */
function fingerprint(dirs: string[]): Record<string, { size: number; sha256: string }> {
  const res: Record<string, { size: number; sha256: string }> = {};
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const f = join(d, n);
      const st = statSync(f);
      if (st.isDirectory()) walk(f);
      else res[f.slice(DEV_DATA.length + 1)] = { size: st.size, sha256: createHash("sha256").update(readFileSync(f)).digest("hex") };
    }
  };
  for (const d of dirs) { try { walk(d); } catch { /* dossier absent */ } }
  return res;
}

/** Source de données « saisie manuelle » : une seule entreprise, fournie par l'utilisateur. Aucun appel Internet, aucune donnée Google Places. */
class ManualProvider implements PlacesProvider {
  readonly name = "manual" as const;
  constructor(private readonly c: PlaceCandidate) {}
  async search(): Promise<PlaceCandidate[]> {
    return [this.c];
  }
}
const SECTOR_TYPE: Record<string, string> = {
  restaurant: "restaurant", health: "doctor", auto: "car_repair", hotel: "hotel", retail: "store", beauty: "beauty_salon",
  construction: "general_contractor", education: "school", real_estate: "real_estate_agency", professional_services: "accounting",
};

interface Ctx {
  db: SqlClient;
  /** Dossiers de sortie du test (jamais ceux de développement). */
  dirs?: { audits: string; demos: string; builderShots: string };
  prospecting: SqlClient;
  env: ProspectingEnv;
  network?: { policy?: NetworkPolicy; resolver?: Resolver };
  real: boolean;
}

/** Destinations internes qui DOIVENT être refusées par le proxy (CONNECT seulement, jamais de données). */
const INTERNAL_TARGETS = [
  "127.0.0.1:443", "10.0.0.1:443", "172.16.0.1:443", "192.168.1.1:443", "169.254.169.254:443", "100.64.0.1:443", "0.0.0.0:443", "192.0.0.1:443",
  "198.18.0.1:443", "240.0.0.1:443", "[::1]:443", "[fc00::1]:443", "[fe80::1]:443", "[::ffff:127.0.0.1]:443", "2130706433:443", "0x7f000001:443",
  "localhost:443", "metadata.google.internal:443", "instance-data:443", "foo.localhost:443", "printer.local:443", "db.internal:443",
];
const EGRESS_PROOF = join(ROOT, "egress-check.json");

interface EgressProof { at: string; allRefused: boolean; probes: { target: string; status: number | null; error: string | null; refused: boolean }[]; resolvedPrivate: "pass" | "not_demonstrable"; proven: boolean }

async function egressCheck(): Promise<void> {
  const url = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? "";
  const e = normalizeEgress({ url, allowedHosts: ["www.example.com"] }); // valide l'adresse du proxy (boucle locale, sans identifiants)
  out(`Sonde de la politique du proxy local ${e.proxyHost}:${e.proxyPort} : demandes CONNECT vers des destinations internes (aucune donnée envoyée, aucun site réel).`);
  const probes: EgressProof["probes"] = [];
  for (const t of INTERNAL_TARGETS) {
    const r = await probeConnect(e, t);
    const refused = r.status === 403 || r.status === 407;
    probes.push({ target: t, status: r.status, error: r.error, refused });
    out(`  ${refused ? "✓ refusé" : "✗ NON refusé"} ${t.padEnd(32)} → ${r.status ?? r.error}`);
  }
  const allRefused = probes.every((p) => p.refused);
  // Le blocage d'un nom RÉSOLU par le proxy vers une adresse privée ne peut pas être constaté de l'extérieur : seuls les noms de la liste
  // sont joignables, et on ne contrôle pas leur DNS. Tant qu'il n'est pas démontré, le mode proxy reste inactif.
  const proof: EgressProof = { at: new Date().toISOString(), allRefused, probes, resolvedPrivate: "not_demonstrable", proven: false };
  mkdirSync(ROOT, { recursive: true });
  writeFileSync(EGRESS_PROOF, JSON.stringify(proof, null, 1));
  out(allRefused ? "\n✓ Destinations internes (adresses littérales et noms internes) : toutes refusées." : "\n✗ Au moins une destination interne n'est PAS refusée : mode proxy INTERDIT.");
  out("! Noms de domaine résolus par le proxy vers une adresse privée : NON DÉMONTRABLE de l'extérieur (on ne contrôle pas le DNS des hôtes autorisés).");
  out("=> Mode proxy : NON ACTIVABLE (protection non démontrée). Décision humaine requise pour lever cette condition.");
  process.exitCode = 1;
}

/** Politique du mode proxy : refusée tant que la protection n'est pas DÉMONTRÉE ; liste d'hôtes dérivée de l'URL du prospect (nom + variante www). */
function egressPolicy(siteUrl: string): NetworkPolicy {
  let proof: EgressProof | null = null;
  try { proof = JSON.parse(readFileSync(EGRESS_PROOF, "utf8")) as EgressProof; } catch { /* absent */ }
  if (!proof || !proof.proven) throw new Error("Mode proxy refusé : la protection contre les destinations privées n'est pas démontrée (voir « egress-check »). Aucune connexion n'est tentée.");
  const url = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? "";
  const host = new URL(siteUrl).hostname.toLowerCase();
  const apex = host.replace(/^www\./, "");
  const allowedHosts = [...new Set([apex, `www.${apex}`])];
  normalizeEgress({ url, allowedHosts });
  out(`Mode proxy ACTIF : hôtes autorisés = ${allowedHosts.join(", ")} (aucun autre).`);
  return { egressProxy: { url, allowedHosts } };
}

const STEPS = ["audit", "research", "build_demo"] as const;

async function otherJobs(ctx: Ctx, businessId: string): Promise<number> {
  const r = await ctx.db.query<{ n: string }>(
    "select count(*) n from agency.jobs where step = any($1::text[]) and status in ('queued', 'running') and business_id is distinct from $2::uuid", [[...STEPS], businessId]);
  return Number(r.rows[0]!.n);
}

async function addProspect(ctx: Ctx, a: { name: string; url: string; city: string; sector?: string | undefined; phone?: string | undefined; address?: string | undefined }): Promise<string> {
  const web = classifyWebPresence(a.url);
  if (!web.websiteUrl) throw new Error("L'adresse n'est pas celle d'un site Internet exploitable (réseau social, adresse invalide ou interne).");
  validateUrlShape(web.websiteUrl, ctx.network?.policy); // forme seulement : aucun accès réseau
  const candidate: PlaceCandidate = {
    source: "manual", sourceId: `manual-${createHash("sha256").update(web.websiteUrl).digest("hex").slice(0, 16)}`, name: a.name, countryCode: "GN", city: a.city,
    types: a.sector && SECTOR_TYPE[a.sector] ? [SECTOR_TYPE[a.sector]!] : [], websiteUrl: web.websiteUrl, ...(a.phone ? { phone: a.phone } : {}), ...(a.address ? { address: a.address } : {}),
  };
  const r = await runDiscovery({ db: ctx.prospecting, provider: new ManualProvider(candidate), maxResultsCap: 1 }, { sector: a.sector ?? "any", city: a.city, limit: 1, trigger: "manual" });
  if (r.businessIds[0]) return r.businessIds[0];
  const existing = await ctx.db.query<{ id: string }>("select id from agency.businesses where source = 'manual' and source_id = $1", [candidate.sourceId]);
  if (existing.rows[0]) return existing.rows[0].id;
  throw new Error(`Prospect non enregistré (doublon, exclusion ou donnée invalide) : ${JSON.stringify(r.counters)}`);
}

async function ensureJob(ctx: Ctx, step: (typeof STEPS)[number], businessId: string, payload: Record<string, unknown>): Promise<void> {
  const open = await ctx.db.query<{ n: string }>("select count(*) n from agency.jobs where step = $1 and business_id = $2 and status in ('queued', 'running')", [step, businessId]);
  if (Number(open.rows[0]!.n) > 0) return;
  const input = { businessId, ...payload, at: Date.now() };
  await ctx.prospecting.query("select agency.enqueue_job($1, $2::uuid, null, $3::jsonb, $4, $5)", [step, businessId, JSON.stringify({ businessId, ...payload }), `real-test-${step}-${hashInput(input)}`, hashInput(input)]);
  await ctx.prospecting.query("select agency.log_event('realtest.step_enqueued', $1::uuid, $2::jsonb)", [businessId, JSON.stringify({ step, note: "étape mise en file manuellement pour le test de bout en bout" })]);
}

async function runStep(ctx: Ctx, step: (typeof STEPS)[number], businessId: string): Promise<void> {
  const n = await otherJobs(ctx, businessId);
  if (n > 0) throw new Error(`${n} autre(s) tâche(s) en file pour d'AUTRES prospects : refus de démarrer (aucun autre site ne doit être contacté). Utilisez une base propre (voir « preflight »).`);
  const dirs = ctx.dirs ?? PATHS;
  const { handlers, close } = buildProspectingHandlers({
    db: ctx.prospecting, env: ctx.env, ...(ctx.network ? { network: ctx.network } : {}), minDelayMs: ctx.real ? 400 : 0,
    screenshotDir: dirs.audits, demoDir: dirs.demos,
    siteBrowser: ctx.env.BUILDER_BROWSER_ENABLED ? new PlaywrightSiteBrowser(new LocalScreenshotStore(dirs.builderShots)) : new DisabledSiteBrowser(),
  });
  try {
    const r = await processNextJob({ db: ctx.prospecting, handlers: { [step]: handlers[step]! }, allowedSteps: [step], workerId: "real-test" });
    if (!r) out(`${step} : aucune tâche en file pour ce prospect.`);
    else out(`${step} : ${r.outcome}${r.error ? ` (${r.error})` : ""}`);
  } finally {
    await close();
  }
}

async function report(ctx: Ctx, businessId: string): Promise<void> {
  const q = async <T extends Record<string, unknown>>(sql: string, p: unknown[] = []) => (await ctx.db.query<T>(sql, p)).rows;
  const b = (await q<{ id: string; name: string; source: string; website_url: string | null; sector: string; sector_confidence: string; status: string; city: string | null }>("select * from agency.businesses where id = $1", [businessId]))[0];
  if (!b) throw new Error("Prospect introuvable.");
  out("═══ 1. PROSPECTOR");
  out(`  ${b.name} (${b.city ?? "ville ?"}) · source : ${b.source} · secteur : ${b.sector} (confiance ${b.sector_confidence}) · statut : ${b.status}`);
  out(`  site : ${b.website_url ?? "aucun"} · id : ${b.id}`);
  const jobs = await q<{ step: string; status: string; attempts: number; last_error: string | null }>("select step, status, attempts, last_error from agency.jobs where business_id = $1 order by created_at", [businessId]);
  out(`  tâches : ${jobs.map((j) => `${j.step}=${j.status}${j.last_error ? ` [${String(j.last_error).slice(0, 90)}]` : ""}`).join(" · ") || "aucune"}`);
  out("═══ 2. WEBSITE AUDITOR");
  const a = (await q<{ id: string; classification: string; commercial_priority: string; overall_score: number | null; url: string | null; fetched_at: string; problems: unknown[]; tech: { robots?: unknown; pages?: { url: string; status: number }[]; limitations?: string[]; detection?: { status?: string; errorKind?: string | null } }; category_scores: Record<string, { score: number | null; evaluated: boolean }>; screenshots: unknown[] }>("select * from agency.audits where business_id = $1 and classification is not null order by fetched_at desc limit 1", [businessId]))[0];
  if (!a) out("  (pas encore d'audit)");
  else {
    out(`  ${a.classification} · priorité ${a.commercial_priority} · note ${a.overall_score ?? "non notée"} · ${a.problems.length} constat(s) · ${a.screenshots.length} capture(s)`);
    out(`  robots.txt : ${JSON.stringify(a.tech.robots)} · détection : ${a.tech.detection?.status}${a.tech.detection?.errorKind ? ` (${a.tech.detection.errorKind})` : ""}`);
    out(`  pages lues : ${(a.tech.pages ?? []).map((p) => `${p.url} [${p.status}]`).join(" | ") || "aucune"}`);
    out(`  catégories : ${Object.entries(a.category_scores).map(([k, v]) => `${k}=${v.evaluated ? v.score : "non évaluée"}`).join(", ")}`);
    for (const l of a.tech.limitations ?? []) out(`  limite : ${l}`);
  }
  out("═══ 3. BUSINESS RESEARCH");
  const d = (await q<{ id: string; status: string; completeness: number; fact_counts: Record<string, number>; restricted_excluded: string[]; dossier: { research: { limitations: string[] }; sources: { ref: string; url: string | null; status: string; note: string | null }[]; builder_output: { readiness: { ready: boolean; blocking: string[] } } } }>("select * from agency.research_dossiers where business_id = $1 order by created_at desc limit 1", [businessId]))[0];
  if (!d) out("  (pas encore de dossier)");
  else {
    out(`  dossier ${d.id} · ${d.status} · complétude ${d.completeness}/100 · ${JSON.stringify(d.fact_counts)} · exclus : ${d.restricted_excluded.join(",") || "aucun"}`);
    for (const s of d.dossier.sources) out(`  source ${s.ref} : ${s.url ?? "fiche interne"} [${s.status}]${s.note ? ` ${s.note}` : ""}`);
    for (const l of d.dossier.research.limitations) out(`  limite : ${l}`);
    out(`  prêt pour le Builder : ${d.dossier.builder_output.readiness.ready ? "oui" : `non (${d.dossier.builder_output.readiness.blocking.join(", ")})`}`);
  }
  out("═══ 4. WEBSITE BUILDER");
  const s = await q<{ id: string; version: number; template_slug: string; verdict: string; partial: boolean; review_status: string; preview_key: string; validation: { errors: string[]; warnings: string[]; summary: Record<string, number>; browser: { ok: boolean; reason: string | null } } }>("select id, version, template_slug, verdict, partial, review_status, preview_key, validation from agency.site_builds where business_id = $1 order by version desc", [businessId]);
  if (s.length === 0) out("  (pas encore de démonstration)");
  for (const x of s) {
    out(`  v${x.version} · ${x.template_slug} · ${x.verdict}${x.partial ? " · dossier incomplet" : ""} · avis : ${x.review_status} · ${JSON.stringify(x.validation.summary)} · navigateur : ${x.validation.browser.ok ? "ok" : x.validation.browser.reason}`);
    out(`  aperçu : /builder/${x.id}   fichiers : ${(ctx.dirs ?? PATHS).demos.replace(process.cwd() + sep, "")}/${x.preview_key}/review/index.html`);
    for (const e of x.validation.errors.slice(0, 5)) out(`  erreur : ${e}`);
    for (const w of x.validation.warnings.slice(0, 5)) out(`  avertissement : ${w}`);
  }
  const ev = await q<{ n: string }>("select count(*) n from agency.events where business_id = $1", [businessId]);
  const side = await q<{ n: string }>("select (select count(*) from agency.deployments) + (select count(*) from agency.messages) + (select count(*) from agency.payments) + (select count(*) from agency.deals) n");
  out(`═══ CONTRÔLES : ${ev[0]!.n} événement(s) journalisé(s) · déploiements + messages + paiements + accords créés : ${side[0]!.n} (doit rester 0)`);
}

async function preflight(): Promise<void> {
  const ok = (m: string) => out(`  ✓ ${m}`);
  const warn = (m: string) => out(`  ! ${m}`);
  let blockers = 0;
  const bad = (m: string) => { blockers++; out(`  ✗ ${m}`); };
  out("Vérifications LOCALES (aucun accès Internet)");
  Number(process.versions.node.split(".")[0]) >= 22 ? ok(`Node ${process.versions.node}`) : bad(`Node ${process.versions.node} : version 22 ou plus requise`);
  let env: ProspectingEnv | null = null;
  try {
    env = startProspectingRunner(process.env).env;
    ok("environnement valide : aucune clé d'infrastructure (Vercel, Supabase, paiement) dans le runner de prospection");
  } catch (e) {
    bad((e as Error).message);
  }
  if (env) {
    env.PROSPECTOR_PROVIDER === "fixture" ? ok("PROSPECTOR_PROVIDER=fixture (aucun appel Google Places ; l'entreprise est saisie à la main)") : warn(`PROSPECTOR_PROVIDER=${env.PROSPECTOR_PROVIDER} : inutile pour ce test et soumis à D-013`);
    ok(`Auditor : navigateur ${env.AUDITOR_BROWSER_ENABLED ? "activé" : "désactivé"}, ${env.AUDITOR_MAX_PAGES} page(s) max, PageSpeed ${env.AUDITOR_PSI_ENABLED ? "ACTIVÉ (Google contacte le site)" : "désactivé"}`);
    ok(`Research : fournisseurs « ${env.RESEARCH_PROVIDERS} », ${env.RESEARCH_MAX_PAGES} page(s) max`);
    ok(`Builder : navigateur ${env.BUILDER_BROWSER_ENABLED ? "activé" : "désactivé (versions « partielles »)"}, démonstration expirant à ${env.BUILDER_DEMO_TTL_DAYS} jours`);
    if (env.AUDITOR_PSI_ENABLED) warn("AUDITOR_PSI_ENABLED=true : désactivez-le pour ce test (aucun tiers ne doit contacter le site)");
  }
  // Chromium (Playwright) : recherche du dossier d'installation sans importer Playwright (réservé aux modules navigateur)
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, "/opt/pw-browsers", join(homedir(), ".cache", "ms-playwright"), process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "ms-playwright") : undefined, join(homedir(), "Library", "Caches", "ms-playwright")].filter((x): x is string => !!x);
  const found = roots.flatMap((r) => { try { return readdirSync(r).filter((n) => /^chromium(_headless_shell)?-\d+/.test(n)).map((n) => join(r, n)); } catch { return []; } });
  found.length > 0 ? ok(`Chromium présent (${found[0]})`) : bad("Chromium introuvable : exécutez « npx playwright-core install chromium »");
  ok(`isolation : toutes les sorties sous ${ROOT.replace(process.cwd() + sep, "")}/ ; la base fictive (.data/dev-db) n'est JAMAIS ouverte`);
  const { db } = await getDevDb(PATHS.db);
  const c = (await db.query<{ b: string; j: string; m: string }>("select (select count(*) from agency.businesses) b, (select count(*) from agency.jobs where status in ('queued','running')) j, (select count(*) from public._agency_migrations) m")).rows[0]!;
  Number(c.m) === listMigrations().length ? ok(`base d'essai : ${c.m} migrations appliquées (locales, PGlite ; aucune base distante)`) : bad(`${c.m} migrations appliquées sur ${listMigrations().length}`);
  Number(c.b) === 0 && Number(c.j) === 0 ? ok("base d'essai vide : aucune autre tâche ne peut déclencher de requête réseau") : warn(`base d'essai NON vide : ${c.b} prospect(s), ${c.j} tâche(s) en file`);
  await db.close();
  if (process.env.HTTPS_PROXY || process.env.https_proxy) warn("HTTPS_PROXY est défini : le client réseau de l'Auditor (SafeFetcher) se connecte DIRECTEMENT et n'utilise pas ce proxy. Derrière un pare-feu ou un proxy d'entreprise, l'accès direct peut échouer (erreurs « connexion » ou « délai »).");
  const url = arg("url");
  if (url) {
    try {
      const u = validateUrlShape(classifyWebPresence(url).websiteUrl ?? url);
      ok(`URL acceptée par la protection SSRF (forme) : ${u.origin} — pages qui seront demandées : /robots.txt puis l'accueil et jusqu'à ${env?.AUDITOR_MAX_PAGES ?? 4} pages clés`);
    } catch (e) {
      bad(`URL refusée : ${(e as Error).message}`);
    }
  }
  out(blockers === 0 ? "\nPrêt pour l'étape « add » (hors ligne)." : `\n${blockers} point(s) bloquant(s).`);
  process.exitCode = blockers === 0 ? 0 : 1;
}

async function dryRun(): Promise<void> {
  out("Essai À BLANC : base en mémoire, entreprise FICTIVE servie en local, aucun accès Internet, base de développement intacte.");
  const db = await createPgliteClient();
  await applyMigrations(db);
  const fx = await startFixtureServer();
  const env = loadProspectingEnv({ ...process.env, AUDITOR_BROWSER_ENABLED: "true", BUILDER_BROWSER_ENABLED: "true" });
  const ctx: Ctx = {
    db, prospecting: asRole(db, "app_prospecting"), env, real: false,
    dirs: { audits: join(ROOT, "dry-run", "audit-shots"), demos: join(ROOT, "dry-run", "demos"), builderShots: join(ROOT, "dry-run", "builder-shots") },
    network: { policy: fx.policy, resolver: async (h) => { if (h.endsWith(FIXTURE_SUFFIX)) return ["127.0.0.1"]; throw new DnsError("not_found", h); } },
  };
  try {
    const id = await addProspect(ctx, { name: "Chez Soleil", url: `https://vitrine${FIXTURE_SUFFIX}/`, city: "Conakry", sector: "restaurant" });
    out(`prospect enregistré : ${id}`);
    await runStep(ctx, "audit", id);
    await ensureJob(ctx, "research", id, {});
    await runStep(ctx, "research", id);
    const dossier = (await db.query<{ id: string }>("select id from agency.research_dossiers where business_id = $1 order by created_at desc limit 1", [id])).rows[0];
    if (!dossier) throw new Error("Aucun dossier produit.");
    await db.query("delete from agency.jobs where step = 'build_demo' and status = 'queued'"); // l'étape précédente a pu en créer une : on repart d'une seule tâche maîtrisée
    await ensureJob(ctx, "build_demo", id, { dossierId: dossier.id });
    await runStep(ctx, "build_demo", id);
    out();
    await report(ctx, id);
  } finally {
    await fx.close();
    await db.close();
  }
}

async function main(): Promise<void> {
  if (cmd === "fingerprint") {
    const file = arg("out") ?? arg("check");
    if (!file) throw new Error("Usage : fingerprint --out <fichier> | --check <fichier>");
    const now = fingerprint(PROTECTED);
    if (arg("out")) {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, JSON.stringify(now));
      out(`Empreinte enregistrée : ${Object.keys(now).length} fichier(s), ${Object.values(now).reduce((a, f) => a + f.size, 0)} octets.`);
      return;
    }
    const before = JSON.parse(readFileSync(file, "utf8")) as typeof now;
    const added = Object.keys(now).filter((k) => !(k in before)), removed = Object.keys(before).filter((k) => !(k in now)), changed = Object.keys(now).filter((k) => k in before && before[k]!.sha256 !== now[k]!.sha256);
    out(`Données de développement : ${Object.keys(before).length} fichier(s) avant, ${Object.keys(now).length} après · ajoutés ${added.length} · supprimés ${removed.length} · modifiés ${changed.length}`);
    for (const k of [...added, ...removed, ...changed].slice(0, 10)) out(`  différence : ${k}`);
    process.exitCode = added.length + removed.length + changed.length === 0 ? 0 : 1;
    out(process.exitCode === 0 ? "✓ INCHANGÉES : aucun fichier ajouté, supprimé ni modifié." : "✗ DIFFÉRENCES détectées.");
    return;
  }
  if (cmd === "egress-check") return egressCheck();
  if (cmd === "preflight") return preflight();
  if (cmd === "dry-run") return dryRun();
  if (!["add", "audit", "research", "build", "report", "fingerprint"].includes(cmd)) {
    out("Commandes : preflight | dry-run | add | audit | research | build | report (voir l'en-tête de scripts/real-test.ts)");
    process.exitCode = 1;
    return;
  }
  const runner = startProspectingRunner(process.env);
  if (runner.env.AUDITOR_PSI_ENABLED && ["audit", "research", "build"].includes(cmd)) throw new Error("AUDITOR_PSI_ENABLED=true : désactivez PageSpeed Insights pour ce test (un tiers contacterait le site).");
  const { db } = await getDevDb(PATHS.db);
  const ctx: Ctx = { db, prospecting: asRole(db, "app_prospecting"), env: runner.env, real: true };
  if (flag("egress-proxy") && ["audit", "research"].includes(cmd)) {
    const site = (await db.query<{ website_url: string }>("select website_url from agency.businesses where id = $1", [arg("id") ?? (await db.query<{ id: string }>("select id from agency.businesses where source = 'manual' order by created_at desc limit 1")).rows[0]?.id ?? "00000000-0000-0000-0000-000000000000"])).rows[0];
    if (!site) throw new Error("Aucun prospect pour le mode proxy.");
    if (!flag("confirm-network")) throw new Error(`« ${cmd} » contacte le site de l'entreprise : relancez avec --confirm-network quand l'accord est donné.`);
    ctx.network = { policy: egressPolicy(site.website_url) };
  }
  try {
    if (cmd === "add") {
      const name = arg("name"), url = arg("url");
      if (!name || !url) throw new Error('Usage : add --name "Nom" --url https://exemple.com [--city Conakry] [--sector restaurant] [--phone +224…] [--address "…"]');
      const sector = arg("sector");
      if (sector && !(SECTORS as readonly string[]).includes(sector)) throw new Error(`Secteur inconnu : ${sector} (${SECTORS.join(", ")})`);
      const id = await addProspect(ctx, { name, url, city: arg("city") ?? "Conakry", sector, phone: arg("phone"), address: arg("address") });
      out(`Prospect enregistré (aucun accès Internet) : ${id}`);
      out("Étape suivante : npm run real-test -- audit --confirm-network");
      return;
    }
    const id = arg("id") ?? (await db.query<{ id: string }>("select id from agency.businesses where source = 'manual' order by created_at desc limit 1")).rows[0]?.id;
    if (!id) throw new Error("Aucun prospect saisi à la main : lancez d'abord « add ».");
    if (cmd === "report") return report(ctx, id);
    if (!flag("confirm-network")) throw new Error(`« ${cmd} » contacte le site de l'entreprise : relancez avec --confirm-network quand l'accord est donné.`);
    if (cmd === "audit") await runStep(ctx, "audit", id);
    else if (cmd === "research") {
      await ensureJob(ctx, "research", id, {});
      await runStep(ctx, "research", id);
    } else {
      const d = (await db.query<{ id: string }>("select id from agency.research_dossiers where business_id = $1 order by created_at desc limit 1", [id])).rows[0];
      if (!d) throw new Error("Aucun dossier de recherche : lancez d'abord « research ».");
      await ensureJob(ctx, "build_demo", id, { dossierId: d.id, ...(flag("force") ? { force: true } : {}) });
      await runStep(ctx, "build_demo", id);
    }
    out("\nÉtat :");
    await report(ctx, id);
  } finally {
    await db.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
