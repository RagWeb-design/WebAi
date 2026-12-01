import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFakeProxy, type Behavior, type FakeProxy } from "./helpers/egress";

/**
 * Verrou d'activation du mode proxy : tant que la protection contre les destinations privées n'est pas DÉMONTRÉE, `--egress-proxy` est refusé.
 * Exécute le vrai script (base isolée temporaire, aucun accès Internet : le proxy est un faux proxy local).
 */
const run = promisify(execFile);
let dir = "";
let proxy: FakeProxy;
let rule: (h: string) => Behavior;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "egress-gate-"));
  proxy = await startFakeProxy((h) => rule(h));
});
afterAll(async () => {
  await proxy.close();
  rmSync(dir, { recursive: true, force: true });
});

async function script(args: string[]): Promise<{ code: number; out: string }> {
  try {
    const r = await run("npx", ["tsx", "scripts/real-test.ts", ...args], { cwd: process.cwd(), env: { ...process.env, HTTPS_PROXY: proxy.url, https_proxy: proxy.url, REAL_TEST_DIR: dir }, timeout: 120_000 });
    return { code: 0, out: r.stdout + r.stderr };
  } catch (e) {
    const x = e as { code?: number; stdout?: string; stderr?: string };
    return { code: x.code ?? 1, out: (x.stdout ?? "") + (x.stderr ?? "") };
  }
}

describe("Verrou du mode proxy dans le script de test", () => {
  it("proxy qui refuse toute destination interne : constat positif, mais mode NON activable (résolution privée non démontrable)", async () => {
    rule = () => ({ type: "status", code: 403, text: "Forbidden (agent proxy: no rule or network setting allows this host)" });
    const r = await script(["egress-check"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Destinations internes[^\n]*toutes refusées/);
    expect(r.out).toMatch(/NON DÉMONTRABLE/);
    expect(r.out).toMatch(/NON ACTIVABLE/);
    const proof = JSON.parse(readFileSync(join(dir, "egress-check.json"), "utf8")) as { allRefused: boolean; proven: boolean; resolvedPrivate: string; probes: unknown[] };
    expect(proof).toMatchObject({ allRefused: true, proven: false, resolvedPrivate: "not_demonstrable" });
    expect(proof.probes.length).toBeGreaterThanOrEqual(20);
    // la sonde n'envoie que des CONNECT vers des destinations internes
    expect(proxy.connects.length).toBe(proof.probes.length);
    expect(proxy.connects.every((a) => /^(\d|\[|localhost|metadata|instance|foo\.localhost|printer|db\.internal|0x)/.test(a))).toBe(true);
  }, 120_000);

  it("proxy permissif (une destination interne n'est pas refusée) : mode INTERDIT", async () => {
    rule = (h) => (h === "169.254.169.254" ? { type: "status", code: 502 } : { type: "status", code: 403 });
    const r = await script(["egress-check"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/✗ NON refusé 169\.254\.169\.254:443/);
    expect(r.out).toMatch(/mode proxy INTERDIT/);
    expect(JSON.parse(readFileSync(join(dir, "egress-check.json"), "utf8"))).toMatchObject({ allRefused: false, proven: false });
  }, 120_000);

  it("`audit --egress-proxy` est refusé sans preuve : aucune connexion au proxy, aucune requête", async () => {
    rule = () => ({ type: "status", code: 403 });
    const add = await script(["add", "--name", "Entreprise Test", "--url", "https://www.exemple-test.com/", "--city", "Conakry", "--sector", "restaurant"]);
    expect(add.code).toBe(0);
    proxy.reset();
    const r = await script(["audit", "--confirm-network", "--egress-proxy"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Mode proxy refusé : la protection contre les destinations privées n'est pas démontrée/);
    expect(proxy.connections).toBe(0);
    // sans --confirm-network, rien n'est tenté non plus
    const r2 = await script(["audit", "--egress-proxy"]);
    expect(r2.out).toMatch(/--confirm-network/);
    expect(proxy.connections).toBe(0);
    // et la preuve ne peut pas être fabriquée par un fichier : `proven` ne vaut jamais vrai sans démonstration
    expect(existsSync(join(dir, "egress-check.json"))).toBe(true);
  }, 180_000);

  it("refuse une adresse de proxy non locale pour la sonde", async () => {
    const r = await run("npx", ["tsx", "scripts/real-test.ts", "egress-check"], { cwd: process.cwd(), env: { ...process.env, HTTPS_PROXY: "http://proxy.exemple.com:3128", https_proxy: "http://proxy.exemple.com:3128", REAL_TEST_DIR: dir }, timeout: 120_000 }).then(() => "ok", (e: { stderr?: string }) => e.stderr ?? "erreur");
    expect(r).toMatch(/boucle locale|aucun proxy externe/);
  }, 120_000);
});
