import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { websiteProvider } from "@/agents/business-research/providers/website";
import { nextJobsFor } from "@/agents/website-auditor/auditor";
import { auditSubject } from "@/agents/website-auditor/audit-engine";
import { DisabledBrowserAnalyzer, PlaywrightAnalyzer } from "@/agents/website-auditor/browser";
import { DEFAULT_USER_AGENT, SafeFetcher } from "@/agents/website-auditor/safe-fetch";
import { LocalScreenshotStore } from "@/agents/website-auditor/screenshots";
import { ctxFor, subjectOf } from "./helpers/research";
import { makePki, startFakeProxy, startOrigin, type Behavior, type FakeProxy, type Origin, type TestPki } from "./helpers/egress";
import { subject } from "./helpers/capture";

let pki: TestPki;
let good: Origin;
let proxy: FakeProxy;
let mode: (h: string) => Behavior;
let shotDir = "";
beforeAll(async () => {
  pki = makePki();
  good = await startOrigin(pki.good);
  proxy = await startFakeProxy((h) => mode(h));
  shotDir = mkdtempSync(join(tmpdir(), "egress-shots-"));
}, 60_000);
afterAll(async () => {
  await proxy.close();
  await good.close();
  pki.cleanup();
  rmSync(shotDir, { recursive: true, force: true });
});
beforeEach(() => {
  proxy.reset();
  good.requests.length = 0;
  mode = (h) => (["allowed.test", "www.allowed.test"].includes(h) ? { type: "tunnel", port: good.port } : { type: "status", code: 403, text: "Forbidden (agent proxy: no rule or network setting allows this host)" });
});

const fetcher = (url = () => proxy.url) =>
  new SafeFetcher({
    userAgent: DEFAULT_USER_AGENT, minDelayMs: 0, timeoutMs: 6000,
    resolver: async () => { throw new Error("résolution locale interdite en mode proxy"); },
    policy: { egressProxy: { url: url(), allowedHosts: ["allowed.test", "www.allowed.test"], ca: pki.caPem } },
  });

describe("Auditor en mode proxy", () => {
  it("audite un site autorisé : accessible, HTTPS, limites explicites, aucun constat de certificat, aucun autre hôte contacté", async () => {
    const r = await auditSubject(subject({ websiteUrl: "https://allowed.test/" }), { fetcher: fetcher(), browser: new DisabledBrowserAnalyzer(), screenshotKey: "egress-1" });
    expect(r.detection).toMatchObject({ status: "reachable", https: true, httpStatus: 200 });
    expect(r.detection.tls).toMatchObject({ authorized: true, validTo: null });
    expect(r.technical["limitations"] as string[]).toEqual(expect.arrayContaining([expect.stringMatching(/Mode proxy : le certificat HTTPS du site n'est pas observable/)]));
    expect(r.findings.some((f) => f.id.startsWith("detection.ssl") || /certificat/i.test(f.title))).toBe(false);
    expect(r.technical["javascriptExecuted"]).toBe(false);
    // le site référence des ressources d'un autre domaine : refusées par la liste, jamais demandées au proxy
    const hosts = new Set(proxy.connects.map((a) => a.replace(/:\d+$/, "")));
    expect([...hosts].every((h) => h === "allowed.test" || h === "www.allowed.test")).toBe(true);
    expect(proxy.connects.some((a) => /evil/.test(a))).toBe(false);
  }, 60_000);

  it("refus du proxy (politique de sortie) : « analyse impossible depuis cet environnement », jamais un défaut du site, aucune suite", async () => {
    mode = () => ({ type: "status", code: 403, text: "Forbidden (agent proxy: no rule or network setting allows this host)" });
    const r = await auditSubject(subject({ websiteUrl: "https://allowed.test/" }), { fetcher: fetcher(), browser: new DisabledBrowserAnalyzer(), screenshotKey: "egress-2" });
    expect(r.classification).toBe("UNREACHABLE");
    expect(r.priority.level).toBe("low");
    expect(r.overall.score).toBeNull();
    expect(r.detection).toMatchObject({ status: "blocked_destination", errorKind: "blocked_destination", errorDetail: "egress_denied", transient: false });
    const f = r.findings.find((x) => x.id === "detection.egress_denied")!;
    expect(f).toMatchObject({ severity: "info", title: "Analyse impossible depuis cet environnement" });
    expect(f.evidence).toMatch(/n'a PAS été contacté et n'est pas jugé mauvais/);
    expect(r.findings.some((x) => /introuvable|hors service|injoignable|cassé/i.test(x.title))).toBe(false);
    expect(proxy.connects).toEqual(["allowed.test:443"]); // un refus n'est pas réessayé
    expect(nextJobsFor({ id: "a", businessId: "b", commercialPriority: r.priority.level })).toEqual([]); // pas de recherche déclenchée
  }, 60_000);

  it("proxy arrêté : erreur passagère de l'environnement (nouvelle tentative), jamais « domaine introuvable »", async () => {
    const r = await auditSubject(subject({ websiteUrl: "https://allowed.test/" }), { fetcher: fetcher(() => "http://127.0.0.1:1"), browser: new DisabledBrowserAnalyzer(), screenshotKey: "egress-3" });
    expect(r.detection).toMatchObject({ errorDetail: "egress_unavailable", transient: true });
    expect(r.findings.some((x) => x.id === "detection.egress_failed")).toBe(true);
    expect(r.findings.some((x) => x.id === "detection.dns_not_found")).toBe(false);
    expect(r.priority.level).toBe("low");
  }, 60_000);

  it("Chromium en mode proxy : toutes les requêtes passent par le client sécurisé ; les ressources d'un autre domaine sont bloquées", async () => {
    const analyzer = new PlaywrightAnalyzer({ store: new LocalScreenshotStore(shotDir), pageTimeoutMs: 15_000 });
    try {
      const f = fetcher();
      const out = await analyzer.analyze({ url: "https://allowed.test/", fetcher: f, screenshotKey: "egress-4", scriptUrls: [], timeoutMs: 40_000 });
      expect(out.ok).toBe(true);
      if (out.ok) expect(out.result.blockedRequests).toBeGreaterThan(0); // cdn.evil.test (image et feuille de style)
      expect(proxy.connects.every((a) => /^(www\.)?allowed\.test:443$/.test(a))).toBe(true);
      expect(proxy.connects.some((a) => /evil/.test(a))).toBe(false);
    } finally {
      await analyzer.close();
    }
  }, 90_000);
});

describe("Business Research en mode proxy", () => {
  it("lit le site autorisé (robots.txt d'abord), consigne la limite du mode proxy, aucun autre hôte", async () => {
    const out = await websiteProvider.run(ctxFor({ policy: {}, resolver: async () => [] } as never, subjectOf({ websiteUrl: "https://allowed.test/", name: "Site Autorisé" }), { fetcher: fetcher() }));
    expect(out.sources.some((s) => s.status === "ok")).toBe(true);
    expect(out.observations.length).toBeGreaterThan(0);
    expect(out.limitations.join(" ")).toMatch(/proxy de sortie \(liste d'hôtes fermée\)/);
    expect(proxy.connects[0]).toBe("allowed.test:443");
    expect(good.requests[0]!.url).toBe("/robots.txt"); // robots.txt avant toute page
    expect(proxy.connects.every((a) => /^(www\.)?allowed\.test:443$/.test(a))).toBe(true);
  }, 60_000);

  it("refus de la politique : aucune donnée, limite expliquée, pas de nouvelle tentative", async () => {
    mode = () => ({ type: "status", code: 403 });
    const out = await websiteProvider.run(ctxFor({ policy: {}, resolver: async () => [] } as never, subjectOf({ websiteUrl: "https://allowed.test/" }), { fetcher: fetcher() }));
    expect(out.observations).toEqual([]);
    expect(out.transient).toBeFalsy();
    expect(out.limitations.join(" ")).toMatch(/Destination refusée|injoignable|interdit/i);
    expect(proxy.connects).toEqual(["allowed.test:443"]);
  }, 60_000);
});
