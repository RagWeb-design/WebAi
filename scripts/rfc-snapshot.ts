import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { runDiscovery } from "@/agents/prospector/prospector";
import { classifyWebPresence } from "@/agents/prospector/normalize";
import type { PlaceCandidate, PlacesProvider } from "@/agents/prospector/types";
import { DisabledBrowserAnalyzer } from "@/agents/website-auditor/browser";
import { DEFAULT_USER_AGENT } from "@/agents/website-auditor/safe-fetch";
import { IMPORTER_VERSION, MAX_SNAPSHOT_PAGES, SnapshotError, SnapshotFetcher, importBundle, loadManifest, verifySnapshot } from "@/agents/website-auditor/snapshot";
import { PlaywrightSiteBrowser } from "@/agents/website-builder/browser";
import { LocalScreenshotStore } from "@/agents/website-auditor/screenshots";
import { installNetworkGuard, proveNetworkIsolation, type NetworkGuard, type NetworkProof } from "@/core/network-guard";
import { hashInput } from "@/core/jobs";
import { startProspectingRunner } from "@/runners/prospecting";
import { getDevDb } from "@/db/dev";
import { asRole } from "@/db/role-client";
import type { SqlClient } from "@/db/sql";
import { buildProspectingHandlers } from "@/runners/handlers";
import { processNextJob } from "@/runners/worker";

/**
 * Test de bout en bout d'UNE entreprise (Ratoma Fried Chicken) en MODE INSTANTANÉ LOCAL.
 *
 *   npm run rfc-snapshot -- import --file <capture.json>      importe un fichier produit par le script de capture du navigateur (aucun réseau)
 *   npm run rfc-snapshot -- verify                            revérifie les SHA-256 et le domaine de tous les fichiers bruts
 *   npm run rfc-snapshot -- status                            état de l'instantané (fichiers, provenance)
 *   npm run rfc-snapshot:isolated -- prove-network            prouve l'absence de réseau (espace réseau isolé), sans rien exécuter d'autre
 *   npm run rfc-snapshot:isolated -- run [--force]
 *                                                             preuve d'absence de réseau PUIS Prospector → Auditor → Research → Builder
 *   npm run rfc-snapshot -- report                            rapport final (observations réelles / éléments non vérifiables)
 *   npm run rfc-snapshot -- fingerprint --out|--check <f>     empreinte des données hors de ce dossier : preuve qu'elles ne changent pas
 *
 * Tout est écrit sous .data/real-test/rfc-snapshot/. JAMAIS : .data/real-test/db, .data/dev-db, les données fictives.
 * Aucune requête réseau : client « instantané » (fichiers), garde-fou réseau, et exécution dans un espace réseau isolé (rfc-snapshot:isolated).
 * Ne modifie aucun verrou de sécurité, n'active pas le mode proxy.
 */

/**
 * RÉPÉTITION GÉNÉRALE (tests uniquement) : `RFC_SNAPSHOT_REHEARSAL_DIR` (dossier TEMPORAIRE, jamais sous .data) et `RFC_SNAPSHOT_REHEARSAL_ORIGIN`
 * permettent de rejouer tout le pipeline sur un site FICTIF sans toucher au dossier réel. Sans ces variables : RFC, dossier réel, rien d'autre.
 */
const REHEARSAL_DIR = process.env["RFC_SNAPSHOT_REHEARSAL_DIR"];
const REHEARSAL = REHEARSAL_DIR !== undefined && REHEARSAL_DIR !== "";
const ORIGIN = REHEARSAL ? (process.env["RFC_SNAPSHOT_REHEARSAL_ORIGIN"] ?? "") : "https://www.ratomafriedchicken.com";
const SITE = `${ORIGIN}/`;
const PROSPECT = REHEARSAL ? { name: "Chez Fictif (répétition)", city: "Conakry", sector: "restaurant" } as const : { name: "Ratoma Fried Chicken", city: "Conakry", sector: "restaurant" } as const;

const argv = process.argv.slice(2);
const cmd = argv[0] ?? "";
const arg = (n: string): string | undefined => {
  const i = argv.indexOf(`--${n}`);
  return i !== -1 && argv[i + 1] && !argv[i + 1]!.startsWith("--") ? argv[i + 1] : undefined;
};
const flag = (n: string) => argv.includes(`--${n}`);
const out = (s = "") => process.stdout.write(`${s}\n`);

// ---------- isolation ----------

function within0(a: string, b: string): boolean {
  return a === b || a.startsWith(b + sep);
}
const DEV_DATA = resolve(process.cwd(), ".data");
const REAL_TEST = join(DEV_DATA, "real-test");
const ROOT = REHEARSAL ? resolve(REHEARSAL_DIR!) : join(REAL_TEST, "rfc-snapshot");
if (REHEARSAL && (!within0(ROOT, tmpdir()) || /[\\/]\.data([\\/]|$)/.test(ROOT) || !/^https:\/\/[a-z0-9.-]+$/.test(ORIGIN))) {
  console.error("Répétition refusée : dossier hors du répertoire temporaire, ou origine invalide.");
  process.exit(1);
}
const PATHS = { db: join(ROOT, "db"), demos: join(ROOT, "demos"), builderShots: join(ROOT, "builder-shots"), audits: join(ROOT, "audit-shots") };
/** Données qu'on ne doit JAMAIS ouvrir ni écrire : base fictive, démonstrations fictives, et la base du premier essai réel. */
const FORBIDDEN = ["dev-db", "demos", "builder-shots", "screenshots"].map((n) => join(DEV_DATA, n)).concat(join(REAL_TEST, "db"));
const within = within0;
function assertIsolation(): void {
  for (const [k, p] of Object.entries(PATHS)) {
    if (!within(p, ROOT)) throw new Error(`Isolation refusée : ${k} (${p}) sort de ${ROOT}.`);
    if (FORBIDDEN.some((f) => within(p, f) || within(f, p))) throw new Error(`Isolation refusée : ${k} recouvre des données protégées.`);
  }
}

/** Empreinte (chemin, taille, SHA-256) de TOUT `.data` hors du dossier de ce test : preuve que rien d'autre n'a bougé. */
function fingerprintOutside(): Record<string, { size: number; sha256: string }> {
  const res: Record<string, { size: number; sha256: string }> = {};
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const f = join(d, n);
      if (within(f, ROOT)) continue;
      const st = statSync(f);
      if (st.isDirectory()) walk(f);
      else res[f.slice(DEV_DATA.length + 1)] = { size: st.size, sha256: createHash("sha256").update(readFileSync(f)).digest("hex") };
    }
  };
  try { walk(DEV_DATA); } catch { /* .data absent */ }
  return res;
}

// ---------- étapes ----------

const STEPS = ["audit", "research", "build_demo"] as const;
type Step = (typeof STEPS)[number];

class ManualProvider implements PlacesProvider {
  readonly name = "manual" as const;
  constructor(private readonly c: PlaceCandidate) {}
  async search(): Promise<PlaceCandidate[]> {
    return [this.c];
  }
}

/** Prospector : l'entreprise est déclarée par l'utilisateur (source « manual »). Aucune donnée inventée : ni téléphone, ni adresse. */
async function ensureProspect(db: SqlClient, prospecting: SqlClient): Promise<string> {
  const web = classifyWebPresence(SITE);
  if (!web.websiteUrl) throw new Error("Adresse du site inexploitable.");
  const sourceId = `manual-${createHash("sha256").update(web.websiteUrl).digest("hex").slice(0, 16)}`;
  const existing = await db.query<{ id: string }>("select id from agency.businesses where source = 'manual' and source_id = $1", [sourceId]);
  if (existing.rows[0]) return existing.rows[0].id;
  const candidate: PlaceCandidate = { source: "manual", sourceId, name: PROSPECT.name, countryCode: "GN", city: PROSPECT.city, types: ["restaurant"], websiteUrl: web.websiteUrl };
  const r = await runDiscovery({ db: prospecting, provider: new ManualProvider(candidate), maxResultsCap: 1 }, { sector: PROSPECT.sector, city: PROSPECT.city, limit: 1, trigger: "manual" });
  if (!r.businessIds[0]) throw new Error(`Prospect non enregistré : ${JSON.stringify(r.counters)}`);
  return r.businessIds[0];
}

async function ensureJob(db: SqlClient, prospecting: SqlClient, step: Step, businessId: string, payload: Record<string, unknown>): Promise<void> {
  const open = await db.query<{ n: string }>("select count(*) n from agency.jobs where step = $1 and business_id = $2 and status in ('queued', 'running')", [step, businessId]);
  if (Number(open.rows[0]!.n) > 0) return;
  const input = { businessId, ...payload, at: Date.now() };
  await prospecting.query("select agency.enqueue_job($1, $2::uuid, null, $3::jsonb, $4, $5)", [step, businessId, JSON.stringify({ businessId, ...payload }), `rfc-snapshot-${step}-${hashInput(input)}`, hashInput(input)]);
  await prospecting.query("select agency.log_event('rfcsnapshot.step_enqueued', $1::uuid, $2::jsonb)", [businessId, JSON.stringify({ step, note: "étape mise en file par le test en mode instantané local" })]);
}

interface RunSummary {
  at: string;
  proof: NetworkProof;
  guard: { blockedAttempts: string[]; allowedLocalConnections: number };
  fetchers: { requested: string[]; missing: string[] };
  steps: Record<string, string>;
}

async function run(): Promise<void> {
  assertIsolation();
  // 1. PREUVE d'absence de réseau, avant tout le reste
  out("1/6 Preuve d'absence de réseau (avant toute exécution)");
  const proof = await proveNetworkIsolation();
  mkdirSync(ROOT, { recursive: true });
  writeFileSync(join(ROOT, "network-proof.json"), JSON.stringify(proof, null, 1));
  out(`  interfaces : ${proof.interfaces.join(", ") || "?"} · routes : ${proof.routes} · connexion externe : ${proof.connectAttempt?.code ?? "non tentée"} · DNS externe : ${proof.dnsAttempt?.code ?? "non tenté"}`);
  if (!proof.isolated) {
    for (const r of proof.reasons) out(`  ✗ ${r}`);
    throw new Error("Preuve d'absence de réseau ÉCHOUÉE : le pipeline n'est PAS exécuté. Lancez « npm run rfc-snapshot:isolated -- run » (espace réseau isolé).");
  }
  out("  ✓ aucun réseau : seule la boucle locale existe, aucune route ; une connexion et une résolution externes échouent localement.");
  for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k]; // aucun proxy, aucune variable réseau héritée
  const guard: NetworkGuard = installNetworkGuard();

  // 2. Instantané vérifié
  out("2/6 Vérification de l'instantané importé (SHA-256, domaine, fichiers bruts)");
  const v = verifySnapshot(ROOT);
  if (!v.ok) throw new Error(`Instantané invalide :\n  - ${v.problems.join("\n  - ")}`);
  const files = new Set(v.entries.map((e) => e.file));
  const missing = ["robots.txt", "home.html"].filter((f) => !files.has(f));
  if (missing.length > 0) throw new Error(`Instantané incomplet : ${missing.join(", ")} requis avant toute analyse (robots.txt d'abord, puis la page d'accueil).`);
  out(`  ✓ ${v.entries.length} fichier(s) vérifié(s) : ${v.entries.map((e) => e.file).join(", ")}`);

  // 3. Environnement : tout ce qui contacterait un tiers est forcé hors service
  const runner = startProspectingRunner({
    ...process.env, AUDITOR_PSI_ENABLED: "false", AUDITOR_BROWSER_ENABLED: "false", PROSPECTOR_PROVIDER: "fixture", RESEARCH_PROVIDERS: "internal,website",
    AUDITOR_FRESHNESS_HOURS: "0", RESEARCH_FRESHNESS_HOURS: "0", AUDITOR_MAX_PAGES: String(MAX_SNAPSHOT_PAGES), RESEARCH_MAX_PAGES: String(MAX_SNAPSHOT_PAGES),
  });
  const { db } = await getDevDb(PATHS.db);
  const prospecting = asRole(db, "app_prospecting");
  const fetchers: SnapshotFetcher[] = [];
  const summary: RunSummary = { at: new Date().toISOString(), proof, guard: { blockedAttempts: [], allowedLocalConnections: 0 }, fetchers: { requested: [], missing: [] }, steps: {} };
  const { handlers, close } = buildProspectingHandlers({
    db: prospecting, env: runner.env, minDelayMs: 0, screenshotDir: PATHS.audits, demoDir: PATHS.demos,
    fetcherFactory: () => { const f = new SnapshotFetcher(ROOT, { userAgent: DEFAULT_USER_AGENT }); fetchers.push(f); return f; },
    browser: new DisabledBrowserAnalyzer(), // Playwright désactivé pour l'Auditor
    siteBrowser: new PlaywrightSiteBrowser(new LocalScreenshotStore(PATHS.builderShots)), // validation locale du Builder uniquement (boucle locale, Chromium sans réseau)
  });
  const step = async (s: Step) => {
    const r = await processNextJob({ db: prospecting, handlers: { [s]: handlers[s]! }, allowedSteps: [s], workerId: "rfc-snapshot" });
    summary.steps[s] = r ? `${r.outcome}${r.error ? ` (${r.error})` : ""}` : "aucune tâche";
    out(`  ${s} : ${summary.steps[s]}`);
  };
  try {
    out("3/6 Prospector (entreprise déclarée par l'utilisateur, aucune donnée inventée)");
    const id = await ensureProspect(db, prospecting);
    out(`  prospect : ${id}`);
    out("4/6 Website Auditor (contenu importé, aucun réseau)");
    await ensureJob(db, prospecting, "audit", id, { force: true });
    await step("audit");
    out("5/6 Business Research (contenu importé, aucun réseau)");
    await ensureJob(db, prospecting, "research", id, {});
    await step("research");
    out("6/6 Website Builder (local, validation sur la boucle locale uniquement)");
    const d = (await db.query<{ id: string }>("select id from agency.research_dossiers where business_id = $1 order by created_at desc limit 1", [id])).rows[0];
    if (!d) summary.steps["build_demo"] = "non lancé : aucun dossier de recherche";
    else {
      await ensureJob(db, prospecting, "build_demo", id, { dossierId: d.id, ...(flag("force") ? { force: true } : {}) });
      await step("build_demo");
    }
  } finally {
    await close();
    summary.guard = { blockedAttempts: [...guard.blocked], allowedLocalConnections: guard.allowedLocal };
    summary.fetchers = { requested: [...new Set(fetchers.flatMap((f) => f.requested))], missing: [...new Set(fetchers.flatMap((f) => f.missing))] };
    writeFileSync(join(ROOT, "run-summary.json"), JSON.stringify(summary, null, 1));
    guard.restore();
    await db.close();
  }
  out(`\nGarde-fou réseau : ${summary.guard.blockedAttempts.length} tentative(s) bloquée(s) (doit être 0) · ${summary.guard.allowedLocalConnections} connexion(s) locale(s).`);
  if (summary.guard.blockedAttempts.length > 0) process.exitCode = 1;
  out("Rapport : npm run rfc-snapshot -- report");
}

// ---------- rapport ----------

const CANNOT_VERIFY = [
  "Disponibilité du site (en ligne ? temps d'arrêt ?) et état du DNS.",
  "Certificat SSL/TLS (validité, émetteur, protocole) et HTTPS effectif : l'URL d'un fichier importé ne prouve rien du transport.",
  "Performance : temps de réponse (TTFB), temps de chargement, compression, mise en cache, poids réel de la page, nombre de requêtes, images lourdes.",
  "Redirections réelles (HTTP→HTTPS, www/apex) : seule la destination finale est connue, pas la chaîne.",
  "En-têtes de réponse autres que content-type et x-robots-tag (sécurité, cache, serveur…).",
  "Liens cassés : aucun lien n'est testé (une page non importée est INCONNUE, jamais « cassée »).",
  "Rendu visuel, affichage mobile, captures d'écran, contraste, exécution de JavaScript : aucune feuille de style ni image n'est importée.",
  "Toute page, image, feuille de style ou police non importée.",
];

async function report(): Promise<void> {
  assertIsolation();
  const v = verifySnapshot(ROOT);
  const manifest = loadManifest(ROOT);
  const L: string[] = [];
  const p = (s = "") => L.push(s);
  p("# Test RFC — rapport en MODE INSTANTANÉ LOCAL");
  p();
  p("> Ce rapport distingue (A) les **observations réelles**, issues du contenu importé et vérifiables par SHA-256, et (B) les **éléments impossibles à vérifier** dans ce mode. Aucune connexion réseau n'a été faite par le projet.");
  p();
  let summary: RunSummary | null = null;
  try { summary = JSON.parse(readFileSync(join(ROOT, "run-summary.json"), "utf8")) as RunSummary; } catch { /* pas encore exécuté */ }
  p("## 0. Garanties de ce test");
  if (summary) {
    const pr = summary.proof;
    p(`- Preuve d'absence de réseau (${pr.at}) : isolé = **${pr.isolated ? "oui" : "NON"}** · interfaces : ${pr.interfaces.join(", ")} · routes : ${pr.routes} · connexion externe : ${pr.connectAttempt?.code ?? "—"} · DNS externe : ${pr.dnsAttempt?.code ?? "—"}.`);
    p(`- Garde-fou réseau : **${summary.guard.blockedAttempts.length}** tentative(s) bloquée(s) · ${summary.guard.allowedLocalConnections} connexion(s) locale(s) (boucle locale).`);
    p(`- Étapes : ${Object.entries(summary.steps).map(([k, x]) => `${k} → ${x}`).join(" · ")}`);
  } else p("- Le pipeline n'a pas encore été exécuté (`npm run rfc-snapshot:isolated -- run`).");
  p(`- Intégrité de l'instantané : ${v.ok ? "✓ tous les SHA-256, tailles et domaines sont corrects" : `✗ ${v.problems.join(" ; ")}`}`);
  p();
  p("## 1. Provenance des fichiers importés");
  p("| Fichier | URL demandée | Statut | Capturé le (par l'utilisateur) | Par | Octets | SHA-256 |");
  p("|---|---|---|---|---|---|---|");
  for (const e of manifest?.entries ?? []) p(`| raw/${e.file} | ${e.requestedUrl} | ${e.status} | ${e.capturedAt} | ${e.capturedBy} | ${e.bytes} | \`${e.sha256}\` |`);
  const shaToFile = new Map((manifest?.entries ?? []).map((e) => [e.sha256, `raw/${e.file}`]));
  if (summary && summary.fetchers.missing.length > 0) {
    p();
    p("Ressources demandées par les agents mais **non importées** (donc inconnues) :");
    for (const m of summary.fetchers.missing) p(`- ${m}`);
  }

  p();
  p("# A. OBSERVATIONS RÉELLES (issues du contenu importé)");
  const q = async <T extends Record<string, unknown>>(db: SqlClient, sql: string, args: unknown[] = []) => (await db.query<T>(sql, args)).rows;
  const { db } = await getDevDb(PATHS.db);
  try {
    const b = (await q<{ id: string; name: string; city: string; source: string; website_url: string | null; sector: string; status: string }>(db, "select * from agency.businesses where source = 'manual' order by created_at desc limit 1"))[0];
    p();
    p("## A1. Prospector");
    if (!b) p("(aucun prospect)");
    else p(`- ${b.name} (${b.city}) · secteur : ${b.sector} · site : ${b.website_url} · source : **${b.source}** = déclaré par l'utilisateur (nom, ville, secteur, adresse du site) ; aucun téléphone ni adresse n'a été inventé.`);
    if (b) {
      const a = (await q<{ id: string; classification: string; commercial_priority: string; overall_score: number | null; confidence: string; problems: { severity: string; title: string; evidence: string; confidence: string }[]; tech: { limitations?: string[]; pages?: { url: string; status: number }[]; snapshot?: { files: { url: string; file: string; sha256: string }[] } }; category_scores: Record<string, { score: number | null; evaluated: boolean; coverage: number; checks: { id: string; status: string }[] }> }>(db, "select * from agency.audits where business_id = $1 and classification is not null order by fetched_at desc limit 1", [b.id]))[0];
      p();
      p("## A2. Website Auditor");
      if (!a) p("(pas d'audit)");
      else {
        p(`- Verdict : **${a.classification}** · priorité commerciale : ${a.commercial_priority} · note : ${a.overall_score ?? "non attribuée (éléments vérifiables insuffisants)"} · confiance : ${a.confidence}`);
        p(`- Pages lues (fichiers importés) : ${(a.tech.snapshot?.files ?? []).map((f) => `${f.url} ← ${f.file} (SHA-256 ${f.sha256.slice(0, 12)}…)`).join(" | ") || "aucune"}`);
        p("- Contrôles RÉELLEMENT vérifiés (sur le HTML importé) :");
        for (const [cat, c] of Object.entries(a.category_scores)) {
          const done = c.checks.filter((x) => x.status !== "unknown");
          p(`  - ${cat} : ${c.evaluated ? `note ${c.score}/100` : "non évaluée"} · ${done.length}/${c.checks.length} contrôle(s) vérifié(s) : ${done.map((x) => `${x.id}=${x.status}`).join(", ") || "aucun"}`);
        }
        p("- Constats (preuves tirées du contenu importé) :");
        for (const f of a.problems) p(`  - [${f.severity}/${f.confidence}] ${f.title} — ${f.evidence}`);
      }
      const d = (await q<{ id: string; status: string; completeness: number; dossier: { facts: { id: string; key: string; value: string | null; status: string; selfDeclared: boolean; unknownReason: string | null; evidence: { sourceRef: string; evidenceType: string; snippet: string }[] }[]; sources: { ref: string; url: string | null; contentSha256: string | null; status: string; note: string | null }[]; research: { limitations: string[] }; builder_output: { readiness: { ready: boolean; blocking: string[] } } } }>(db, "select * from agency.research_dossiers where business_id = $1 order by created_at desc limit 1", [b.id]))[0];
      p();
      p("## A3. Business Research");
      if (!d) p("(pas de dossier)");
      else {
        const src = new Map(d.dossier.sources.map((s) => [s.ref, s]));
        const prov = (refs: string[]) => refs.map((r) => { const s = src.get(r); if (!s) return `${r} ?`; const f = s.contentSha256 ? shaToFile.get(s.contentSha256) : undefined; return f ? `${f} ✓SHA-256` : s.url === null ? "fiche interne (déclarée par l'utilisateur)" : `${s.url} ⚠ non rattaché à un fichier importé`; }).join(", ");
        p(`- Dossier ${d.id} · ${d.status} · complétude ${d.completeness}/100 · prêt pour le Builder : ${d.dossier.builder_output.readiness.ready ? "oui" : `non (${d.dossier.builder_output.readiness.blocking.join(", ")})`}`);
        const by = (s: string) => d.dossier.facts.filter((f) => f.status === s);
        p(`- Faits CONFIRMÉS (${by("CONFIRMED").length}) — chacun cite sa source :`);
        for (const f of by("CONFIRMED")) p(`  - ${f.key} = « ${(f.value ?? "").slice(0, 120)} »${f.selfDeclared ? " (auto-déclaré)" : ""} ← ${prov([...new Set(f.evidence.map((e) => e.sourceRef))])}`);
        p(`- Faits INFÉRÉS (${by("INFERRED").length}) — hypothèses, jamais présentées comme des faits :`);
        for (const f of by("INFERRED")) p(`  - ${f.key} = « ${(f.value ?? "").slice(0, 120)} »`);
        p(`- Informations INCONNUES (${by("UNKNOWN").length}) : ${by("UNKNOWN").map((f) => f.key).join(", ") || "aucune"}`);
      }
      const s = await q<{ version: number; template_slug: string; verdict: string; partial: boolean; review_status: string; preview_key: string; config: unknown; validation: { errors: string[]; warnings: string[]; browser: { ok: boolean; reason: string | null } } }>(db, "select version, template_slug, verdict, partial, review_status, preview_key, config, validation from agency.site_builds where business_id = $1 order by version desc", [b.id]);
      p();
      p("## A4. Website Builder");
      if (s.length === 0) p("(pas de démonstration)");
      for (const x of s) {
        const counts: Record<string, number> = {};
        const walk = (n: unknown) => {
          if (Array.isArray(n)) n.forEach(walk);
          else if (n && typeof n === "object") {
            const o = n as Record<string, unknown>;
            const pv = o["prov"] as { origin?: string } | undefined;
            if (pv && typeof pv.origin === "string") counts[pv.origin] = (counts[pv.origin] ?? 0) + 1;
            Object.values(o).forEach(walk);
          }
        };
        walk(x.config);
        p(`- v${x.version} · ${x.template_slug} · verdict ${x.verdict}${x.partial ? " · dossier incomplet (versions avec « À confirmer »)" : ""} · avis humain : ${x.review_status} · validation navigateur : ${x.validation.browser.ok ? "ok" : x.validation.browser.reason}`);
        p(`  - provenance des textes affichés : ${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(", ")} (confirmed/declared citent un fait source ; generated = formulation sans donnée ; placeholder = « À confirmer »)`);
        p(`  - fichiers locaux : ${PATHS.demos.replace(process.cwd() + sep, "")}/${x.preview_key}/review/index.html (jamais publié, noindex, validation humaine requise)`);
        for (const e of x.validation.errors.slice(0, 5)) p(`  - erreur de validation : ${e}`);
      }
      p();
      p("# B. ÉLÉMENTS IMPOSSIBLES À VÉRIFIER DANS CE MODE");
      p();
      p("Ces points n'ont PAS été vérifiés. Aucune valeur n'a été simulée ; ils restent « inconnus » et ne pèsent ni positivement ni négativement dans les notes.");
      for (const c of CANNOT_VERIFY) p(`- ${c}`);
      if (a) {
        const unk = Object.entries(a.category_scores).flatMap(([cat, c]) => c.checks.filter((x) => x.status === "unknown").map((x) => `${x.id}`));
        p(`- Contrôles de l'Auditor restés « unknown » (${unk.length}) : ${unk.join(", ") || "aucun"}`);
        for (const l of a.tech.limitations ?? []) p(`- Limite de l'Auditor : ${l}`);
      }
      if (d) for (const l of d.dossier.research.limitations) p(`- Limite de Research : ${l}`);
    }
  } finally {
    await db.close();
  }
  const text = L.join("\n");
  writeFileSync(join(ROOT, "report.md"), text);
  out(text);
  out(`\n(rapport enregistré : ${join(ROOT, "report.md").replace(process.cwd() + sep, "")})`);
}

// ---------- commandes ----------

async function main(): Promise<void> {
  if (cmd === "import") {
    assertIsolation();
    const file = arg("file");
    if (!file) throw new Error("Usage : import --file <capture.json>");
    const r = importBundle(ROOT, readFileSync(file, "utf8"), { allowedOrigin: ORIGIN });
    out(`Import accepté (aucun réseau) : ${r.accepted.length} fichier(s), conservé tel quel dans ${r.bundleFile}`);
    for (const a of r.accepted) out(`  ✓ ${a.status.padEnd(9)} raw/${a.file}  ${a.bytes} octets  SHA-256 ${a.sha256}  ← ${a.requestedUrl}`);
    return;
  }
  if (cmd === "verify" || cmd === "status") {
    const v = verifySnapshot(ROOT);
    out(`Instantané : ${v.entries.length} fichier(s), importeur ${IMPORTER_VERSION}, domaine autorisé ${ORIGIN}`);
    for (const e of v.entries) out(`  ${e.file.padEnd(28)} ${String(e.status).padEnd(4)} ${String(e.bytes).padStart(8)} o  ${e.sha256.slice(0, 16)}…  capturé ${e.capturedAt}`);
    out(v.ok ? "✓ Tous les SHA-256, tailles et domaines sont corrects." : `✗ ${v.problems.length} problème(s) :\n  - ${v.problems.join("\n  - ")}`);
    process.exitCode = v.ok ? 0 : 1;
    return;
  }
  if (cmd === "prove-network") {
    const proof = await proveNetworkIsolation();
    mkdirSync(ROOT, { recursive: true });
    writeFileSync(join(ROOT, "network-proof.json"), JSON.stringify(proof, null, 1));
    out(JSON.stringify(proof, null, 1));
    out(proof.isolated ? "✓ Aucun réseau : preuve établie." : `✗ Preuve NON établie : ${proof.reasons.join(" ")}`);
    process.exitCode = proof.isolated ? 0 : 1;
    return;
  }
  if (cmd === "fingerprint") {
    const file = arg("out") ?? arg("check");
    if (!file) throw new Error("Usage : fingerprint --out <fichier> | --check <fichier>");
    const now = fingerprintOutside();
    if (arg("out")) {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, JSON.stringify(now));
      out(`Empreinte enregistrée : ${Object.keys(now).length} fichier(s) hors de rfc-snapshot.`);
      return;
    }
    const before = JSON.parse(readFileSync(file, "utf8")) as typeof now;
    const added = Object.keys(now).filter((k) => !(k in before)), removed = Object.keys(before).filter((k) => !(k in now)), changed = Object.keys(now).filter((k) => k in before && before[k]!.sha256 !== now[k]!.sha256);
    out(`Données hors rfc-snapshot : ${Object.keys(before).length} fichier(s) avant, ${Object.keys(now).length} après · ajoutés ${added.length} · supprimés ${removed.length} · modifiés ${changed.length}`);
    for (const k of [...added, ...removed, ...changed].slice(0, 10)) out(`  différence : ${k}`);
    process.exitCode = added.length + removed.length + changed.length === 0 ? 0 : 1;
    out(process.exitCode === 0 ? "✓ INCHANGÉES (bases fictives, .data/real-test/db et tout le reste)." : "✗ DIFFÉRENCES détectées.");
    return;
  }
  if (cmd === "run") return run();
  if (cmd === "report") return report();
  out("Commandes : import | verify | status | prove-network | run | report | fingerprint (voir l'en-tête de scripts/rfc-snapshot.ts)");
  process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof SnapshotError && e.problems.length > 0 ? `${e.message}\n  - ${e.problems.join("\n  - ")}` : e instanceof Error ? e.message : e);
  process.exit(1);
});
