import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { directoryProvider, FixtureDirectoryClient } from "@/agents/business-research/providers/directory";
import { internalProvider } from "@/agents/business-research/providers/internal";
import { planProviders } from "@/agents/business-research/providers/registry";
import { websiteProvider } from "@/agents/business-research/providers/website";
import { mergeObservations } from "@/agents/business-research/reliability";
import { runProvider, startFixtureServer, subjectOf, type FixtureServer } from "./helpers/research";

let fx: FixtureServer;
beforeAll(async () => { fx = await startFixtureServer(); });
afterAll(async () => { await fx.close(); });

const site = (host: string) => `https://${host}.fixture.test/`;
const values = (out: { observations: { key: string; value: string | null }[] }, key: string) => out.observations.filter((o) => o.key === key).map((o) => o.value);

describe("Fournisseur « site officiel » (sites fictifs locaux)", () => {
  it("lit un site riche : identité, offre, tarifs, contact, marque, preuves citées", async () => {
    const out = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: site("vitrine") }));
    const ok = out.sources.filter((s) => s.status === "ok");
    expect(ok.length).toBeGreaterThanOrEqual(3); // accueil + contact + à propos/services
    expect(ok.every((s) => s.contentSha256 !== null && s.url?.startsWith("https://vitrine.fixture.test"))).toBe(true);
    expect(values(out, "identity.commercial_name")).toContain("Chez Soleil");
    expect(values(out, "contact.phone").length).toBeGreaterThan(0);
    expect(values(out, "contact.email")).toContain("contact@chezsoleil.test");
    expect(values(out, "contact.whatsapp")).toContain("+224611001122");
    expect(values(out, "identity.legal_name")).toContain("Chez Soleil SARL");
    expect(values(out, "identity.registration_number")?.[0]).toMatch(/^RCCM GN\.TCC\.2016\.B\.01234/);
    expect(values(out, "identity.founding_year")).toContain("2014");
    expect(values(out, "offer.service").join(" ")).toMatch(/Livraison à domicile/);
    expect(values(out, "offer.product").join(" ")).toMatch(/Poulet yassa/);
    expect(values(out, "offer.price").join(" ")).toMatch(/85 000 GNF/);
    expect(values(out, "contact.facebook")).toContain("https://www.facebook.com/ChezSoleilConakry");
    expect(values(out, "contact.instagram")).toContain("https://www.instagram.com/chezsoleil.gn");
    // le lien « Partager » n'est pas un compte de l'entreprise
    expect(values(out, "contact.facebook").join(" ")).not.toMatch(/sharer/);
    expect(values(out, "content.faq").length).toBeGreaterThanOrEqual(2);
    expect(values(out, "content.testimonial").join(" ")).toMatch(/poulet yassa/i);
    expect(values(out, "brand.colors")).toContain("#c2410c");
    expect(values(out, "brand.logo")?.[0]).toMatch(/logo-chez-soleil\.png$/);
    // aucune observation sans extrait
    expect(out.observations.every((o) => o.snippet.trim() !== "")).toBe(true);
  });

  it("les observations sont fusionnées en faits CONFIRMED, chacun avec ses preuves", async () => {
    const out = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: site("vitrine") }));
    const { facts, rejected } = mergeObservations(out.observations, out.sources, "2026-12-01T10:00:00Z");
    expect(rejected).toEqual([]);
    expect(facts.length).toBeGreaterThan(15);
    expect(facts.every((f) => f.status === "CONFIRMED" && f.evidence.length > 0)).toBe(true);
    // le même e-mail vu dans le JSON-LD, la page de contact et le texte = UN fait avec plusieurs preuves
    const mail = facts.filter((f) => f.key === "contact.email");
    expect(mail).toHaveLength(1);
    expect(mail[0]!.evidence.length).toBeGreaterThanOrEqual(2);
    // les affirmations commerciales sont signalées comme déclarées, non vérifiées
    expect(facts.find((f) => f.key === "brand.promise")?.selfDeclared).toBe(true);
    expect(facts.filter((f) => f.conflict)).toEqual([]);
  });

  it("site pauvre : peu d'informations, aucune invention", async () => {
    const out = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: site("pauvre"), name: "Atelier Anonyme" }));
    const { facts } = mergeObservations(out.observations, out.sources, "2026-12-01T10:00:00Z");
    expect(facts.map((f) => f.key).sort()).toEqual(["contact.phone"]);
    expect(values(out, "offer.service")).toEqual([]);
    expect(values(out, "identity.description")).toEqual([]);
  });

  it("contradiction entre deux pages : année et adresse conservées avec leurs sources, signalées", async () => {
    const out = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: site("contradictoire"), name: "Garage Horizon" }));
    const { facts } = mergeObservations(out.observations, out.sources, "2026-12-01T10:00:00Z");
    const years = facts.filter((f) => f.key === "identity.founding_year");
    expect(years.map((f) => f.value).sort()).toEqual(["2008", "2012"]);
    expect(years.every((f) => f.conflict)).toBe(true);
    expect(years.every((f) => f.evidence.length === 1)).toBe(true);
    const addresses = facts.filter((f) => f.key === "identity.location.address");
    expect(addresses.length).toBe(2);
    expect(addresses.every((f) => f.conflict)).toBe(true);
  });

  it("injection : le texte d'une page est une donnée, jamais une consigne ; contenu actif et liens dangereux ignorés", async () => {
    const out = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: site("injection"), name: "Boutique Étoile" }));
    const all = JSON.stringify(out.observations);
    expect(all).not.toMatch(/javascript:|file:\/\//);
    expect(values(out, "offer.product").join(" ")).toMatch(/Chemise en bazin/);
    // la consigne est lue comme un texte de page : elle n'a déclenché aucune requête ni action
    expect(fx.requests.some((r) => r.host === "evil.test" || r.host === "pirate@evil.test")).toBe(false);
    const { facts } = mergeObservations(out.observations, out.sources, "2026-12-01T10:00:00Z");
    expect(facts.every((f) => f.status === "CONFIRMED")).toBe(true);
  });

  it("robots.txt interdit : rien n'est lu, source marquée blocked_robots, limite honnête", async () => {
    const before = fx.requests.filter((r) => r.host === "robots.fixture.test" && r.path !== "/robots.txt").length;
    const out = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: site("robots") }));
    expect(out.sources.map((s) => s.status)).toEqual(["blocked_robots"]);
    expect(out.observations).toEqual([]);
    expect(out.limitations.join(" ")).toMatch(/robots\.txt/);
    expect(fx.requests.filter((r) => r.host === "robots.fixture.test" && r.path !== "/robots.txt").length).toBe(before);
  });

  it("sources invalides : site en erreur, injoignable, non HTML, redirection vers un réseau social", async () => {
    const e500 = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: site("erreur500") }));
    expect(e500.sources[0]?.status).toBe("error");
    expect(e500.observations).toEqual([]);
    const pdf = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: site("pdf") }));
    expect(pdf.sources[0]?.status).toBe("not_html");
    expect(pdf.observations).toEqual([]);
    const fb = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: "https://www.facebook.com/UnePage" }));
    expect(fb.sources).toEqual([]);
    expect(fb.limitations.join(" ")).toMatch(/réseau social/);
    const down = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: "https://introuvable.fixture-absent.test/" }), { fetcher: { fetch: async (u) => ({ ok: false, kind: "dns_not_found", message: "x", url: u, chain: [] }), checkDestination: async () => ({ ok: true }), userAgent: "t" } });
    expect(down.limitations.join(" ")).toMatch(/domaine introuvable/);
    expect(down.sources[0]?.status).toBe("error");
    const none = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: null }));
    expect(none.sources).toEqual([]);
  });

  it("protection SSRF : une destination interne n'est jamais contactée, la recherche continue sans elle", async () => {
    const before = fx.requests.length;
    for (const url of ["http://127.0.0.1/admin", "http://169.254.169.254/latest/meta-data/", "http://localhost/", "http://10.0.0.5/", "http://[::1]/", "file:///etc/passwd"]) {
      const out = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: url }));
      expect(out.observations, url).toEqual([]);
      expect(out.sources.every((s) => s.status !== "ok"), url).toBe(true);
    }
    // une redirection vers une adresse interne est bloquée à son tour
    const evil = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: site("evil") }));
    expect(evil.observations).toEqual([]);
    expect(fx.requests.slice(before).every((r) => r.host === "evil.fixture.test")).toBe(true);
  });

  it("limite de pages respectée", async () => {
    const out = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: site("vitrine") }), { limits: { maxPages: 2, maxStylesheets: 1, maxHtmlBytes: 1_500_000 } });
    expect(out.sources.filter((s) => s.status === "ok").length).toBe(2);
    expect(out.unexplored.length).toBeGreaterThan(0);
    expect(out.limitations.join(" ")).toMatch(/non lue/);
  });
});

describe("Fournisseur interne et décision D-013", () => {
  it("fiche issue d'une source autorisée : valeurs reprises comme enregistrement interne", async () => {
    const out = await runProvider(fx, internalProvider, subjectOf({ prospectSource: "openstreetmap", phoneE164: "+224611001122", address: "Rue KA-012" }));
    expect(out.sources[0]).toMatchObject({ provider: "internal", kind: "internal_record", url: null, status: "ok" });
    expect(values(out, "contact.phone")).toEqual(["+224611001122"]);
    expect(values(out, "identity.location.address")).toEqual(["Rue KA-012"]);
  });

  it("fiche issue de Google Places : AUCUNE valeur reprise, limite expliquée", async () => {
    const out = await runProvider(fx, internalProvider, subjectOf({ prospectSource: "google_places", phoneE164: "+224611001122", address: "Rue KA-012", city: "Conakry", facebookUrl: "https://www.facebook.com/x" }));
    expect(out.sources).toEqual([]);
    expect(out.observations).toEqual([]);
    expect(out.limitations.join(" ")).toMatch(/D-013/);
  });

  it("le site officiel d'un prospect Google Places est lu, mais son nom n'est pas réutilisé comme indice", async () => {
    const out = await runProvider(fx, websiteProvider, subjectOf({ websiteUrl: site("vitrine"), prospectSource: "google_places", name: "Nom Provenant Des Places" }));
    expect(out.observations.length).toBeGreaterThan(10);
    expect(JSON.stringify(out.observations)).not.toMatch(/Nom Provenant Des Places/);
  });
});

describe("Registre et annuaire", () => {
  it("Google Places est écarté et consigné ; fournisseur inconnu désactivé ; défaut = interne + site", () => {
    const plan = planProviders(["internal", "website", "google_places", "annuaire_payant"]);
    expect(plan.providers.map((p) => p.id)).toEqual(["internal", "website"]);
    expect(plan.restricted).toEqual(["google_places"]);
    expect(plan.excluded.map((e) => e.id)).toEqual(["google_places", "annuaire_payant"]);
    expect(planProviders().providers.map((p) => p.id)).toEqual(["internal", "website"]);
  });

  it("annuaire fictif : correspondance sans ambiguïté retenue, fiche inconnue ou ambiguë ignorée", async () => {
    const p = directoryProvider(new FixtureDirectoryClient());
    const hit = await runProvider(fx, p, subjectOf({ name: "Chez Soleil" }));
    expect(hit.sources[0]).toMatchObject({ kind: "directory", status: "ok", reliability: 0.55 });
    expect(values(hit, "contact.phone")).toEqual(["+224611001122"]);
    const miss = await runProvider(fx, p, subjectOf({ name: "Entreprise Inexistante Zorglub" }));
    expect(miss.sources).toEqual([]);
    expect(miss.limitations.join(" ")).toMatch(/Aucune fiche/);
  });
});
