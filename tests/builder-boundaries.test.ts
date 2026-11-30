import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { definition } from "@/agents/website-builder/definition";
import { stepsForZones } from "@/core/jobs";

/**
 * Frontières de sécurité et règles commerciales du Website Builder, vérifiées sur le code source. Un échec signifie qu'une protection
 * (démonstration locale, validation humaine, aucun accès réseau ni infrastructure) a été affaiblie.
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
/** Code sans commentaires : les commentaires documentent justement ce qui est interdit. */
const src = (f: string) => text(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const matching = (files: string[], re: RegExp) => files.filter((f) => re.test(text(f))).map(rel);
const builder = walk(join(ROOT, "src/agents/website-builder"));
const ui = walk(join(ROOT, "src/app/builder"));
const gen = builder.filter((f) => rel(f).startsWith("src/agents/website-builder/render/"));
// validate.ts contient les MOTIFS de détection (chaînes de caractères) : il est contrôlé à part
const code = builder.filter((f) => !rel(f).endsWith("/validate.ts"));

describe("frontières du Website Builder", () => {
  it("n'émet aucune requête réseau : ni client HTTP, ni DNS ; seul le module navigateur ouvre un serveur LOCAL éphémère", () => {
    expect(matching([...builder, ...ui], /(^|[^.\w])fetch\s*\(\s*["'`]https?:|undici|node-fetch|axios|https\.(get|request)|from\s+["']node:https["']|import\s+(?!type)[^;]*from\s+["']node:net["']|net\.(connect|createConnection)|dns\/promises|SafeFetcher/m)).toEqual([]);
    expect(matching([...builder, ...ui], /from\s+["']node:http["']/)).toEqual(["src/agents/website-builder/browser.ts"]);
    expect(text(join(ROOT, "src/agents/website-builder/browser.ts"))).toMatch(/server\.listen\(0, "127\.0\.0\.1"/);
    expect(text(join(ROOT, "src/agents/website-builder/browser.ts"))).toMatch(/route\.abort\("blockedbyclient"\)/); // tout ce qui n'est pas le serveur local est refusé
  });

  it("n'importe Playwright que dans son module navigateur ; n'exécute aucun code dynamique ni sous-processus", () => {
    expect(matching([...builder, ...ui], /from\s+["']playwright(-core)?["']/)).toEqual(["src/agents/website-builder/browser.ts"]);
    expect(matching(builder, /(^|[^.\w])eval\s*\(|new Function\s*\(|child_process|vm\.runIn|(^|[^.\w])(spawn|exec|execFile)\s*\(|from\s+["']node:vm["']/m)).toEqual(["src/agents/website-builder/validate.ts"].filter(() => false));
    // le seul « code » exécuté dans la page est notre script de mesure fixe (JavaScript brut, sans donnée de prospect)
    const browser = text(join(ROOT, "src/agents/website-builder/browser.ts"));
    expect(browser).not.toMatch(/page\.evaluate\(\s*`/); // aucune interpolation dans un script évalué
    expect(browser).toMatch(/serviceWorkers: "block"/);
  });

  it("ne référence aucune clé d'infrastructure, de paiement ou de production, et n'écrit jamais de déploiement", () => {
    expect(matching([...builder, ...ui], /VERCEL_|SUPABASE_|SERVICE_ROLE|DATABASE_URL_(ADMIN|PRODUCTION)|STRIPE_|REGISTRAR_|GOOGLE_PLACES_API_KEY|buy_domain|create_project|agency\.payments|agency\.production_|agency\.clients|agency\.deals|enqueue_job\(\s*'provision'|['"]provision['"]/)).toEqual([]);
    expect(matching([...builder, ...ui], /agency\.deployments|insert into agency\.deployments/)).toEqual([]);
    expect(matching([...builder, ...ui], /api\.vercel\.com|supabase\.co|vercel\.app|\.vercel\.|namecheap|godaddy/i)).toEqual([]);
  });

  it("une démonstration reste locale : l'agent ne met en file AUCUNE suite (ni publication, ni message, ni production)", () => {
    const agent = src(join(ROOT, "src/agents/website-builder/agent.ts"));
    expect(agent).not.toMatch(/step:\s*"/);
    expect(agent).not.toMatch(/publish_demo|draft_outreach|prepare_package|provision/);
    expect(agent).toMatch(/return \{ kind: "done", next: \[\] \}/);
    const repo = src(join(ROOT, "src/agents/website-builder/repository.ts"));
    expect(repo).toMatch(/kind, template_version_id[\s\S]*'demo'/); // jamais de configuration « production »
    expect(repo).not.toMatch(/'production'/);
    expect(definition).toMatchObject({ id: "website-builder", zones: ["prospecting", "preparation"], consumes: ["build_demo"], status: "in_progress" });
    expect(stepsForZones(definition.zones)).toContain("build_demo");
  });

  it("la validation et le partage sont humains : `app_admin` n'apparaît que dans l'action d'avis, la version partageable exige la validation", () => {
    expect(matching(ui, /app_admin/)).toEqual(["src/app/builder/actions.ts"]);
    expect(matching([...builder, ...ui], /app_production/)).toEqual([]);
    const actions = text(join(ROOT, "src/app/builder/actions.ts"));
    expect((actions.match(/app_admin/g) ?? []).length).toBe(2); // l'import documenté + l'unique usage dans reviewBuild
    expect(actions).toMatch(/export async function reviewBuild[\s\S]*asRole\(db, "app_admin", \{ adminUserId \}\)/);
    const preview = text(join(ROOT, "src/app/builder/preview/[id]/[mode]/[[...path]]/route.ts"));
    expect(preview).toMatch(/mode === "share" && row\.review_status !== "validated"/);
    expect(preview).toMatch(/PREVIEW_HEADERS/);
    const shot = text(join(ROOT, "src/app/builder/screenshot/[id]/[mode]/[viewport]/route.ts"));
    expect(shot).toMatch(/mode === "share" && row\.review_status !== "validated"/);
    const sql = text(join(ROOT, "supabase/migrations/20261201000010_website_builder.sql"));
    expect(sql).toMatch(/Seul un humain peut déclarer une démonstration prête/);
    expect(sql).toMatch(/La validation d''une démonstration est un acte humain/);
    expect(sql).not.toMatch(/app_production/);
    expect(sql).not.toMatch(/grant [^;]*(delete)[^;]*to app_prospecting/);
  });

  it("le site généré ne contient aucun code ni ressource tiers : pas de police externe, d'importation, de requête ou de style en ligne", () => {
    const css = src(join(ROOT, "src/agents/website-builder/render/css.ts")).replace(/xmlns="[^"]*"/g, ""); // l'espace de noms SVG n'est pas une ressource chargée
    expect(css).not.toMatch(/@import|url\s*\(|https?:\/\//);
    const js = src(join(ROOT, "src/agents/website-builder/render/js.ts")).replace(/\/\/.*$/gm, "");
    expect(js).not.toMatch(/fetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|eval\s*\(|new Function|document\.write|import\s*\(|innerHTML/);
    const html = src(join(ROOT, "src/agents/website-builder/render/index.ts"));
    expect(html).not.toMatch(/style="|<script>|<iframe|<object|<embed|onclick=|onload=/);
    expect(html).not.toMatch(/innerHTML|dangerouslySetInnerHTML/);
    expect(matching(gen, /dangerouslySetInnerHTML|innerHTML/)).toEqual([]);
    // le seul domaine externe fabriqué est le lien WhatsApp (clic de l'utilisateur, jamais une ressource chargée)
    const urls = gen.flatMap((f) => [...src(f).replace(/xmlns="[^"]*"/g, "").matchAll(/https?:\/\/[a-z0-9.-]+/g)].map((m) => m[0]));
    expect(urls).toEqual(["https://wa.me"]);
    expect(html).toMatch(/noindex, nofollow, noarchive/);
  });

  it("l'interface n'expose aucun secret au navigateur et n'affiche jamais de HTML brut issu d'un dossier", () => {
    expect(matching(ui, /NEXT_PUBLIC_[A-Z_]*(KEY|TOKEN|SECRET)|dangerouslySetInnerHTML/)).toEqual([]);
    const detail = text(join(ROOT, "src/app/builder/[id]/page.tsx"));
    expect(detail).toMatch(/sandbox="allow-scripts"/);
    expect(detail).not.toMatch(/allow-same-origin|allow-top-navigation|allow-forms/);
  });

  it("n'utilise aucun fournisseur payant ni Google Places ; les variables de configuration sont locales", () => {
    expect(matching([...builder, ...ui], /google-places-provider|GooglePlacesProvider|google_places(?!.*(prospectSource|D-013))/i).filter((f) => !f.endsWith("planner.ts"))).toEqual([]);
    const env = text(join(ROOT, "src/core/env.ts"));
    for (const v of ["BUILDER_DEMO_TTL_DAYS", "BUILDER_BROWSER_ENABLED", "BUILDER_BROWSER_TIMEOUT_SECONDS"]) expect(env).toContain(v);
    expect(matching(builder, /_API_KEY|api_key|apikey/i)).toEqual([]);
  });
});
