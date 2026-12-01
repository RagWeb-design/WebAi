import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { InvalidEgressConfigError, normalizeEgress } from "@/agents/website-auditor/egress-proxy";
import { DEFAULT_USER_AGENT, SafeFetcher, type FetchResult } from "@/agents/website-auditor/safe-fetch";
import type { EgressProxyConfig } from "@/agents/website-auditor/ssrf";
import { makePki, startFakeProxy, startOrigin, type Behavior, type FakeProxy, type Origin, type TestPki } from "./helpers/egress";

let pki: TestPki;
let good: Origin;
let bad: Origin;
let proxy: FakeProxy;
let resolverCalls: string[];
let mode: (host: string) => Behavior;

beforeAll(async () => {
  pki = makePki();
  good = await startOrigin(pki.good);
  bad = await startOrigin(pki.untrusted);
  proxy = await startFakeProxy((h) => mode(h));
}, 60_000);
afterAll(async () => {
  await proxy.close();
  await good.close();
  await bad.close();
  pki.cleanup();
});
beforeEach(async () => {
  await idle();
  resolverCalls = [];
  proxy.reset();
  good.requests.length = 0;
  good.stats.maxInFlight = 0;
  mode = defaultMode;
});

/** Attend que le faux proxy ait constaté la fermeture de tous les tunnels (la fermeture TCP est asynchrone). */
async function idle(): Promise<void> {
  for (let i = 0; i < 60 && proxy.open > 0; i++) await new Promise((r) => setTimeout(r, 25));
}

const defaultMode = (host: string): Behavior =>
  ["allowed.test", "www.allowed.test", "mismatch.test"].includes(host) ? { type: "tunnel", port: good.port } : host === "untrusted.test" ? { type: "tunnel", port: bad.port } : { type: "status", code: 403, text: "Forbidden (agent proxy: no rule or network setting allows this host)" };

const ALLOWED = ["allowed.test", "www.allowed.test"];
const fetcher = (over: Partial<EgressProxyConfig> = {}, extra: Partial<ConstructorParameters<typeof SafeFetcher>[0]> = {}) =>
  new SafeFetcher({
    userAgent: DEFAULT_USER_AGENT, minDelayMs: 0, timeoutMs: 5000, maxBytes: 200_000,
    resolver: async (h) => { resolverCalls.push(h); throw new Error("la résolution locale ne doit JAMAIS être appelée en mode proxy"); },
    policy: { egressProxy: { url: proxy.url, allowedHosts: ALLOWED, ca: pki.caPem, ...over } }, ...extra,
  });
const get = (f: SafeFetcher, url: string, o = {}) => f.fetch(url, { pace: false, ...o });
const fail = (r: FetchResult) => { if (r.ok) throw new Error(`succès inattendu : ${r.status}`); return r; };

describe("Mode proxy : configuration (boucle locale, liste d'hôtes exacts, jamais d'adresse IP)", () => {
  const cfg = (over: Partial<EgressProxyConfig>): EgressProxyConfig => ({ url: "http://127.0.0.1:35171", allowedHosts: ["www.ratomafriedchicken.com", "ratomafriedchicken.com"], ...over });

  it("accepte un proxy en boucle locale et normalise les hôtes", () => {
    for (const url of ["http://127.0.0.1:35171", "http://localhost:8080", "http://[::1]:3128"]) expect(() => normalizeEgress(cfg({ url }))).not.toThrow();
    const e = normalizeEgress(cfg({ allowedHosts: ["WWW.Exemple.COM.", "exemple.com"], maxConcurrent: 99 }));
    expect([...e.allowed].sort()).toEqual(["exemple.com", "www.exemple.com"]);
    expect(e.maxConcurrent).toBe(8);
  });

  it("refuse tout proxy externe, chiffré, avec identifiants, chemin ou port invalide", () => {
    for (const url of ["http://proxy.exemple.com:3128", "http://10.0.0.5:3128", "http://192.168.1.2:3128", "http://8.8.8.8:3128", "https://127.0.0.1:35171", "http://user:pw@127.0.0.1:35171", "http://127.0.0.1:35171/chemin", "http://127.0.0.1", "http://127.0.0.1:99999", "socks5://127.0.0.1:1080", "pas-une-url", "http://127.0.0.1.evil.test:35171", "http://0.0.0.0:35171", "http://[::ffff:8.8.8.8]:35171"]) {
      expect(() => normalizeEgress(cfg({ url })), url).toThrow(InvalidEgressConfigError);
    }
  });

  it("refuse une liste d'hôtes vide, trop longue, avec joker, adresse IP, port, chemin ou identifiants", () => {
    expect(() => normalizeEgress(cfg({ allowedHosts: [] }))).toThrow(/vide/);
    expect(() => normalizeEgress(cfg({ allowedHosts: Array.from({ length: 9 }, (_, i) => `h${i}.exemple.com`) }))).toThrow(/Trop/);
    for (const h of ["*.exemple.com", "*", "exemple.com:443", "exemple.com/chemin", "user@exemple.com", "8.8.8.8", "127.0.0.1", "[::1]", "::1", "localhost", "exemple", "", " ", "exemple..com", "-exemple.com", "exe mple.com", "https://exemple.com"]) {
      expect(() => normalizeEgress(cfg({ allowedHosts: [h] })), JSON.stringify(h)).toThrow(InvalidEgressConfigError);
    }
  });

  it("ne se combine jamais avec les exceptions de test (hôtes privés, transport fictif)", () => {
    const p = { url: proxy.url, allowedHosts: ALLOWED };
    expect(() => new SafeFetcher({ userAgent: "t", policy: { egressProxy: p, allowPrivateHosts: ["a.test"] } })).toThrow(/incompatible/);
    expect(() => new SafeFetcher({ userAgent: "t", policy: { egressProxy: p, fixture: { port: 1 } } })).toThrow(/incompatible/);
  });
});

describe("Mode proxy : refus AVANT tout contact avec le proxy (le proxy ne voit aucune connexion)", () => {
  const refused = [
    "https://autre.test/", "https://sub.allowed.test/", "https://allowed.test.evil.test/", "https://evil.test/allowed.test", "https://allowed.test@evil.test/",
    "https://user:pw@allowed.test/", "https://allowed.test:8443/", "https://allowed.test:80/", "http://allowed.test/", "http://allowed.test:443/",
    "https://8.8.8.8/", "https://[2001:4860:4860::8888]/", "https://10.0.0.1/", "https://127.0.0.1/", "https://169.254.169.254/latest/meta-data/", "https://2130706433/", "https://0x7f000001/", "https://[::1]/", "https://[::ffff:127.0.0.1]/",
    "https://localhost/", "https://metadata.google.internal/", "https://foo.internal/", "https://printer.local/", "https://аllowed.test/", "https://allowed.test.evil.test./",
    "ftp://allowed.test/", "javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "pas-une-url", `https://allowed.test/${"a".repeat(2100)}`,
  ];

  it.each(refused)("refuse %s", async (url) => {
    const f = fetcher();
    const r = fail(await get(f, url.length > 120 ? url : url));
    expect(["blocked_destination", "invalid_url"], url.slice(0, 60)).toContain(r.kind);
    expect(proxy.connections, "le proxy ne doit pas être contacté").toBe(0);
    expect(proxy.connects).toEqual([]);
    expect(resolverCalls).toEqual([]);
    expect(await f.checkDestination(url)).toMatchObject({ ok: false });
  });

  it("autorise exactement les hôtes de la liste (casse ignorée, point final ignoré), rien d'autre", async () => {
    const f = fetcher();
    for (const u of ["https://allowed.test/", "https://ALLOWED.TEST/", "https://www.allowed.test/", "https://allowed.test./"]) expect(await f.checkDestination(u), u).toEqual({ ok: true });
    expect(await f.checkDestination("https://allowed.test.evil.test/")).toMatchObject({ ok: false, reason: "egress_host_not_allowed" });
    expect(resolverCalls).toEqual([]); // aucune résolution locale
    expect(proxy.connections).toBe(0); // checkDestination ne contacte jamais le proxy
  });
});

describe("Mode proxy : lecture d'un site autorisé", () => {
  it("lit la page par un tunnel CONNECT, TLS vérifié, sans résolution locale ; certificat du site non observable", async () => {
    const f = fetcher();
    const r = await get(f, "https://allowed.test/");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r).toMatchObject({ status: 200, egress: "proxy" });
    expect(r.body.toString()).toMatch(/Site autorisé/);
    expect(r.tls).toMatchObject({ authorized: true, validTo: null }); // la date du certificat du proxy n'est pas celle du site
    expect(proxy.connects).toEqual(["allowed.test:443"]);
    expect(resolverCalls).toEqual([]);
    await idle();
    expect(proxy.open).toBe(0); // tunnel fermé après la réponse
  });

  it("n'envoie au site que des en-têtes ordinaires (aucun en-tête de proxy ni d'authentification) et le bon Host", async () => {
    const r = await get(fetcher(), "https://allowed.test/headers");
    if (!r.ok) throw new Error("échec");
    const h = JSON.parse(r.body.toString()) as Record<string, string>;
    expect(h["host"]).toBe("allowed.test");
    expect(h["user-agent"]).toBe(DEFAULT_USER_AGENT);
    expect(h["connection"]).toBe("close");
    for (const k of Object.keys(h)) expect(k).not.toMatch(/^proxy-|authorization|cookie/i);
  });

  it("suit une redirection vers une autre entrée de la liste, revalide chaque saut", async () => {
    const r = await get(fetcher(), "https://allowed.test/redirect-www");
    expect(r).toMatchObject({ ok: true, finalUrl: "https://www.allowed.test/", chain: [{ url: "https://allowed.test/redirect-www", status: 302 }] });
    expect(proxy.connects).toEqual(["allowed.test:443", "www.allowed.test:443"]);
  });

  it("refuse les redirections vers un hôte non listé, une adresse privée, les métadonnées, du HTTP clair ; ne les suit pas", async () => {
    for (const [path, detail] of [["/redirect-other", "egress_host_not_allowed"], ["/redirect-private", "blocked_host"], ["/redirect-metadata", "blocked_host"], ["/redirect-http", "blocked_scheme"]] as const) {
      proxy.connects.length = 0;
      const r = fail(await get(fetcher(), `https://allowed.test${path}`));
      expect(r.kind, path).toBe("blocked_destination");
      expect(r.chain.length, path).toBe(1);
      expect(proxy.connects, `${path} : un seul CONNECT (le saut refusé n'est jamais contacté)`).toEqual(["allowed.test:443"]);
      expect(r.detail ?? "").toMatch(/egress_host_not_allowed|blocked_address|blocked_host|blocked_scheme/);
      void detail;
    }
    expect(fail(await get(fetcher(), "https://allowed.test/redirect-loop")).kind).toBe("too_many_redirects");
  });
});

describe("Mode proxy : réponses hostiles ou défaillantes du proxy", () => {
  const cases: [string, Behavior, string, string][] = [
    ["403 (politique de sortie)", { type: "status", code: 403 }, "blocked_destination", "egress_denied"],
    ["407", { type: "status", code: 407 }, "blocked_destination", "egress_denied"],
    ["429", { type: "status", code: 429 }, "network_error", "egress_busy"],
    ["503", { type: "status", code: 503 }, "network_error", "egress_busy"],
    ["502", { type: "status", code: 502 }, "network_error", "egress_upstream_502"],
    ["504", { type: "status", code: 504 }, "timeout", "egress_upstream_504"],
    ["500", { type: "status", code: 500 }, "network_error", "egress_protocol"],
    ["301", { type: "status", code: 301 }, "network_error", "egress_protocol"],
    ["réponse illisible", { type: "garbage" }, "network_error", "egress_protocol"],
    ["connexion fermée", { type: "close" }, "network_error", "egress_protocol"],
    ["en-têtes démesurés", { type: "bigheaders" }, "network_error", "egress_protocol"],
    ["données avant TLS", { type: "leak", port: 1 }, "network_error", "egress_protocol"],
  ];
  it.each(cases)("%s", async (_n, behavior, kind, detail) => {
    mode = () => (behavior.type === "leak" ? { type: "leak", port: good.port } : behavior);
    const r = fail(await get(fetcher(), "https://allowed.test/"));
    expect(r).toMatchObject({ kind, detail });
    expect(proxy.connects, "aucune nouvelle tentative après un refus ou une erreur").toEqual(["allowed.test:443"]);
  });

  it("un refus de la politique n'est JAMAIS réessayé ni contourné (un seul CONNECT, aucun autre chemin)", async () => {
    mode = () => ({ type: "status", code: 403 });
    const f = fetcher();
    for (let i = 0; i < 3; i++) fail(await get(f, "https://allowed.test/"));
    expect(proxy.connects).toEqual(["allowed.test:443", "allowed.test:443", "allowed.test:443"]); // une demande par appel, jamais de variante (IP, autre port, http)
    expect(resolverCalls).toEqual([]);
  });

  it("proxy arrêté : « proxy indisponible » (jamais « domaine introuvable »)", async () => {
    const r = fail(await get(fetcher({ url: "http://127.0.0.1:1" }), "https://allowed.test/"));
    expect(r).toMatchObject({ kind: "network_error", detail: "egress_unavailable" });
    expect(r.kind).not.toBe("dns_not_found");
  });

  it("proxy muet : délai respecté, classé « délai », jamais « site hors service »", async () => {
    mode = () => ({ type: "hang" });
    const t0 = Date.now();
    const r = fail(await get(fetcher(), "https://allowed.test/", { timeoutMs: 600 }));
    expect(r).toMatchObject({ kind: "timeout", detail: "egress_timeout" });
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it("le délai total couvre le tunnel ET la réponse", async () => {
    mode = (h) => (h === "allowed.test" ? { type: "tunnel", port: good.port, delayMs: 700 } : { type: "status", code: 403 });
    const r = fail(await get(fetcher(), "https://allowed.test/slow", { timeoutMs: 1000 }));
    expect(r.kind).toBe("timeout");
  });
});

describe("Mode proxy : TLS de bout en bout (rien n'est contourné)", () => {
  it("refuse un certificat qui ne correspond pas au nom d'hôte", async () => {
    const r = fail(await get(fetcher({ allowedHosts: [...ALLOWED, "mismatch.test"] }), "https://mismatch.test/"));
    expect(r.kind).toBe("ssl_error");
  });

  it("refuse un certificat d'une autorité inconnue", async () => {
    const r = fail(await get(fetcher({ allowedHosts: [...ALLOWED, "untrusted.test"] }), "https://untrusted.test/"));
    expect(r.kind).toBe("ssl_error");
  });

  it("sans l'autorité de confiance, même le site valide est refusé : la vérification n'est jamais désactivée", async () => {
    const r = fail(await get(fetcher({ ca: undefined as never }), "https://allowed.test/"));
    expect(r.kind).toBe("ssl_error");
  });
});

describe("Mode proxy : limites de ressources", () => {
  it("tronque une réponse trop volumineuse et borne une bombe de décompression", async () => {
    const f = fetcher();
    const big = await get(f, "https://allowed.test/big");
    expect(big).toMatchObject({ ok: true, truncated: true });
    if (big.ok) expect(big.body.length).toBeLessThanOrEqual(200_000);
    const bomb = await get(f, "https://allowed.test/bomb");
    expect(bomb).toMatchObject({ ok: true, truncated: true });
    if (bomb.ok) expect(bomb.body.length).toBeLessThanOrEqual(200_000);
    await idle();
    expect(proxy.open).toBe(0);
  });

  it("délai de la réponse : un site lent est interrompu", async () => {
    const r = fail(await get(fetcher(), "https://allowed.test/slow", { timeoutMs: 600 }));
    expect(r.kind).toBe("timeout");
  });

  it("plafonne les requêtes simultanées (ici 3) et ferme chaque tunnel", async () => {
    const f = fetcher({ maxConcurrent: 3 });
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => get(f, `https://allowed.test/wait?n=${i}`)));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(proxy.connects).toHaveLength(12);
    expect(good.stats.maxInFlight).toBeLessThanOrEqual(3);
    expect(good.stats.maxInFlight).toBeGreaterThanOrEqual(2); // la concurrence est réellement utilisée
    await idle();
    expect(proxy.open).toBe(0);
  });

  it("applique la politesse (pause entre deux requêtes) comme en mode direct", async () => {
    const f = new SafeFetcher({ userAgent: DEFAULT_USER_AGENT, minDelayMs: 250, timeoutMs: 5000, policy: { egressProxy: { url: proxy.url, allowedHosts: ALLOWED, ca: pki.caPem } } });
    const t0 = Date.now();
    await f.fetch("https://allowed.test/");
    await f.fetch("https://allowed.test/contact");
    await f.fetch("https://allowed.test/");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(480);
    expect(f.requestCount).toBe(3);
  });
});

describe("Mode normal : inchangé (DNS local, validation des adresses, épinglage)", () => {
  it("sans configuration de proxy : la résolution locale est utilisée et validée, le proxy n'est jamais contacté", async () => {
    const calls: string[] = [];
    const f = new SafeFetcher({ userAgent: DEFAULT_USER_AGENT, minDelayMs: 0, timeoutMs: 3000, resolver: async (h) => { calls.push(h); return ["10.0.0.7"]; } });
    expect(await f.checkDestination("https://allowed.test/")).toMatchObject({ ok: false, reason: "blocked_address" }); // résolu vers une adresse privée : refusé
    const r = fail(await f.fetch("https://allowed.test/"));
    expect(r.kind).toBe("blocked_destination");
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(proxy.connections).toBe(0);
    // la liste du mode proxy ne s'applique pas : un hôte quelconque va jusqu'à la résolution (puis est refusé s'il est privé)
    expect(fail(await f.fetch("https://nimporte.test/")).detail).toBe("blocked_address");
    // une adresse littérale reste refusée comme avant
    expect(fail(await f.fetch("https://169.254.169.254/")).kind).toBe("blocked_destination");
  });

  it("la variable HTTPS_PROXY de l'environnement n'active jamais le mode proxy", async () => {
    const saved = process.env.HTTPS_PROXY;
    process.env.HTTPS_PROXY = proxy.url;
    try {
      const calls: string[] = [];
      const f = new SafeFetcher({ userAgent: DEFAULT_USER_AGENT, minDelayMs: 0, timeoutMs: 3000, resolver: async (h) => { calls.push(h); return ["10.0.0.7"]; } });
      fail(await f.fetch("https://allowed.test/"));
      expect(calls).toEqual(["allowed.test"]);
      expect(proxy.connections).toBe(0);
    } finally {
      if (saved === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = saved;
    }
  });
});
