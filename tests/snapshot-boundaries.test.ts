import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Frontières du MODE INSTANTANÉ LOCAL, vérifiées sur le code source : aucun accès réseau possible depuis ce mode,
 * aucun verrou de sécurité modifié, aucune donnée existante visée.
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
const src = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");
const prod = [...walk(join(ROOT, "src")), ...walk(join(ROOT, "scripts"))];
const matching = (files: string[], re: RegExp) => files.filter((f) => re.test(src(f))).map(rel).sort();
const SNAP = join(ROOT, "src/agents/website-auditor/snapshot.ts");
const SCRIPT = join(ROOT, "scripts/rfc-snapshot.ts");

describe("le client « instantané » n'a aucun moyen d'accéder au réseau", () => {
  it("n'importe que des modules de fichiers, de hachage et de décompression (ni net, http, https, tls, dns, dgram, child_process, undici)", () => {
    const imports = [...src(SNAP).matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]).sort();
    expect(imports).toEqual(["./safe-fetch", "node:crypto", "node:fs", "node:path", "node:zlib", "zod"]);
    expect(src(SNAP)).not.toMatch(/node:(net|http|https|http2|tls|dns|dgram|child_process|worker_threads|cluster)|undici|require\(/);
    expect(src(SNAP)).not.toMatch(/(^|[^.\w])fetch\s*\((?!\s*rawUrl)|XMLHttpRequest|WebSocket|EventSource|sendBeacon|navigator\./);
    // `./safe-fetch` n'est importé que pour des TYPES (aucun code du client réseau n'est chargé)
    expect(src(SNAP)).toMatch(/import type \{[^}]*\} from "\.\/safe-fetch"/);
  });

  it("le script du test n'utilise ni le client réseau sécurisé, ni le mode proxy, ni les variables de proxy, ni fetch", () => {
    const s = src(SCRIPT);
    expect(s).not.toMatch(/SafeFetcher|egress|ssrf|NetworkPolicy|HTTPS_PROXY|HTTP_PROXY|https?\.request|node:(net|http|https|tls|dns)|(^|[^.\w])fetch\s*\(/i);
    // seul le nom d'agent utilisateur est repris du client réseau : aucun de ses moyens de connexion
    expect([...s.matchAll(/import \{([^}]*)\} from "@\/agents\/website-auditor\/safe-fetch"/g)].map((m) => m[1]!.trim())).toEqual(["DEFAULT_USER_AGENT"]);
    expect(s).toMatch(/fetcherFactory: \(\) => \{ const f = new SnapshotFetcher\(/);
    expect(s).toMatch(/browser: new DisabledBrowserAnalyzer\(\)/);
    expect(s).toMatch(/AUDITOR_PSI_ENABLED: "false", AUDITOR_BROWSER_ENABLED: "false"/);
  });

  it("la preuve d'absence de réseau précède TOUT le reste : preuve → garde-fou → vérification → base de données → agents", () => {
    const s = src(SCRIPT);
    const run = s.slice(s.indexOf("async function run()"), s.indexOf("// ---------- rapport"));
    const order = ["proveNetworkIsolation()", "if (!proof.isolated)", "installNetworkGuard()", "verifySnapshot(ROOT)", "getDevDb(PATHS.db)", "buildProspectingHandlers(", "ensureProspect("].map((k) => run.indexOf(k));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(run).toMatch(/throw new Error\("Preuve d'absence de réseau ÉCHOUÉE/);
  });

  it("n'ouvre qu'UNE base : celle de .data/real-test/rfc-snapshot/db ; jamais dev-db ni .data/real-test/db", () => {
    const s = src(SCRIPT);
    expect([...s.matchAll(/getDevDb\(([^)]*)\)/g)].map((m) => m[1])).toEqual(["PATHS.db", "PATHS.db"]);
    expect(s).toMatch(/const PATHS = \{ db: join\(ROOT, "db"\)/);
    expect(s).toMatch(/join\(REAL_TEST, "db"\)/); // listée comme DONNÉE PROTÉGÉE
    expect(s).toMatch(/Isolation refusée/);
    expect(s).toMatch(/join\(REAL_TEST, "rfc-snapshot"\)/);
  });

  it("l'injection d'un client n'est utilisée que par le script de ce mode (jamais l'interface, les runners de production ou les agents)", () => {
    expect(matching(prod, /fetcherFactory/)).toEqual(["scripts/rfc-snapshot.ts", "src/runners/handlers.ts"]);
    expect(matching(prod, /SnapshotFetcher/)).toEqual(["scripts/rfc-snapshot.ts", "src/agents/website-auditor/snapshot.ts"]);
    expect(matching(prod.filter((f) => /^src\/app\//.test(rel(f))), /snapshot/i)).toEqual([]);
    expect(matching(prod, /installNetworkGuard|proveNetworkIsolation/)).toEqual(["scripts/rfc-snapshot.ts", "src/core/network-guard.ts"]);
  });
});

describe("aucun verrou de sécurité modifié", () => {
  const sha = (f: string) => createHash("sha256").update(readFileSync(join(ROOT, f))).digest("hex");
  it("ssrf.ts et egress-proxy.ts sont identiques à la version verrouillée (Phase 6, 8a4a823)", () => {
    expect(sha("src/agents/website-auditor/ssrf.ts")).toBe("39d7cfea17067f14ea239e539fa9f1377b4e235f094aae455e89900ee5b3cabf");
    expect(sha("src/agents/website-auditor/egress-proxy.ts")).toBe("e0a5fb08734447341c2797673beca2ab417eff2ff9c2e4fc3622391fa0ff543c");
  });
  it("le chemin direct de SafeFetcher est intact : DNS validé, adresses publiques, épinglage ; le mode proxy reste refusé", () => {
    const sf = src(join(ROOT, "src/agents/website-auditor/safe-fetch.ts"));
    expect(sf).toMatch(/addresses = await resolvePublicAddresses\(url, this\.resolver, this\.policy\)/);
    expect(sf).not.toMatch(/rejectUnauthorized:\s*false|NODE_TLS_REJECT_UNAUTHORIZED/);
    const rt = src(join(ROOT, "scripts/real-test.ts"));
    expect(rt).toMatch(/if \(!proof \|\| !proof\.proven\) throw new Error\("Mode proxy refusé/);
    const proofFile = join(ROOT, ".data/real-test/egress-check.json");
    if (existsSync(proofFile)) expect(JSON.parse(readFileSync(proofFile, "utf8")).proven).toBe(false);
  });
  it("le mode instantané n'active pas le mode proxy", () => {
    expect(matching(prod.filter((f) => /snapshot|network-guard/.test(rel(f))), /egressProxy|egress-proxy/)).toEqual([]);
  });
});
