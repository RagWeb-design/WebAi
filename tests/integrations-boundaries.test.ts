import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Frontières des services gratuits : pas de paiement, pas de clé dans le code, réseau seulement par le client injectable. */
const walk = (dir: string, out: string[] = []): string[] => {
  if (!existsSync(dir)) return out;
  for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) walk(p, out); else if (p.endsWith(".ts")) out.push(p); }
  return out;
};
const files = [...walk("src/integrations"), "src/agents/prospector/overpass-provider.ts", "src/agents/prospector/guarded-provider.ts", "src/workspace/email-sender.ts"];
const src = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("services gratuits : frontières", () => {
  it("aucun accès direct à process.env (la configuration est passée en paramètre)", () => {
    for (const f of files) expect(src(f), f).not.toMatch(/process\.env/);
  });
  it("le réseau ne passe que par le client injectable de http.ts", () => {
    for (const f of files.filter((f) => !f.endsWith("src/integrations/http.ts"))) expect(src(f), f).not.toMatch(/(^|[^.\w])fetch\s*\(|axios|undici|node:https?|XMLHttpRequest/);
  });
  it("aucune API de paiement, d'abonnement, de crédits ou de facturation", () => {
    for (const f of files) expect(src(f), f).not.toMatch(/stripe|paypal|checkout|subscription|billing|purchase|buy[_-]?credits|payment[_-]?method|credit[_-]?card/i);
  });
  it("seuls les services gratuits prévus sont contactés, en https", () => {
    const hosts = new Set<string>();
    for (const f of files) for (const m of src(f).matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) hosts.add(`${m[0].startsWith("https") ? "https" : "http"}://${m[1]}`);
    expect([...hosts].sort()).toEqual(["https://api.groq.com", "https://api.hunter.io", "https://api.resend.com", "https://overpass-api.de"]);
  });
  it("aucun modèle de langage n'est codé en dur (les catalogues changent) et aucune clé n'est écrite", () => {
    for (const f of files) { const s = src(f); expect(s, f).not.toMatch(/gsk_|re_[A-Za-z0-9]{16,}|llama-|gpt-oss|mixtral/i); }
  });
});
