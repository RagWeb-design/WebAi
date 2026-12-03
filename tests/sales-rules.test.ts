import { describe, expect, it } from "vitest";
import { buildHandoff, handoffSourceHash, HANDOFF_CONTRACT_VERSION } from "@/agents/sales-manager/handoff";
import { applyBps, depositRequired, formatMoney, MoneyError, parseMoneyInput, percent } from "@/agents/sales-manager/money";
import { confirmationIssues, declarationIssues, declarationNotes, summarize } from "@/agents/sales-manager/payments";
import { computeTotals, planQuote, planSourceHash, type PlanInput } from "@/agents/sales-manager/pricing";
import { assess, confirmedValues, entriesToWrite, inferFromRecord, parseRequirementValue, type ProspectRecord } from "@/agents/sales-manager/qualification";
import { canonicalContent, contentHash, isExpired, renderQuotePdf, renderQuoteText, verifyIntegrity } from "@/agents/sales-manager/quotes";
import { canSalesTransition, opportunityEligibility, settledStatus } from "@/agents/sales-manager/rules";
import { FIELDS, STATUSES, type PriceItem, type QuoteVersion, type Requirement, type SalesSettings } from "@/agents/sales-manager/types";
import { quoteProblems } from "@/agents/sales-manager/validation";

const GNF = { code: "GNF", name: "Franc guinéen", symbol: "GNF", minorUnits: 0, active: true };
const USD = { code: "USD", name: "Dollar", symbol: "$", minorUnits: 2, active: true };
const SETTINGS: SalesSettings = { defaultCurrency: "GNF", minDepositBps: 5000, defaultDepositBps: 5000, quoteValidityDays: 30, agentMaxDiscountBps: 500, defaultDeliveryDays: null, balanceTerms: "Solde avant livraison.", particularConditions: null, requireDistinctConfirmer: false };

const item = (code: string, kind: PriceItem["kind"], prices: Record<string, number>, over: Partial<PriceItem> = {}): PriceItem => ({
  id: `id-${code}`, code, label: code.replace(/_/g, " "), kind, billing: "one_time", unit: "unité", projectTypes: [], includedPages: null, minQty: 1, maxQty: 100, description: null, active: true, prices, ...over,
});
const CATALOG: PriceItem[] = [
  item("base_showcase", "base", { GNF: 2_000_000, USD: 25_000 }, { projectTypes: ["showcase"], includedPages: 5, label: "Site vitrine" }),
  item("base_generic", "base", { GNF: 1_000_000 }, { label: "Site générique" }),
  item("extra_page", "extra_page", { GNF: 100_000, USD: 1_500 }, { label: "Page supplémentaire" }),
  item("booking", "feature", { GNF: 500_000, USD: 6_000 }, { label: "Formulaire de réservation" }),
  item("maintenance", "maintenance", { GNF: 150_000 }, { billing: "monthly", label: "Maintenance mensuelle" }),
];
const DISCOUNTS = [
  { code: "welcome", label: "Bienvenue", percentBps: 500, agentApplicable: true, active: true, description: null },
  { code: "partner", label: "Partenaire", percentBps: 1000, agentApplicable: false, active: true, description: null },
  { code: "big", label: "Grosse remise", percentBps: 900, agentApplicable: true, active: true, description: null },
];
const plan = (confirmed: Record<string, unknown>, over: Partial<PlanInput> = {}) => planQuote({ confirmed, catalog: CATALOG, discounts: DISCOUNTS, settings: SETTINGS, currency: "GNF", ...over });

describe("monnaie : unités mineures, jamais de conversion", () => {
  it("acompte : plafond de 50 % au minimum, jamais en dessous", () => {
    expect(depositRequired(1_000_000, 5000)).toBe(500_000);
    expect(depositRequired(1_000_001, 5000)).toBe(500_001);
    expect(depositRequired(999, 5000)).toBe(500);
    expect(depositRequired(1_000, 10000)).toBe(1_000);
    for (const bps of [0, 4999, 4000, 10001, 5000.5]) expect(() => depositRequired(1000, bps)).toThrow(MoneyError);
    expect(() => depositRequired(0, 5000)).toThrow(MoneyError);
    expect(() => depositRequired(Number.NaN, 5000)).toThrow(MoneyError);
  });
  it("pourcentage appliqué à l'unité la plus proche", () => {
    expect(applyBps(2_000_000, 500)).toBe(100_000);
    expect(applyBps(999, 500)).toBe(50);          // 49,95 → 50
    expect(applyBps(10, 500)).toBe(1);            // 0,5 → 1
    expect(applyBps(0, 500)).toBe(0);
  });
  it("affichage déterministe selon la devise (GNF sans décimale, USD à 2 décimales)", () => {
    expect(formatMoney(1_234_567, GNF)).toBe("1 234 567 GNF");
    expect(formatMoney(123_450, USD)).toBe("1 234,50 $");
    expect(formatMoney(5, USD)).toBe("0,05 $");
    expect(formatMoney(-100, GNF)).toBe("−100 GNF");
  });
  it("saisie : décimales de la devise respectées, rien d'ambigu accepté", () => {
    expect(parseMoneyInput("1 500 000", GNF)).toBe(1_500_000);
    expect(parseMoneyInput("1500,50", USD)).toBe(150_050);
    expect(parseMoneyInput("12.5", USD)).toBe(1_250);
    for (const bad of ["12,5", "abc", "-5", "1e3", "", "1,234,56"]) expect(() => parseMoneyInput(bad, GNF)).toThrow(MoneyError);
    expect(() => parseMoneyInput("1,234", USD)).toThrow(MoneyError);
    expect(percent(250, 1000)).toBe(25);
    expect(percent(1, 3)).toBe(33.33);
    expect(percent(5, 0)).toBe(0);
  });
});

describe("statuts : matrice de transitions", () => {
  it("un agent ne peut poser que les trois premiers statuts, depuis les premiers statuts", () => {
    const agentMoves = STATUSES.flatMap((a) => STATUSES.map((b) => [a, b] as const)).filter(([a, b]) => canSalesTransition(a, b, false));
    expect(agentMoves.sort()).toEqual([
      ["interested_new", "qualifying"], ["needs_identified", "proposal_to_prepare"], ["needs_identified", "qualifying"], ["proposal_to_prepare", "needs_identified"], ["qualifying", "needs_identified"],
    ].sort());
  });
  it("jamais de vente gagnée, de paiement ou de clôture sans humain ; les états finaux ne bougent plus", () => {
    for (const to of ["proposal_sent", "accepted", "deposit_expected", "deposit_partial", "deposit_confirmed", "ready_for_onboarding", "balance_expected", "paid_in_full", "sale_done", "lost", "cancelled", "negotiation"] as const) {
      for (const from of STATUSES) expect(canSalesTransition(from, to, false), `${from}→${to}`).toBe(false);
    }
    for (const from of ["sale_done", "lost", "cancelled"] as const) for (const to of STATUSES) expect(canSalesTransition(from, to, true)).toBe(false);
  });
  it("le chemin nominal est possible pour un humain, sans saut", () => {
    const path = ["interested_new", "qualifying", "needs_identified", "proposal_to_prepare", "proposal_sent", "negotiation", "accepted", "deposit_expected", "deposit_partial", "deposit_confirmed", "ready_for_onboarding", "balance_expected", "paid_in_full", "sale_done"] as const;
    for (let i = 0; i < path.length - 1; i++) expect(canSalesTransition(path[i]!, path[i + 1]!, true), `${path[i]}→${path[i + 1]}`).toBe(true);
    expect(canSalesTransition("interested_new", "accepted", true)).toBe(false);
    expect(canSalesTransition("proposal_sent", "paid_in_full", true)).toBe(false);
    expect(canSalesTransition("accepted", "lost", true)).toBe(false);        // après acceptation : annulation, pas « perdu »
    expect(canSalesTransition("accepted", "cancelled", true)).toBe(true);
  });
  it("éligibilité d'une opportunité : prospect intéressé, non exclu, sans doublon", () => {
    expect(opportunityEligibility({ outreachStatus: "interested", suppressed: false, hasActiveOpportunity: false })).toEqual({ ok: true });
    for (const s of ["new", "refused", "do_not_contact", "converted", "reply_received", null]) expect(opportunityEligibility({ outreachStatus: s, suppressed: false, hasActiveOpportunity: false }).ok).toBe(false);
    expect(opportunityEligibility({ outreachStatus: "interested", suppressed: true, hasActiveOpportunity: false }).ok).toBe(false);
    expect(opportunityEligibility({ outreachStatus: "interested", suppressed: false, hasActiveOpportunity: true }).ok).toBe(false);
  });
  it("statut financier : justifié uniquement par les paiements confirmés", () => {
    expect(settledStatus("deposit_expected", 0, 500, 1000)).toBeNull();
    expect(settledStatus("deposit_expected", 100, 500, 1000)).toBe("deposit_partial");
    expect(settledStatus("deposit_expected", 500, 500, 1000)).toBe("deposit_confirmed");
    expect(settledStatus("deposit_partial", 499, 500, 1000)).toBeNull();
    expect(settledStatus("deposit_partial", 500, 500, 1000)).toBe("deposit_confirmed");
    expect(settledStatus("deposit_confirmed", 1000, 500, 1000)).toBeNull();     // le transfert validé d'abord
    expect(settledStatus("ready_for_onboarding", 999, 500, 1000)).toBeNull();
    expect(settledStatus("ready_for_onboarding", 1000, 500, 1000)).toBe("paid_in_full");
    expect(settledStatus("balance_expected", 1000, 500, 1000)).toBe("paid_in_full");
  });
});

const REC: ProspectRecord = { name: "Chez Soleil", sector: "restaurant", sectorConfidence: 0.8, phone: "+224611001122", contacts: [{ channel: "whatsapp", value: "+224611001122", optedOut: false }, { channel: "email", value: "a@exemple-fictif.test", optedOut: true }] };
const req = (field: Requirement["field"], status: Requirement["status"], value: unknown, over: Partial<Requirement> = {}): Requirement => ({
  id: `r-${field}-${status}`, field, value, status, sourceKind: status === "confirmed" ? "client_statement" : "agent_inference", sourceRef: null, note: null, current: true, actor: "x", createdAt: "2026-01-01T00:00:00Z", ...over,
});

describe("qualification : confirmé / déduit / inconnu, jamais inventé", () => {
  it("n'écrit que « déduit » et « inconnu », jamais « confirmé »", () => {
    const entries = inferFromRecord(REC);
    expect(entries.map((e) => e.field).sort()).toEqual([...FIELDS].sort());
    expect(entries.filter((e) => e.status === "confirmed")).toEqual([]);
    for (const e of entries.filter((x) => x.status === "inferred")) { expect(e.note).toBeTruthy(); expect(e.value).not.toBeNull(); }
    for (const e of entries.filter((x) => x.status === "unknown")) expect(e.value).toBeNull();
  });
  it("les besoins du client ne sont jamais déduits : pages, fonctionnalités, budget, délai, langues restent inconnus", () => {
    const e = new Map(inferFromRecord(REC).map((x) => [x.field, x]));
    for (const f of ["site_goal", "page_count", "features", "special_needs", "languages", "deadline", "budget", "urgency", "contact_name"] as const) expect(e.get(f)!.status).toBe("unknown");
    expect(e.get("project_type")).toMatchObject({ status: "inferred", value: "restaurant" });
    expect(e.get("company_name")).toMatchObject({ status: "inferred", value: "Chez Soleil" });
  });
  it("coordonnées : une coordonnée désinscrite n'est jamais reprise", () => {
    const ch = inferFromRecord(REC).find((e) => e.field === "contact_channels")!.value as { channel: string }[];
    expect(ch.map((c) => c.channel)).toEqual(["whatsapp"]);
  });
  it("secteur inconnu → type de projet inconnu (aucune supposition)", () => {
    const e = new Map(inferFromRecord({ ...REC, sector: "unknown" }).map((x) => [x.field, x]));
    expect(e.get("sector")!.status).toBe("unknown");
    expect(e.get("project_type")!.status).toBe("unknown");
    expect(inferFromRecord({ ...REC, sector: "boulangerie" }).find((x) => x.field === "project_type")!.status).toBe("unknown");
  });
  it("jamais d'écrasement d'une valeur confirmée ; l'inconnu peut devenir déduit ; une déduction inchangée n'est pas réécrite", () => {
    const wanted = inferFromRecord(REC);
    const cur = [req("company_name", "confirmed", "Maison Soleil"), req("sector", "inferred", "restaurant"), req("project_type", "unknown", null)];
    const w = entriesToWrite(cur, wanted).map((e) => e.field);
    expect(w).not.toContain("company_name");
    expect(w).not.toContain("sector");
    expect(w).toContain("project_type");
    expect(entriesToWrite(cur, wanted).filter((e) => e.status === "unknown").map((e) => e.field)).not.toContain("project_type");
    expect(entriesToWrite(inferFromRecord(REC).map((e) => req(e.field, e.status, e.value)), wanted)).toEqual([]);   // idempotent
  });
  it("complétude : un devis n'est possible qu'avec les informations CONFIRMÉES", () => {
    const base = [req("company_name", "confirmed", "X"), req("contact_name", "confirmed", "Y"), req("project_type", "inferred", "showcase"), req("page_count", "confirmed", 5), req("site_goal", "confirmed", "Vendre")];
    expect(assess(base).readyForProposal).toBe(false);
    expect(assess(base).missingForProposal).toEqual(["project_type"]);
    const ok = base.map((r) => (r.field === "project_type" ? req("project_type", "confirmed", "showcase") : r));
    expect(assess(ok).readyForProposal).toBe(true);
    expect(assess(ok).readyForHandoff).toBe(false);
    expect(assess(ok).missingForHandoff).toEqual(["contact_channels", "languages"]);
    expect(confirmedValues(base)).toEqual({ company_name: "X", contact_name: "Y", page_count: 5, site_goal: "Vendre" });
    expect(assess([...ok, req("project_type", "confirmed", "showcase", { current: false })]).readyForProposal).toBe(true);
  });
  it("valeurs validées par champ", () => {
    expect(parseRequirementValue("page_count", 8)).toBe(8);
    for (const [f, v] of [["page_count", 0], ["page_count", 1.5], ["page_count", "5"], ["project_type", "blog"], ["urgency", "now"], ["languages", ["fra"]], ["budget", { amount: -1, currency: "GNF" }], ["contact_channels", []], ["company_name", "   "]] as const) {
      expect(() => parseRequirementValue(f, v), `${f}=${JSON.stringify(v)}`).toThrow();
    }
  });
});

describe("tarification : catalogue, jamais d'invention", () => {
  const conf = { project_type: "showcase", page_count: 5 };
  it("prix de base, pages supplémentaires, fonctionnalités et maintenance depuis le catalogue", () => {
    const p = plan({ ...conf, page_count: 8, features: ["Formulaire de réservation", "maintenance mensuelle"] });
    expect(p.fatal).toBeNull();
    expect(p.lines.map((l) => [l.itemCode, l.quantity, l.unitAmount, l.lineTotal])).toEqual([
      ["base_showcase", 1, 2_000_000, 2_000_000], ["extra_page", 3, 100_000, 300_000], ["booking", 1, 500_000, 500_000], ["maintenance", 1, 150_000, 150_000],
    ]);
    expect(computeTotals(p.lines)).toEqual({ subtotal: 2_800_000, discountTotal: 0, total: 2_800_000, recurringMonthly: 150_000, recurringYearly: 0 });
    expect(p.unpriced).toEqual([]);
  });
  it("pages comprises : aucune page supplémentaire facturée ; aucun crédit si moins de pages", () => {
    expect(plan({ ...conf, page_count: 3 }).lines.map((l) => l.itemCode)).toEqual(["base_showcase"]);
  });
  it("devise sans tarif : aucun devis, aucune conversion", () => {
    const p = plan(conf, { currency: "EUR" });
    expect(p.fatal).toMatch(/Aucun tarif en EUR/);
    expect(p.lines).toEqual([]);
  });
  it("tarifs USD à 2 décimales appliqués tels quels", () => {
    const p = plan({ ...conf, page_count: 6 }, { currency: "USD" });
    expect(computeTotals(p.lines).total).toBe(26_500);
  });
  it("une fonctionnalité inconnue du catalogue est « à chiffrer » : jamais estimée", () => {
    const p = plan({ ...conf, features: ["Livraison par drone", "Formulaire de réservation"] });
    expect(p.unpriced.map((u) => u.label)).toEqual(["Livraison par drone"]);
    expect(p.lines.map((l) => l.itemCode)).toEqual(["base_showcase", "booking"]);
  });
  it("correspondance exacte seulement (aucune approximation)", () => {
    expect(plan({ ...conf, features: ["Formulaire"] }).unpriced).toHaveLength(1);
    expect(plan({ ...conf, features: ["formulaire DE réservation"] }).unpriced).toHaveLength(0);
    expect(plan({ ...conf, features: ["booking", "Booking"] }).lines.filter((l) => l.itemCode === "booking")).toHaveLength(1);
  });
  it("type de projet, prestation de base ou nombre de pages absents : pas de devis", () => {
    expect(plan({ page_count: 5 }).fatal).toMatch(/Type de site/);
    expect(plan({ project_type: "hotel", page_count: 5 }).lines[0]!.itemCode).toBe("base_generic");     // la générique couvre les autres types
    expect(plan({ project_type: "showcase" }).fatal).toMatch(/pages/);
    expect(planQuote({ confirmed: { project_type: "showcase", page_count: 5 }, catalog: [], discounts: [], settings: SETTINGS, currency: "GNF" }).fatal).toMatch(/Aucune prestation de base/);
    const two = [...CATALOG, item("base_showcase_2", "base", { GNF: 3_000_000 }, { projectTypes: ["showcase"], includedPages: 5 })];
    expect(planQuote({ confirmed: conf, catalog: two, discounts: [], settings: SETTINGS, currency: "GNF" }).fatal).toMatch(/Plusieurs/);
  });
  it("prestation inactive ignorée", () => {
    const cat = CATALOG.map((c) => (c.code === "booking" ? { ...c, active: false } : c));
    expect(plan({ ...conf, features: ["booking"] }, { catalog: cat }).unpriced).toHaveLength(1);
  });
  it("remises : seulement celles autorisées à l'agent, dans son plafond ; montant exact", () => {
    const p = plan(conf, { discountCodes: ["welcome", "partner", "inconnue", "big"] });
    expect(p.lines.filter((l) => l.kind === "discount").map((l) => [l.discountCode, l.unitAmount])).toEqual([["welcome", -100_000]]);
    expect(p.rejectedDiscounts.map((r) => r.code).sort()).toEqual(["big", "inconnue", "partner"]);
    expect(computeTotals(p.lines).total).toBe(1_900_000);
    expect(plan(conf, { discountCodes: ["welcome"], settings: { ...SETTINGS, agentMaxDiscountBps: 0 } }).lines.filter((l) => l.kind === "discount")).toEqual([]);
  });
  it("empreinte d'entrée stable (idempotence) et sensible au tarif", () => {
    const i: PlanInput = { confirmed: conf, catalog: CATALOG, discounts: DISCOUNTS, settings: SETTINGS, currency: "GNF" };
    expect(planSourceHash(i)).toBe(planSourceHash({ ...i }));
    expect(planSourceHash(i)).not.toBe(planSourceHash({ ...i, catalog: CATALOG.map((c) => (c.code === "base_showcase" ? { ...c, prices: { GNF: 2_000_001 } } : c)) }));
    expect(planSourceHash(i)).not.toBe(planSourceHash(i, { force: "v2" }));
  });
});

const lineOf = (over: Record<string, unknown> = {}) => ({
  position: 1, kind: "item" as const, itemCode: "base_showcase", label: "Site vitrine", description: null, quantity: 1, unitAmount: 2_000_000, billing: "one_time" as const, lineTotal: 2_000_000,
  catalogItemId: "id-base_showcase", discountCode: null, discountBps: null, priceOverridden: false, overrideReason: null, fromRequirement: null, ...over,
});
const version = (over: Partial<QuoteVersion> = {}): QuoteVersion => {
  const lines = [lineOf()];
  const t = computeTotals(lines);
  return {
    id: "v1", quoteId: "q1", number: "DV-2026-00001", version: 1, status: "draft", currency: "GNF", depositBps: 5000, projectDescription: "Création d'un site vitrine pour Chez Soleil.",
    validUntil: "2099-01-01", paymentTerms: "Acompte de 50 %.", deliveryDays: null, particularConditions: null, client: { companyName: "Chez Soleil", contactName: "M.", channels: [], sector: null },
    requirementsSnapshot: {}, ...t, contentHash: null, sourceHash: "s".repeat(10), generatorVersion: "g", createdByKind: "agent", validatedAt: null, sentAt: null, decidedAt: null, createdAt: "2026-01-01T00:00:00Z", lines, ...over,
  };
};

describe("devis : empreinte, intégrité, expiration, export", () => {
  it("l'empreinte couvre tout le contenu : un seul centime la change", () => {
    const v = version();
    const h = contentHash(v);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(contentHash({ ...v, lines: [lineOf({ unitAmount: 2_000_001, lineTotal: 2_000_001 })], total: 2_000_001, subtotal: 2_000_001 })).not.toBe(h);
    expect(contentHash({ ...v, paymentTerms: "Acompte de 10 %." })).not.toBe(h);
    expect(contentHash({ ...v, version: 2 })).not.toBe(h);
    expect(contentHash({ ...v, validUntil: "2099-01-02" })).not.toBe(h);
    expect(contentHash({ ...v, createdAt: "2030-01-01" } as QuoteVersion)).toBe(h);       // l'horodatage n'en fait pas partie
    expect(JSON.stringify(canonicalContent(v))).toContain("DV-2026-00001");
  });
  it("détecte une altération après validation", () => {
    const v = version();
    const validated = { ...v, status: "validated" as const, contentHash: contentHash(v) };
    expect(verifyIntegrity(validated)).toEqual({ ok: true, problems: [] });
    const tampered = { ...validated, lines: [lineOf({ unitAmount: 1_000, lineTotal: 1_000 })] };
    expect(verifyIntegrity(tampered).ok).toBe(false);
    const t2 = { ...validated, total: 5 };
    expect(verifyIntegrity(t2).problems.join(" ")).toMatch(/totaux/);
    expect(verifyIntegrity({ ...validated, projectDescription: "autre" }).problems.join(" ")).toMatch(/empreinte/);
  });
  it("expiration", () => {
    expect(isExpired("2026-01-01", new Date("2026-01-02T00:00:00Z"))).toBe(true);
    expect(isExpired("2026-01-02", new Date("2026-01-02T12:00:00Z"))).toBe(false);
  });
  it("contrôles avant validation (miroir SQL)", () => {
    const v = version();
    expect(quoteProblems(v, new Date("2026-06-01"))).toEqual([]);
    expect(quoteProblems({ ...v, validUntil: "2020-01-01" })).toContain("date d'expiration dépassée");
    expect(quoteProblems({ ...v, projectDescription: "Bonjour {{nom}}" })).toContain("emplacement « {{…}} » non renseigné");
    expect(quoteProblems({ ...v, lines: [lineOf({ catalogItemId: null })] })).toContain("ligne 1 : prix libre sans dérogation");
    expect(quoteProblems({ ...v, lines: [lineOf({ catalogItemId: null, priceOverridden: true, overrideReason: "accord" })] })).toEqual([]);
    expect(quoteProblems({ ...v, lines: [] })).toContain("aucune prestation ponctuelle");
    expect(quoteProblems(v, new Date(), 1)).toContain("des prestations demandées restent à chiffrer");
    const disc = lineOf({ position: 2, kind: "discount", itemCode: null, unitAmount: -50, lineTotal: -50, catalogItemId: null, discountCode: "welcome", discountBps: 500 });
    expect(quoteProblems({ ...v, lines: [lineOf(), disc] }, new Date("2026-06-01")).join(" ")).toMatch(/remise incohérent/);
  });
  it("texte et PDF : brouillon signalé, montants, empreinte ; PDF structurellement valide", () => {
    const v = { ...version({ status: "validated" }), contentHash: "a".repeat(64) };
    const text = renderQuoteText(v, { currency: GNF, agencyName: "Atelier", quoteNumber: v.number, createdAt: "2026-01-01T00:00:00Z" });
    expect(text).toContain("DEVIS DV-2026-00001");
    expect(text).toContain("TOTAL : 2 000 000 GNF");
    expect(text).toContain("Délai prévisionnel : à convenir");
    expect(text).not.toContain("BROUILLON");
    expect(renderQuoteText(version(), { currency: GNF, agencyName: null, quoteNumber: "x", createdAt: "2026-01-01T00:00:00Z" })).toContain("BROUILLON");
    const pdf = renderQuotePdf(v, { currency: GNF, agencyName: "Atelier", quoteNumber: v.number, createdAt: "2026-01-01T00:00:00Z" });
    const s = pdf.toString("latin1");
    expect(s.startsWith("%PDF-1.4")).toBe(true);
    expect(s.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(s).toContain("DEVIS DV-2026-00001");
    const xref = Number(/startxref\n(\d+)/.exec(s)![1]);
    expect(s.slice(xref, xref + 4)).toBe("xref");
    for (const m of s.matchAll(/(\d{10}) 00000 n/g)) expect(s.slice(Number(m[1]), Number(m[1]) + 3)).toMatch(/^\d+ /);   // chaque entrée xref pointe sur un objet
    const long = version({ lines: Array.from({ length: 80 }, (_, i) => lineOf({ position: i + 1, label: `Prestation numéro ${i + 1}` })) });
    expect(renderQuotePdf(long, { currency: GNF, agencyName: null, quoteNumber: "n", createdAt: "2026-01-01T00:00:00Z" }).toString("latin1")).toMatch(/\/Count [2-9]/);
  });
});

describe("paiements : règles financières", () => {
  it("pourcentage payé, solde et seuil de 50 % sur les seuls montants CONFIRMÉS", () => {
    const pays = [
      { status: "confirmed" as const, amount: 400_000, confirmedAmount: 400_000 },
      { status: "declared" as const, amount: 900_000, confirmedAmount: null },
      { status: "rejected" as const, amount: 700_000, confirmedAmount: null },
    ];
    const s = summarize(2_000_000, 5000, pays);
    expect(s).toMatchObject({ confirmedPaid: 400_000, pendingDeclared: 900_000, depositRequired: 1_000_000, depositRemaining: 600_000, remaining: 1_600_000, percentPaid: 20, depositConfirmed: false, fullyPaid: false });
    const s2 = summarize(2_000_000, 5000, [...pays, { status: "confirmed", amount: 600_000, confirmedAmount: 600_000 }]);
    expect(s2).toMatchObject({ depositConfirmed: true, percentPaid: 50, remaining: 1_000_000 });
    expect(summarize(2_000_000, 5000, [{ status: "confirmed", amount: 2_000_000, confirmedAmount: 2_000_000 }])).toMatchObject({ fullyPaid: true, remaining: 0, percentPaid: 100 });
  });
  it("le montant VÉRIFIÉ compte, pas le montant déclaré", () => {
    expect(summarize(1000, 5000, [{ status: "confirmed", amount: 900, confirmedAmount: 400 }]).confirmedPaid).toBe(400);
    expect(summarize(1000, 5000, [{ status: "declared", amount: 900, confirmedAmount: null }]).depositConfirmed).toBe(false);
  });
  it("déclaration : devise identique, référence, nature selon le statut", () => {
    const ok = { kind: "deposit" as const, currency: "GNF", amount: 100, reference: "VIR-1", oppCurrency: "GNF", oppStatus: "deposit_expected" as const, hasAcceptedVersion: true };
    expect(declarationIssues(ok)).toEqual([]);
    expect(declarationIssues({ ...ok, currency: "USD" }).join(" ")).toMatch(/aucune conversion/);
    expect(declarationIssues({ ...ok, reference: " a " }).join(" ")).toMatch(/référence/);
    expect(declarationIssues({ ...ok, amount: 0 }).join(" ")).toMatch(/Montant invalide/);
    expect(declarationIssues({ ...ok, oppStatus: "accepted" }).join(" ")).toMatch(/attendu/);
    expect(declarationIssues({ ...ok, kind: "balance" }).join(" ")).toMatch(/solde/i);
    expect(declarationIssues({ ...ok, kind: "balance", oppStatus: "deposit_confirmed" })).toEqual([]);
    expect(declarationIssues({ ...ok, hasAcceptedVersion: false }).join(" ")).toMatch(/accepté/);
    expect(declarationNotes(50, 100)).toHaveLength(1);
    expect(declarationNotes(150, 100)[0]).toMatch(/supérieur/);
    expect(declarationNotes(100, 100)).toEqual([]);
  });
  it("confirmation : jamais au-delà du total, méthode de vérification obligatoire", () => {
    const ok = { confirmedAmount: 500, alreadyConfirmed: 0, total: 1000, status: "declared", hasMethod: true };
    expect(confirmationIssues(ok)).toEqual([]);
    expect(confirmationIssues({ ...ok, alreadyConfirmed: 600 }).join(" ")).toMatch(/dépasserait/);
    expect(confirmationIssues({ ...ok, hasMethod: false }).join(" ")).toMatch(/vérifié le paiement/);
    expect(confirmationIssues({ ...ok, status: "confirmed" })).toHaveLength(1);
  });
});

describe("transfert vers Client Onboarding", () => {
  const accepted = () => {
    const v = version({ status: "accepted" });
    return { ...v, contentHash: contentHash(v) };
  };
  const base = () => {
    const v = accepted();
    return {
      opportunity: { id: "o1", businessId: "b1", status: "deposit_confirmed" as const, currency: "GNF", depositBps: 5000, acceptedQuoteVersionId: v.id },
      requirements: [
        req("company_name", "confirmed", "Chez Soleil"), req("contact_name", "confirmed", "Mariama"), req("contact_channels", "confirmed", [{ channel: "whatsapp", value: "+224611001122" }]),
        req("project_type", "confirmed", "showcase"), req("site_goal", "confirmed", "Présenter"), req("page_count", "confirmed", 5), req("languages", "confirmed", ["fr"]),
      ],
      version: v,
      decision: { id: "d1", versionId: v.id, decision: "accepted" as const, decidedByName: "Mariama", channel: "whatsapp", evidence: "ok ok ok ok ok", contentHash: v.contentHash, occurredAt: "2026-01-02T00:00:00Z" },
      payments: [{ id: "p1", status: "confirmed" as const, amount: 1_000_000, confirmedAmount: 1_000_000 }] as never[],
      blockers: [],
    };
  };
  it("dossier complet quand accord, acompte ≥ 50 % confirmé, informations et points bloquants sont réunis", () => {
    const r = buildHandoff(base());
    expect(r.ready).toBe(true);
    expect(r.dossier).toMatchObject({
      contract: HANDOFF_CONTRACT_VERSION, quote: { number: "DV-2026-00001", total: 2_000_000 }, money: { depositConfirmed: 1_000_000, balanceRemaining: 1_000_000, fullyPaid: false },
      humanValidation: { required: true, status: "pending" }, technicalRequirements: { packageHint: "static" },
    });
    expect(r.dossier!.client.companyName).toBe("Chez Soleil");
    expect(r.dossier!.services).toHaveLength(1);
    expect(r.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(handoffSourceHash(r.dossier!)).toBe(handoffSourceHash(buildHandoff(base()).dossier!));
    expect(JSON.stringify(r.dossier)).not.toMatch(/api[_-]?key|token|secret|password|iban/i);
  });
  it("chaque condition manquante bloque le transfert", () => {
    const cases: [string, (b: ReturnType<typeof base>) => unknown, RegExp][] = [
      ["acompte non confirmé", (b) => { b.payments = [{ status: "confirmed", amount: 999_999, confirmedAmount: 999_999 }] as never[]; }, /50 %/],
      ["acompte déclaré seulement", (b) => { b.payments = [{ status: "declared", amount: 2_000_000, confirmedAmount: null }] as never[]; }, /50 %/],
      ["aucune acceptation", (b) => { (b as { decision: unknown }).decision = null; }, /accord commercial/],
      ["informations non confirmées", (b) => { b.requirements = b.requirements.filter((r) => r.field !== "languages"); }, /languages/],
      ["information seulement déduite", (b) => { b.requirements = b.requirements.map((r) => (r.field === "page_count" ? req("page_count", "inferred", 5) : r)); }, /page_count/],
      ["point bloquant ouvert", (b) => { (b as { blockers: unknown }).blockers = [{ id: "x", label: "Logo manquant", status: "open" }]; }, /Logo manquant/],
      ["devis non accepté", (b) => { (b as { version: unknown }).version = null; }, /devis accepté/],
      ["mauvaise version acceptée", (b) => { (b.decision as { contentHash: string }).contentHash = "f".repeat(64); }, /version exacte/],
      ["statut insuffisant", (b) => { (b.opportunity as { status: string }).status = "deposit_expected"; }, /Statut/],
    ];
    for (const [name, mutate, re] of cases) {
      const b = base();
      mutate(b);
      const r = buildHandoff(b as never);
      expect(r.ready, name).toBe(false);
      expect(r.dossier, name).toBeNull();
      expect(r.reasons.join(" "), name).toMatch(re);
    }
  });
  it("type e-commerce ou fonctionnalité de réservation : paquet « dynamique » déduit, à confirmer", () => {
    const b = base();
    b.requirements = b.requirements.map((r) => (r.field === "project_type" ? req("project_type", "confirmed", "ecommerce") : r));
    expect(buildHandoff(b).dossier!.technicalRequirements.packageHint).toBe("dynamic");
    const c = base();
    c.requirements = [...c.requirements, req("features", "confirmed", ["Réservation en ligne"])];
    expect(buildHandoff(c).dossier!.technicalRequirements).toMatchObject({ packageHint: "dynamic" });
    expect(buildHandoff(c).dossier!.technicalRequirements.notes.join(" ")).toMatch(/Aucun compte, domaine, hébergement ni déploiement/);
  });
});
