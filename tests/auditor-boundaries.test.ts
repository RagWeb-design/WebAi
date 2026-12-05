import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Frontières de sécurité de l'auditeur, vérifiées sur le code source. Un échec signifie qu'une protection
 * (SSRF, JavaScript désactivé, TLS vérifié) a été affaiblie.
 */

const ROOT = process.cwd();
const walk = (dir: string, out: string[] = []): string[] => {
  for (const n of readdirSync(dir)) {
    if (n === "node_modules" || n === ".next" || n === ".data") continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(n)) out.push(p);
  }
  return out;
};
const rel = (p: string) => relative(ROOT, p).split(sep).join("/");
const src = walk(join(ROOT, "src"));
const scripts = walk(join(ROOT, "scripts"));
const auditor = src.filter((f) => rel(f).startsWith("src/agents/website-auditor/") && !rel(f).includes("/fixtures/"));
const text = (f: string) => readFileSync(f, "utf8");
const matching = (files: string[], re: RegExp) => files.filter((f) => re.test(text(f))).map(rel);

describe("frontières de sécurité de l'auditeur", () => {
  it("n'ouvre le réseau privé qu'aux tests, aux sites fictifs et à la démonstration hors ligne", () => {
    const allowed = new Set([
      "src/agents/website-auditor/ssrf.ts", // définition de la politique
      "src/agents/website-auditor/safe-fetch.ts", // lecture de la politique
      "scripts/demo-auditor.ts", // démonstration hors ligne explicite
    ]);
    const offenders = matching([...src, ...scripts], /allowPrivateHosts\s*[:=]|fixture\s*:\s*\{/).filter((f) => !allowed.has(f) && !f.includes("/fixtures/"));
    expect(offenders).toEqual([]);
  });

  it("n'écrit jamais d'hôte privé dans la configuration de production (runners)", () => {
    expect(matching(src.filter((f) => rel(f).startsWith("src/runners/") || rel(f).startsWith("src/app/")), /allowPrivateHosts|FIXTURE_/)).toEqual([]);
  });

  it("n'importe Playwright que dans le module navigateur", () => {
    const offenders = matching([...src, ...scripts], /from\s+["']playwright(-core)?["']|require\(["']playwright/).filter((f) => f !== "src/agents/website-auditor/browser.ts" && f !== "src/agents/website-builder/browser.ts" && f !== "src/runners/chromium.ts"); // phase 6 : second module navigateur, borné par tests/builder-boundaries.test.ts ; lanceur unique de Chromium (types et chargement différé), sans aucun usage de page
    expect(offenders).toEqual([]);
  });

  it("le lanceur commun ne fait que lancer le navigateur : aucune page, aucune requête, aucun script", () => {
    const launcher = text(join(ROOT, "src/runners/chromium.ts"));
    expect(launcher).not.toMatch(/newPage\(|\.goto\(|page\.|evaluate\(|\.route\(/);
    expect(launcher).not.toMatch(/rejectUnauthorized|ignoreHTTPSErrors|--ignore-certificate-errors/);
    // les arguments qui désactivent des protections du navigateur n'apparaissent que dans la liste de ceux qu'on RETIRE du paquet serverless
    const lines = launcher.split("\n").filter((l) => /--disable-web-security|--allow-running-insecure-content|--disable-site-isolation-trials/.test(l));
    expect(lines.every((l) => l.includes("SERVERLESS_ARGS_REMOVED"))).toBe(true);
  });

  it("ne réactive jamais JavaScript dans le navigateur ni les service workers", () => {
    const browser = text(join(ROOT, "src/agents/website-auditor/browser.ts"));
    expect(browser).toMatch(/javaScriptEnabled:\s*false/);
    expect(browser).toMatch(/serviceWorkers:\s*"block"/);
    expect(browser).not.toMatch(/javaScriptEnabled:\s*true/);
    expect(browser).toMatch(/context\.route\("\*\*\/\*"/); // toutes les requêtes passent par l'interception
  });

  it("ne désactive jamais la vérification des certificats", () => {
    expect(matching([...src, ...scripts], /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED|ignoreHTTPSErrors\s*:\s*true|--ignore-certificate-errors/)).toEqual([]);
  });

  it("n'exécute aucun code dynamique ni sous-processus dans l'auditeur", () => {
    expect(matching(auditor, /(^|[^.\w])eval\s*\(|new Function\s*\(|child_process|vm\.runIn|(^|[^.\w])(spawn|exec|execFile)\s*\(/m)).toEqual([]);
  });

  it("n'émet aucune requête réseau en dehors du client sécurisé (sauf PageSpeed Insights, facultatif)", () => {
    const offenders = matching(auditor, /(^|[^.\w])fetch\s*\(|undici|node-fetch|axios|http\.get\(|https\.get\(/m).filter((f) => f !== "src/agents/website-auditor/safe-fetch.ts");
    // exception : le client « instantané local » définit une MÉTHODE nommée `fetch` (interface FetcherLike) mais ne lit que des fichiers ;
    // son absence de moyen réseau est imposée par tests/snapshot-boundaries.test.ts (imports, `fetch(` interdit hors définition)
    expect(offenders).toEqual(["src/agents/website-auditor/snapshot.ts"]);
    // seul safe-fetch.ts ouvre des connexions HTTP
    expect(matching(auditor, /from\s+["']node:https?["']/)).toEqual(["src/agents/website-auditor/safe-fetch.ts"]);
  });

  it("n'a besoin d'aucune clé d'infrastructure : l'auditeur ne référence aucun secret de production", () => {
    expect(matching(auditor, /VERCEL_|SUPABASE_ACCESS_TOKEN|SERVICE_ROLE|DATABASE_URL_(ADMIN|PRODUCTION)|STRIPE_/)).toEqual([]);
  });

  it("garde PageSpeed Insights désactivé sans configuration explicite", () => {
    const psi = text(join(ROOT, "src/agents/website-auditor/psi.ts"));
    expect(psi).toMatch(/if \(!env\.AUDITOR_PSI_ENABLED\) return null/);
    const env = text(join(ROOT, "src/core/env.ts"));
    expect(env).toMatch(/AUDITOR_PSI_ENABLED: z\.preprocess\(emptyToFalse, z\.boolean\(\)\)/); // faux par défaut
  });

  it("sert les captures sans jamais utiliser un chemin venant de l'URL", () => {
    const route = text(join(ROOT, "src/app/auditor/screenshot/[id]/[viewport]/route.ts"));
    expect(route).toMatch(/select screenshots from agency\.audits where id = \$1/);
    expect(route).toMatch(/viewport !== "mobile" && viewport !== "desktop"/);
    const store = text(join(ROOT, "src/agents/website-auditor/screenshots.ts"));
    expect(store).toMatch(/startsWith\(this\.root \+ sep\)/);
  });
});
