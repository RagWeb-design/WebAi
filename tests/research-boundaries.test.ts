import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { definition } from "@/agents/business-research/definition";
import { stepsForZones } from "@/core/jobs";

/**
 * Frontières de sécurité de la recherche commerciale, vérifiées sur le code source. Un échec signifie qu'une protection
 * (réseau borné, aucune donnée Google Places, aucun accès à la production ou aux paiements) a été affaiblie.
 */

const ROOT = process.cwd();
const walk = (dir: string, out: string[] = []): string[] => {
  for (const n of readdirSync(dir)) {
    if (n === "node_modules" || n === ".next" || n === ".data") continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|sql)$/.test(n)) out.push(p);
  }
  return out;
};
const rel = (p: string) => relative(ROOT, p).split(sep).join("/");
const text = (f: string) => readFileSync(f, "utf8");
const matching = (files: string[], re: RegExp) => files.filter((f) => re.test(text(f))).map(rel);
const research = walk(join(ROOT, "src/agents/business-research"));
const ui = walk(join(ROOT, "src/app")).filter((f) => rel(f).startsWith("src/app/research"));
const nonFixture = research.filter((f) => !rel(f).endsWith("/fixtures.ts"));

describe("frontières de sécurité du Business Research", () => {
  it("n'émet aucune requête réseau en dehors du client sécurisé de l'Auditor (SSRF, limites, politesse)", () => {
    expect(matching([...research, ...ui], /(^|[^.\w])fetch\s*\(\s*["'`]https?:|undici|node-fetch|axios|http\.get\(|https\.get\(|from\s+["']node:https?["']|from\s+["']node:net["']|dns\/promises/m)).toEqual([]);
    const providers = research.filter((f) => rel(f).includes("/providers/"));
    // le seul accès au réseau des fournisseurs passe par `fetcher.fetch` (client injecté)
    expect(matching(providers, /new SafeFetcher|createServer/)).toEqual([]);
  });

  it("n'exécute aucun code dynamique, sous-processus ni navigateur", () => {
    expect(matching(research, /(^|[^.\w])eval\s*\(|new Function\s*\(|child_process|vm\.runIn|(^|[^.\w])(spawn|exec|execFile)\s*\(|playwright|puppeteer/m)).toEqual([]);
  });

  it("ne référence aucune clé d'infrastructure, de paiement ou de production", () => {
    expect(matching([...research, ...ui], /VERCEL_|SUPABASE_ACCESS_TOKEN|SERVICE_ROLE|DATABASE_URL_(ADMIN|PRODUCTION)|STRIPE_|GOOGLE_PLACES_API_KEY|agency\.payments|agency\.production_|agency\.clients|enqueue_job\(\s*'provision'|['"]provision['"]/)).toEqual([]);
  });

  it("n'importe jamais le fournisseur Google Places (décision D-013) ni ne lit de source `google_places` comme valeur", () => {
    expect(matching([...research, ...ui], /google-places-provider|GooglePlacesProvider/)).toEqual([]);
    // toute mention de google_places dans le code de recherche est une EXCLUSION (liste restreinte, refus, message), jamais une lecture
    const offenders = nonFixture.filter((f) => {
      const lines = text(f).split("\n").filter((l) => /google_places|google places/i.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l));
      return lines.some((l) => !/(RESTRICTED|restreint|restricted|prospectSource|exclu|refus|D-013|isRestricted|RESTRICTED_NAMES|reason|limitations|message|rejected|!==|===|<>|\bexcluded\b|check|Fiche|fiche|provient|asked|\.push\(|"google_places"\s*\]|\["google_places"|not\b)/i.test(l));
    });
    expect(offenders).toEqual([]);
  });

  it("la migration exclut google_places des sources, refuse les faits sans preuve et n'accorde rien à la production", () => {
    const sql = text(join(ROOT, "supabase/migrations/20261201000009_business_research.sql"));
    const providers = /provider\s+text not null check \(provider in \(([^)]*)\)/.exec(sql)![1]!;
    expect(providers).not.toMatch(/google/);
    expect(sql).toMatch(/constraint trigger research_facts_evidence_required[\s\S]*deferrable initially deferred/);
    expect(sql).not.toMatch(/app_production/);
    expect(sql).toMatch(/revoke all on agency\.%I from public/);
    // jamais de suppression ni de mise à jour accordées à la prospection
    expect(sql).toMatch(/grant select, insert on agency\.%I to app_prospecting/);
    expect(sql).not.toMatch(/grant [^;]*(update|delete)[^;]*to app_prospecting/);
  });

  it("l'interface n'écrit que par le runner de prospection (jamais de rôle de production, jamais de clé)", () => {
    expect(ui.length).toBeGreaterThan(0);
    expect(matching(ui, /app_production|app_admin|createProductionRunner|startProductionRunner/)).toEqual([]);
    expect(matching(ui, /NEXT_PUBLIC_[A-Z_]*(KEY|TOKEN|SECRET)/)).toEqual([]);
  });

  it("l'agent reste en zone de prospection : il consomme `research` et ne produit que `build_demo`", () => {
    expect(definition).toMatchObject({ id: "business-research", number: 3, zones: ["prospecting"], consumes: ["research"], produces: ["build_demo"], status: "in_progress" });
    expect(stepsForZones(definition.zones)).toContain("research");
    const agent = text(join(ROOT, "src/agents/business-research/agent.ts"));
    const steps = [...agent.matchAll(/step:\s*"(\w+)"/g)].map((m) => m[1]);
    expect(steps).toEqual(["build_demo"]); // aucune boucle vers `audit` ou `research`
  });

  it("n'active aucun service payant : fournisseurs inconnus désactivés, annuaire fictif seulement sur demande", () => {
    const registry = text(join(ROOT, "src/agents/business-research/providers/registry.ts"));
    expect(registry).toMatch(/DEFAULT_PROVIDERS = \["internal", "website"\]/);
    const env = text(join(ROOT, "src/core/env.ts"));
    expect(env).toMatch(/RESEARCH_PROVIDERS: z\.preprocess\(emptyToUndefined, z\.string\(\)\.max\(200\)\.default\("internal,website"\)\)/);
    expect(matching(research, /_API_KEY|api_key|apikey/i)).toEqual([]);
  });

  it("n'utilise aucun sélecteur dangereux : requêtes SQL paramétrées uniquement", () => {
    const repo = text(join(ROOT, "src/agents/business-research/repository.ts"));
    // aucune interpolation de variable dans un gabarit SQL (seuls des fragments statiques sont assemblés)
    const templates = [...repo.matchAll(/`([^`]*select[^`]*)`/gi)].map((m) => m[1]!).filter((t) => /\$\{/.test(t));
    for (const t of templates) expect(t).toMatch(/^\s*select d\.id, d\.business_id, d\.status, d\.completeness, d\.created_at from agency\.research_dossiers d \$\{where\}/);
  });
});
