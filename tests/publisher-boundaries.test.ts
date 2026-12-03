import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { loadProspectingEnv } from "@/core/env";
import { HOSTING_PROVIDERS, resolveHosting } from "@/agents/demo-publisher/hosting";
import { AGENTS } from "@/agents";

/**
 * Frontières du Demo Publisher vérifiées sur le code source : aucune infrastructure, aucun paiement, aucun réseau, aucun secret ; actes humains
 * réservés au tableau de bord ; hébergement distant désactivé par défaut et sans fournisseur.
 */
const ROOT = process.cwd();
const walk = (dir: string, out: string[] = []): string[] => {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(n)) out.push(p);
  }
  return out;
};
const rel = (p: string) => relative(ROOT, p).split(sep).join("/");
const src = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");
const PUB = walk(join(ROOT, "src/agents/demo-publisher"));
const UI = walk(join(ROOT, "src/app/publisher"));
const all = (files: string[]) => files.map((f) => ({ f: rel(f), s: src(f) }));

describe("le Demo Publisher n'a aucun moyen d'accès réseau, d'exécution ou d'infrastructure", () => {
  it("aucun module réseau, sous-processus ou navigateur ; pas de fetch ; aucun accès à l'environnement dans l'agent", () => {
    for (const { f, s } of all(PUB)) {
      expect(s, f).not.toMatch(/node:(net|http|https|http2|tls|dns|dgram|child_process|worker_threads|cluster)|undici|playwright|require\(/);
      expect(s, f).not.toMatch(/(^|[^.\w])fetch\s*\(|XMLHttpRequest|WebSocket|process\.env|eval\(|new Function/);
    }
  });

  it("aucune référence à un fournisseur d'infrastructure, à un paiement ou à une clé (les motifs de détection de secrets sont les seuls autorisés)", () => {
    for (const { f, s } of all(PUB.filter((p) => !p.endsWith("package.ts")))) expect(s, f).not.toMatch(/\b(vercel|supabase|stripe|netlify|cloudflare|aws|gcp)\b|DATABASE_URL|API_KEY|SERVICE_ROLE|apiKey|Bearer /i);
    // dans package.ts, ces noms n'apparaissent que comme motifs de DÉTECTION (expressions régulières)
    const pkg = src(join(ROOT, "src/agents/demo-publisher/package.ts"));
    const outside = pkg.replace(/const SECRET_PATTERNS[\s\S]*?\];/, "");
    expect(outside).not.toMatch(/\b(vercel|supabase|stripe|aws)\b|DATABASE_URL|SERVICE_ROLE/i);
  });

  it("n'écrit que dans ses propres tables (demo_*) ; jamais déploiements, paiements, messages, accords, versions ni configurations ; ne met aucune tâche en file", () => {
    for (const { f, s } of all([...PUB, ...UI.filter((u) => !u.endsWith("actions.ts"))])) {
      const writes = [...s.matchAll(/(insert\s+into|update|delete\s+from)\s+agency\.(\w+)/gi)].map((m) => m[2]);
      expect(writes.filter((t) => !t!.startsWith("demo_")), f).toEqual([]);
      expect(s, f).not.toMatch(/agency\.(deployments|payments|messages|deals)/);
    }
    // seule l'action d'interface met en file `publish_demo` (demande humaine) : l'agent, lui, n'enqueue rien et rend toujours `next: []`
    expect(PUB.filter((f) => /enqueue_job/.test(src(f))).map(rel)).toEqual([]);
    expect(src(join(ROOT, "src/agents/demo-publisher/agent.ts")).match(/next: \[[^\]]*\]/g)).toEqual(["next: []", "next: []"]);
    const act = src(join(ROOT, "src/app/publisher/actions.ts"));
    expect([...act.matchAll(/enqueue_job\('(\w+)'/g)].map((m) => m[1])).toEqual(["publish_demo"]);
    expect(act).not.toMatch(/agency\.(deployments|payments|messages|deals)/);
  });

  it("l'agent n'utilise ni l'identité d'un humain ni le rôle d'administration ; ni le ZIP ni la base ne sont lisibles hors liste fermée", () => {
    for (const { f, s } of all(PUB.filter((p) => !p.endsWith("repository.ts")))) expect(s, f).not.toMatch(/app_admin|app\.admin_user_id|adminUserId/);
    const repo = src(join(ROOT, "src/agents/demo-publisher/repository.ts"));
    // les actes humains sont confinés à la classe d'administration
    const adminPart = repo.slice(repo.indexOf("class PublisherAdminRepository"));
    for (const verb of ["grantShare", "revokeShare", "deactivatePublication", "deactivateDemo", "recordDownload"]) {
      expect(adminPart).toContain(`async ${verb}(`);
      expect(repo.slice(0, repo.indexOf("class PublisherAdminRepository"))).not.toContain(`async ${verb}(`);
    }
    expect(repo.slice(0, repo.indexOf("class PublisherAdminRepository"))).not.toMatch(/'human'/);
  });

  it("zip.ts n'importe que fs, zlib et path ; le paquet lit uniquement la version partageable", () => {
    const imports = [...src(join(ROOT, "src/agents/demo-publisher/zip.ts")).matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]).sort();
    expect(imports).toEqual(["node:fs", "node:path", "node:zlib"]);
    const pkg = src(join(ROOT, "src/agents/demo-publisher/package.ts"));
    expect(pkg).toMatch(/filter\(\(f\) => f\.mode === "share"\)/);
    expect(pkg).toMatch(/store\.read\(build\.previewKey, "share", f\.path\)/);
    expect(pkg).not.toMatch(/"review"/);
  });
});

describe("rôles et interface", () => {
  it("le rôle d'administration n'apparaît que dans l'action et la route de téléchargement ; la page lit avec les privilèges de la prospection", () => {
    const files = all(UI);
    expect(files.filter(({ s }) => /app_admin/.test(s)).map(({ f }) => f).sort()).toEqual(["src/app/publisher/[id]/export/[publicationId]/route.ts", "src/app/publisher/actions.ts"]);
    for (const { f, s } of files.filter(({ f }) => f.endsWith("page.tsx"))) {
      expect(s, f).toMatch(/app_prospecting/);
      expect(s, f).not.toMatch(/app_admin|NEXT_PUBLIC|dangerouslySetInnerHTML|process\.env\.[A-Z_]+_(KEY|TOKEN|SECRET)/);
    }
  });

  it("l'agent est enregistré, ne produit aucune suite, et le Publisher est le seul à consommer publish_demo", () => {
    const a = AGENTS.find((x) => x.id === "demo-publisher")!;
    expect(a).toMatchObject({ number: 5, status: "in_progress", consumes: ["publish_demo", "purge_demo"], produces: [] });
    expect(AGENTS.filter((x) => x.consumes.includes("publish_demo")).map((x) => x.id)).toEqual(["demo-publisher"]);
    const handlers = src(join(ROOT, "src/runners/handlers.ts"));
    expect(handlers).toMatch(/publish_demo: publisher/);
  });
});

describe("hébergement distant désactivé par défaut, sans fournisseur", () => {
  it("l'interrupteur est éteint par défaut ; le registre est vide et figé ; même allumé avec un nom de fournisseur, rien n'est résolu", () => {
    const env = loadProspectingEnv({});
    expect(env.PUBLISHER_HOSTING_ENABLED).toBe(false);
    expect(env.PUBLISHER_HOSTING_PROVIDER).toBeUndefined();
    expect(env.PUBLISHER_EXPORT_TTL_DAYS).toBe(14);
    expect(Object.keys(HOSTING_PROVIDERS)).toEqual([]);
    expect(Object.isFrozen(HOSTING_PROVIDERS)).toBe(true);
    expect(resolveHosting({ enabled: false, providerId: null }).provider).toBeNull();
    for (const id of ["vercel", "netlify", "cloudflare-pages", "shared_static"]) expect(resolveHosting({ enabled: true, providerId: id }).provider).toBeNull();
    expect(loadProspectingEnv({ PUBLISHER_HOSTING_ENABLED: "true", PUBLISHER_HOSTING_PROVIDER: "vercel" }).PUBLISHER_HOSTING_PROVIDER).toBe("vercel"); // la configuration est acceptée, mais aucun fournisseur n'existe
  });
});

describe("migration 11 : locale, sans extension ni droit de production", () => {
  const sql = readFileSync(join(ROOT, "supabase/migrations/20261201000011_demo_publisher.sql"), "utf8");
  it("porte l'avertissement « ne pas appliquer à distance », aucune extension, aucun droit pour la production, aucune table d'infrastructure", () => {
    expect(sql).toMatch(/NE PAS APPLIQUER À DISTANCE/);
    expect(sql).not.toMatch(/create extension|app_production|alter table agency\.(deployments|payments|messages|deals)/i);
    expect(sql).toMatch(/revoke all on agency\.demo_shares, agency\.demo_publications, agency\.demo_publication_events from public/);
    expect(sql).toMatch(/jamais renseigné pour un ZIP|check \(\(channel = 'hosted'\) = \(url is not null\)\)/);
  });
});
