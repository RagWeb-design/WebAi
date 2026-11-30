import { createHash } from "node:crypto";
import type { Dossier } from "@/agents/business-research/dossier";
import { stableStringify } from "@/core/jobs";
import type { ClientAsset } from "./assets";
import type { BrowserMetrics, BrowserShot, SiteBrowser } from "./browser";
import { BUILDER_VERSION, SITE_CONFIG_VERSION, type SiteConfig } from "./config";
import { assertGrounded } from "./grounding";
import { finalizeConfig, planSite } from "./planner";
import { renderSite, type RenderMode, type SiteFile } from "./render";
import type { DemoStore } from "./store";
import { themeContrastReport } from "./theme";
import { validateStatic, verdictOf, type Check, type Verdict } from "./validate";

/**
 * Moteur de construction d'UNE démonstration : planifie, génère, vérifie, stocke. Il ne touche pas à la base de données :
 * il reçoit un dossier et rend un résultat que le dépôt enregistre dans une transaction.
 *
 * Étapes (et progression affichée) : 1 plan · 2 configuration validée · 3 génération · 4 validation statique · 5 navigateur · 6 stockage.
 */

export type BuildStage = "plan" | "config" | "render" | "static" | "browser" | "store";
export const STAGES: { id: BuildStage; label: string }[] = [
  { id: "plan", label: "Analyse du dossier et choix du modèle" }, { id: "config", label: "Configuration validée et ancrée dans les faits" },
  { id: "render", label: "Génération des pages" }, { id: "static", label: "Validation statique (SEO, accessibilité, sécurité, véracité)" },
  { id: "browser", label: "Validation dans un navigateur (mobile, tablette, ordinateur)" }, { id: "store", label: "Enregistrement de la prévisualisation" },
];

export interface BuildInput {
  dossier: Dossier;
  dossierId: string;
  businessName: string;
  assets?: ClientAsset[];
  /** Résumé du rapport Website Auditor (site actuel), pour comparer. */
  audit?: AuditView | null;
}
export interface AuditView {
  auditId: string;
  classification: string;
  overallScore: number | null;
  url: string | null;
  findings: { id: string; severity: string; title: string }[];
}

export interface BuildDeps {
  browser: SiteBrowser;
  store: DemoStore;
  browserTimeoutMs?: number;
  now?: () => Date;
  clock?: () => number;
  /** Étape observable (progression). */
  onStage?: (s: BuildStage) => void | Promise<void>;
  /** Remplaçable dans les tests (panne de génération). */
  render?: typeof renderSite;
}

export interface ManifestEntry { path: string; mode: RenderMode; bytes: number; sha256: string }

export interface ValidationReport {
  version: "1.0.0";
  builderVersion: string;
  configVersion: string;
  verdict: Verdict;
  summary: { pass: number; warn: number; fail: number; skipped: number };
  modes: Record<RenderMode, { verdict: Verdict; checks: Check[] }>;
  errors: string[];
  warnings: string[];
  browser: { ok: boolean; reason: string | null };
  metrics: BrowserMetrics[];
  contrast: { pair: string; ratio: number; min: number; ok: boolean }[];
  audit: { auditId: string; classification: string; overallScore: number | null; addressed: { finding: string; severity: string; addressed: boolean | null; by: string }[] } | null;
  notes: string[];
  template: { slug: string; version: string; reasons: string[] };
  stats: { pages: number; files: number; reviewBytes: number; shareBytes: number };
}

export interface BuildResult {
  config: SiteConfig;
  contentHash: string;
  previewKey: string;
  manifest: ManifestEntry[];
  validation: ValidationReport;
  screenshots: BrowserShot[];
  verdict: Verdict;
  partial: boolean;
  durationMs: number;
  browserFailed: boolean;
}

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

export function contentHashOf(config: SiteConfig): string {
  return sha(stableStringify(config));
}
export const previewKeyOf = (businessId: string, contentHash: string) => `${businessId.replace(/-/g, "").slice(0, 12)}-${contentHash.slice(0, 16)}`;

/** Compare les constats de l'audit du site actuel avec ce que la nouvelle version garantit (indicatif, jamais une promesse). */
function compareWithAudit(audit: AuditView | null | undefined, checks: Check[]): ValidationReport["audit"] {
  if (!audit) return null;
  const ok = (cat: Check["category"], pattern?: RegExp) => {
    const rel = checks.filter((c) => c.category === cat && (!pattern || pattern.test(c.id)));
    if (rel.length === 0 || rel.every((c) => c.status === "skipped")) return null;
    return rel.every((c) => c.status === "pass" || c.status === "warn");
  };
  const map = (id: string): { by: string; value: boolean | null } => {
    if (id.startsWith("mobile")) return { by: "Vérifié à 390, 768 et 1280 px dans un navigateur", value: ok("responsive") };
    if (id.startsWith("seo")) return { by: "Titre, description, titres h1, balises de base", value: ok("seo") };
    if (id.startsWith("performance")) return { by: "Poids et nombre de requêtes sous budget (aucune ressource tierce)", value: ok("performance") };
    if (id.startsWith("design")) return { by: "Hiérarchie visuelle, contrastes AA et typographie cohérente", value: ok("accessibility", /contrast/) };
    if (id.startsWith("trust")) return { by: "Coordonnées et formulaire sur la page de contact (si confirmées)", value: ok("forms") };
    return { by: "Hors périmètre de la vérification automatique", value: null };
  };
  return {
    auditId: audit.auditId, classification: audit.classification, overallScore: audit.overallScore,
    addressed: audit.findings.slice(0, 8).map((f) => { const m = map(f.id); return { finding: f.title, severity: f.severity, addressed: m.value, by: m.by }; }),
  };
}

export async function buildSite(input: BuildInput, deps: BuildDeps): Promise<BuildResult> {
  const clock = deps.clock ?? (() => Date.now());
  const started = clock();
  const stage = async (s: BuildStage) => void (await deps.onStage?.(s));
  const render = deps.render ?? renderSite;

  await stage("plan");
  const plan = planSite({ dossier: input.dossier, businessName: input.businessName, ...(input.assets ? { assets: input.assets } : {}) });
  await stage("config");
  const config = finalizeConfig(plan, input.dossierId); // validation structurelle (zod) et de provenance
  assertGrounded(config, input.dossier); // aucun texte sans fait source

  await stage("render");
  const assetBytes = Object.fromEntries((input.assets ?? []).map((a) => [a.id, a.bytes]));
  const review = render(config, "review", assetBytes);
  const share = render(config, "share", assetBytes);

  await stage("static");
  const staticChecks: Record<RenderMode, Check[]> = {
    review: validateStatic(review, { config, mode: "review" }),
    share: validateStatic(share, { config, mode: "share" }),
  };

  await stage("browser");
  const contentHash = contentHashOf(config);
  const previewKey = previewKeyOf(config.meta.businessId, contentHash);
  const browserChecks: Record<RenderMode, Check[]> = { review: [], share: [] };
  const screenshots: BrowserShot[] = [];
  const metrics: BrowserMetrics[] = [];
  let browser = { ok: true, reason: null as string | null };
  for (const [mode, files] of [["review", review], ["share", share]] as [RenderMode, SiteFile[]][]) {
    const r = await deps.browser.validate({ files, mode, screenshotKey: previewKey, timeoutMs: deps.browserTimeoutMs ?? 120_000 });
    if (!r.ok) {
      browser = { ok: false, reason: r.reason };
      browserChecks[mode].push({ id: "responsive.browser", category: "responsive", status: "skipped", detail: r.reason ?? "Validation navigateur non effectuée." });
      continue;
    }
    browserChecks[mode].push(...r.checks);
    screenshots.push(...r.screenshots);
    if (mode === "share") metrics.push(...r.metrics);
  }

  const modes = {
    review: { checks: [...staticChecks.review, ...browserChecks.review], verdict: "passed" as Verdict },
    share: { checks: [...staticChecks.share, ...browserChecks.share], verdict: "passed" as Verdict },
  };
  modes.review.verdict = verdictOf(modes.review.checks);
  modes.share.verdict = verdictOf(modes.share.checks);
  const all = [...modes.review.checks, ...modes.share.checks];
  const verdict = verdictOf(all);
  const summary = { pass: 0, warn: 0, fail: 0, skipped: 0 };
  for (const c of all) summary[c.status]++;
  const key = (c: Check, m: string) => `[${m}] ${c.page ? `${c.page} · ` : ""}${c.detail}`;
  const errors = (["review", "share"] as const).flatMap((m) => modes[m].checks.filter((c) => c.status === "fail").map((c) => key(c, m)));
  const warnings = (["review", "share"] as const).flatMap((m) => modes[m].checks.filter((c) => c.status === "warn").map((c) => key(c, m)));

  const manifest: ManifestEntry[] = [
    ...review.map((f) => ({ path: f.path, mode: "review" as const, bytes: f.content.length, sha256: sha(f.content) })),
    ...share.map((f) => ({ path: f.path, mode: "share" as const, bytes: f.content.length, sha256: sha(f.content) })),
  ];
  const validation: ValidationReport = {
    version: "1.0.0", builderVersion: BUILDER_VERSION, configVersion: SITE_CONFIG_VERSION, verdict, summary, modes, errors, warnings, browser, metrics,
    contrast: themeContrastReport(config.theme), audit: compareWithAudit(input.audit, all), notes: plan.notes,
    template: { slug: config.meta.template.slug, version: config.meta.template.version, reasons: config.meta.templateReasons },
    stats: { pages: share.filter((f) => f.path.endsWith(".html")).length, files: share.length, reviewBytes: review.reduce((a, f) => a + f.content.length, 0), shareBytes: share.reduce((a, f) => a + f.content.length, 0) },
  };

  await stage("store");
  await deps.store.write(previewKey, "review", review);
  await deps.store.write(previewKey, "share", share);

  return { config, contentHash, previewKey, manifest, validation, screenshots, verdict, partial: config.meta.partial, durationMs: Math.max(0, clock() - started), browserFailed: !browser.ok };
}
