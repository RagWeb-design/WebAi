import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Frontières du mode « sortie par proxy » (optionnel, désactivé par défaut), vérifiées sur le code source.
 * Un échec signifie qu'une protection SSRF/DNS a été affaiblie ou que le mode proxy a fuité hors de son périmètre.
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
const text = (f: string) => readFileSync(f, "utf8");
const src = (f: string) => text(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const prod = [...walk(join(ROOT, "src")), ...walk(join(ROOT, "scripts"))];
const matching = (files: string[], re: RegExp) => files.filter((f) => re.test(src(f))).map(rel);

describe("frontières du mode proxy", () => {
  it("n'est référencé que par son transport, la politique réseau, le client sécurisé et le script de test", () => {
    expect(matching(prod, /egressProxy|egress-proxy|EgressProxyConfig/).sort()).toEqual([
      "scripts/real-test.ts", "src/agents/website-auditor/egress-proxy.ts", "src/agents/website-auditor/safe-fetch.ts", "src/agents/website-auditor/ssrf.ts",
    ]);
  });

  it("n'est jamais activé par les runners, l'interface, les agents ou la configuration d'environnement", () => {
    const sensitive = prod.filter((f) => /^src\/(runners|app|core|db)\//.test(rel(f)) || /^src\/agents\/(?!website-auditor\/)/.test(rel(f)));
    expect(matching(sensitive, /egress|HTTPS_PROXY|https_proxy|HTTP_PROXY|NODE_USE_ENV_PROXY|global-agent|proxy-agent/i)).toEqual([]);
    // les variables du proxy de l'environnement ne sont lues que par le script de test, jamais par le client réseau
    expect(matching(prod, /process\.env\.(HTTPS_PROXY|https_proxy|HTTP_PROXY)/)).toEqual(["scripts/real-test.ts"]);
    expect(matching(prod.filter((f) => rel(f) !== "scripts/real-test.ts"), /EGRESS|egress.*process\.env|process\.env.*egress/)).toEqual([]);
  });

  it("le transport proxy n'importe que node:net, node:tls et la politique : ni DNS, ni client HTTP, ni fetch", () => {
    const f = join(ROOT, "src/agents/website-auditor/egress-proxy.ts");
    const imports = [...src(f).matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]).sort();
    expect(imports).toEqual(["./ssrf", "node:net", "node:tls"]);
    expect(src(f)).not.toMatch(/dns|https?\.request|(^|[^.\w])fetch\s*\(|lookup\s*\(|resolve4|resolve6/);
  });

  it("la vérification TLS n'est jamais désactivée, le proxy doit être en boucle locale, aucune authentification de proxy", () => {
    const f = src(join(ROOT, "src/agents/website-auditor/egress-proxy.ts"));
    expect(f).toMatch(/rejectUnauthorized: true/);
    expect(f).not.toMatch(/rejectUnauthorized:\s*false|NODE_TLS_REJECT_UNAUTHORIZED|checkServerIdentity|Proxy-Authorization/i);
    expect(f).toMatch(/const LOOPBACK = new Set\(\["127\.0\.0\.1", "localhost", "\[::1\]"\]\)/);
    expect(f).toMatch(/aucun proxy externe/);
    expect(f).toMatch(/if \(!t\.authorized\)/);
    const sf = src(join(ROOT, "src/agents/website-auditor/safe-fetch.ts"));
    expect(sf).not.toMatch(/rejectUnauthorized:\s*false|NODE_TLS_REJECT_UNAUTHORIZED/);
  });

  it("le chemin direct est intact : validation DNS, adresses publiques, épinglage, certificat vérifié", () => {
    const sf = src(join(ROOT, "src/agents/website-auditor/safe-fetch.ts"));
    expect(sf).toMatch(/addresses = await resolvePublicAddresses\(url, this\.resolver, this\.policy\)/);
    expect(sf).toMatch(/else await resolvePublicAddresses\(url, this\.resolver, this\.policy\)/);
    expect(sf).toMatch(/lookup: pinned, agent: false/);
    expect(sf).toMatch(/rejectUnauthorized: true, servername: url\.hostname/);
    // la liste d'hôtes est vérifiée AVANT le contact avec le proxy (dans once() et checkDestination())
    expect((sf.match(/assertHostAllowed\(url, this\.egress\)/g) ?? []).length).toBe(2);
    expect(sf).toMatch(/validateUrlShape\(rawUrl, this\.policy\)/);
    // pas de nouvelle tentative automatique après un refus du proxy
    expect(src(join(ROOT, "src/agents/website-auditor/egress-proxy.ts"))).not.toMatch(/retry|retries|setTimeout\([^)]*connect\(/i);
  });

  it("aucune liste d'hôtes n'est inscrite dans le code de production : seul le script de test la dérive de l'URL du prospect", () => {
    expect(matching(prod.filter((f) => rel(f) !== "scripts/real-test.ts"), /allowedHosts\s*[:=]\s*\[\s*["'`]/)).toEqual([]);
    // dans le script, la seule liste littérale est le nom factice servant à valider l'adresse du proxy (jamais utilisée pour contacter un site)
    expect([...src(join(ROOT, "scripts/real-test.ts")).matchAll(/allowedHosts:\s*\[\s*"([^"]+)"/g)].map((m) => m[1])).toEqual(["www.example.com"]);
    // seule exception : la liste blanche d'IMPORT du mode instantané local (scripts/rfc-snapshot.ts) — un domaine autorisé pour des fichiers, jamais
    // pour une connexion : ce script n'a aucun moyen d'accès réseau (voir tests/snapshot-boundaries.test.ts)
    expect(matching(prod, /ratomafriedchicken/i)).toEqual(["scripts/rfc-snapshot.ts"]);
    expect([...src(join(ROOT, "scripts/rfc-snapshot.ts")).matchAll(/.*ratomafriedchicken.*/gi)].map((m) => m[0].trim())).toEqual([
      'const ORIGIN = REHEARSAL ? (process.env["RFC_SNAPSHOT_REHEARSAL_ORIGIN"] ?? "") : "https://www.ratomafriedchicken.com";',
      'const PROSPECT = REHEARSAL ? { name: "Chez Fictif (répétition)", city: "Conakry", sector: "restaurant" } as const : { name: "Ratoma Fried Chicken", city: "Conakry", sector: "restaurant" } as const;',
    ].filter((l) => /ratomafriedchicken/i.test(l)));
    const script = src(join(ROOT, "scripts/real-test.ts"));
    expect(script).toMatch(/const allowedHosts = \[\.\.\.new Set\(\[apex, `www\.\$\{apex\}`\]\)\]/);
    expect(script).toMatch(/if \(!proof \|\| !proof\.proven\) throw new Error\("Mode proxy refusé/);
  });

  it("le mode proxy ne contourne pas la protection SSRF : les contrôles de forme restent exécutés avant la liste", () => {
    const sf = src(join(ROOT, "src/agents/website-auditor/safe-fetch.ts"));
    const once = sf.slice(sf.indexOf("private async once("), sf.indexOf("private async sendViaProxy"));
    expect(once.indexOf("validateUrlShape(rawUrl, this.policy)")).toBeGreaterThan(-1);
    expect(once.indexOf("validateUrlShape(rawUrl, this.policy)")).toBeLessThan(once.indexOf("assertHostAllowed(url, this.egress)"));
    expect(once.indexOf("assertHostAllowed(url, this.egress)")).toBeLessThan(once.indexOf("this.sendViaProxy("));
  });
});
