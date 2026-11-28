import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Frontières de la séparation prospection / production, vérifiées sur le code source.
 * Un échec ici signifie qu'une règle financière de l'architecture a été contournée.
 */

const ROOT = process.cwd();

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next" || name === ".git" || name === ".data") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs|js|json|yml|yaml|sql)$/.test(name)) out.push(p);
  }
  return out;
}

/** `from "…"`, `import "…"`, `import("…")` et `require("…")` vers le dossier production. */
const IMPORT_PRODUCTION = /(?:from\s+|import\s*\(?\s*|require\(\s*)["'](?:@\/production|(?:\.\.?\/)+production)(?:\/[^"']*)?["']/;

const rel = (p: string) => relative(ROOT, p).split(sep).join("/");
const sourceFiles = [...walk(join(ROOT, "src")), ...walk(join(ROOT, "scripts"))];

describe("frontières production", () => {
  it("n'importe src/production que depuis le runner de production", () => {
    const offenders = sourceFiles
      .filter((f) => !rel(f).startsWith("src/production/") && rel(f) !== "src/runners/production.ts")
      .filter((f) => IMPORT_PRODUCTION.test(readFileSync(f, "utf8")))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("n'écrit aucun nom de secret d'infrastructure en dehors de la garde d'environnement", () => {
    const allowed = new Set(["src/core/env.ts", "src/runners/production.ts"]);
    const offenders = sourceFiles
      .filter((f) => !allowed.has(rel(f)) && !rel(f).startsWith("src/production/"))
      .filter((f) => /\b(VERCEL_(API_)?TOKEN|SUPABASE_ACCESS_TOKEN|SUPABASE_MANAGEMENT_TOKEN)\b/.test(readFileSync(f, "utf8")))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("n'inclut aucune clé ou jeton réel dans le dépôt", () => {
    const patterns = [/sk-[A-Za-z0-9]{20,}/, /sbp_[A-Za-z0-9]{20,}/, /ghp_[A-Za-z0-9]{20,}/, /eyJ[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{30,}/];
    const offenders = sourceFiles
      .filter((f) => patterns.some((re) => re.test(readFileSync(f, "utf8"))))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("ignore bien les fichiers d'environnement dans git", () => {
    const gi = readFileSync(join(ROOT, ".gitignore"), "utf8");
    expect(gi).toMatch(/^\.env$/m);
    expect(gi).toMatch(/^\.env\.\*$/m);
    expect(gi).toMatch(/^!\.env\.example$/m);
  });
});
