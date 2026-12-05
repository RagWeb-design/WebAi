import { describe, expect, it } from "vitest";
import {
  MAX_DISTINCT_SERIOUS_FOR_POSITIVE, THIN_PAGE_ROOT, THIN_PAGE_WORDS, countDistinctSerious, linkRootFindings, positiveVerdictBlock,
} from "@/agents/website-auditor/finding-roots";
import { classify, commercialPriority, overallScore, scoreCategories, sortFindings } from "@/agents/website-auditor/scoring";
import type { Finding } from "@/agents/website-auditor/types";
import { capture, detection, GOOD_HTML, page } from "./helpers/capture";

const f = (id: string, severity: Finding["severity"] = "major", over: Partial<Finding> = {}): Finding => ({
  id, category: id.startsWith("seo") ? "seo" : id.startsWith("trust") ? "trust" : "design", severity, title: id, evidence: "e", recommendation: "r", confidence: "high", ...over,
});
const byId = (list: Finding[], id: string) => list.find((x) => x.id === id);
const sub = { hasContactChannel: true, phoneE164: "+224600000101", sectorConfidence: 0.95 };

/** Les findings exacts du cas réel examiné : quatre « majeurs » nés d'une même page quasi vide + une méta-description absente. */
const EXAMPLE_COM = [
  f("design.cta"), f("design.navigation"), f("design.structure"), f("seo.h1"), f("seo.meta_description"),
  f(THIN_PAGE_ROOT, "minor"), f("seo.title", "minor"),
];

describe("P2 : faits racines", () => {
  it("relie les constats secondaires d'une page quasi vide au constat principal, sans en supprimer aucun", () => {
    const linked = linkRootFindings(EXAMPLE_COM, 25);
    expect(linked).toHaveLength(EXAMPLE_COM.length); // aucun constat retiré du rapport
    for (const id of ["design.cta", "design.navigation", "design.structure", "seo.h1"]) expect(byId(linked, id)?.rootId, id).toBe(THIN_PAGE_ROOT);
    expect(byId(linked, THIN_PAGE_ROOT)?.rootId).toBeUndefined(); // le fait racine n'est lié à rien
    expect(byId(linked, "seo.meta_description")?.rootId).toBeUndefined(); // problème indépendant : jamais regroupé
    expect(byId(linked, "seo.title")?.rootId).toBeUndefined();
  });

  it("ne modifie pas les constats d'origine (fonction pure)", () => {
    const before = JSON.stringify(EXAMPLE_COM);
    linkRootFindings(EXAMPLE_COM, 25);
    expect(JSON.stringify(EXAMPLE_COM)).toBe(before);
  });

  it("ne relie rien quand la page a assez de contenu : chaque problème reste un problème distinct", () => {
    const linked = linkRootFindings(EXAMPLE_COM, THIN_PAGE_WORDS);
    expect(linked.every((x) => x.rootId === undefined)).toBe(true);
  });

  it("ne relie rien sans constat « contenu très court » (page rendue par JavaScript : le constat est seulement informatif)", () => {
    const jsFindings = [f("design.cta"), f("design.navigation"), f(THIN_PAGE_ROOT, "info")];
    expect(linkRootFindings(jsFindings, 10).every((x) => x.rootId === undefined)).toBe(true);
  });

  it("relie « aucun numéro de téléphone » à « aucun moyen de contact » : le second contient le premier", () => {
    const linked = linkRootFindings([f("trust.contact_method"), f("trust.phone"), f("trust.address")], 400);
    expect(byId(linked, "trust.phone")?.rootId).toBe("trust.contact_method");
    expect(byId(linked, "trust.address")?.rootId).toBeUndefined();
    // sans « moyen de contact » absent, le téléphone manquant reste un problème à part entière
    expect(linkRootFindings([f("trust.phone")], 400)[0]?.rootId).toBeUndefined();
  });

  it("suit la chaîne jusqu'au fait racine final (téléphone → contact → page quasi vide)", () => {
    const linked = linkRootFindings([f("trust.phone"), f("trust.contact_method"), f(THIN_PAGE_ROOT, "minor")], 30);
    expect(byId(linked, "trust.contact_method")?.rootId).toBe(THIN_PAGE_ROOT);
    expect(byId(linked, "trust.phone")?.rootId).toBe(THIN_PAGE_ROOT);
  });

  it("compte les problèmes distincts : un fait racine et ses constats dérivés valent UN problème", () => {
    expect(countDistinctSerious(EXAMPLE_COM)).toBe(5); // avant regroupement : 5 majeurs
    expect(countDistinctSerious(linkRootFindings(EXAMPLE_COM, 25))).toBe(2); // quatre dérivés + la méta-description
    expect(countDistinctSerious([f("a", "minor"), f("b", "info")])).toBe(0);
    expect(countDistinctSerious([f("a", "critical"), f("b", "major")])).toBe(2);
  });

  it("garde le comportement antérieur pour des constats non reliés, même s'ils portent le même identifiant", () => {
    expect(countDistinctSerious([f("x"), f("x"), f("x")])).toBe(3);
  });
});

describe("P2 : priorité commerciale", () => {
  const prio = (findings: Finding[]) => commercialPriority({ classification: "NEEDS_IMPROVEMENT", detection: detection(), findings, subject: sub });

  it("ne compte plus cinq fois le même problème : l'exemple réel passe de 5 constats majeurs à 2 problèmes distincts", () => {
    const before = prio(EXAMPLE_COM);
    expect(before).toMatchObject({ score: 75, level: "high" }); // 50 + 5 × 5 plafonné à +20, plus 5 pour le téléphone
    const after = prio(linkRootFindings(EXAMPLE_COM, 25));
    expect(after.score).toBe(50 + 5 * 2 + 5);
    expect(after.score).toBeLessThan(before.score);
    expect(after.reasons.join(" ")).toMatch(/2 problème\(s\) distinct\(s\)/);
    expect(after.reasons.join(" ")).toMatch(/regroupé/);
  });

  it("ne change rien pour des constats indépendants", () => {
    expect(prio([f("a"), f("b")]).score).toBe(50 + 10 + 5);
    expect(prio(Array.from({ length: 6 }, (_, i) => f(`m${i}`))).score).toBe(75);
  });
});

describe("P3 : seuils de classification", () => {
  const ok = detection();
  const linked = (n: number, ids = ["design.cta", "design.navigation", "design.structure", "seo.h1"]) =>
    linkRootFindings([...ids.slice(0, n).map((id) => f(id)), f(THIN_PAGE_ROOT, "minor")], 25);

  it("une page presque vide ne peut jamais être GOOD ni EXCELLENT, quelle que soit sa note", () => {
    for (const score of [70, 78, 85, 92, 100]) expect(classify(ok, score, linked(3), "high", 25), `note ${score}`).toBe("NEEDS_IMPROVEMENT");
  });

  it("n'abaisse pas une note déjà basse et ne touche pas aux verdicts négatifs", () => {
    expect(classify(ok, 60, linked(3), "high", 25)).toBe("NEEDS_IMPROVEMENT");
    expect(classify(ok, 30, linked(3), "high", 25)).toBe("POOR");
  });

  it("épargne un site réellement simple mais bien construit : peu de mots, mais titre, menu et appel à l'action présents", () => {
    // 40 mots, aucun constat grave : aucun verrou
    expect(classify(ok, 88, [f(THIN_PAGE_ROOT, "minor"), f("design.visuals", "minor")], "high", 40)).toBe("EXCELLENT");
    expect(classify(ok, 74, [f(THIN_PAGE_ROOT, "minor")], "high", 40)).toBe("GOOD");
    // un seul constat grave dérivé ne suffit pas à déclarer la page « quasi vide »
    expect(classify(ok, 80, linked(1), "high", 40)).toBe("GOOD");
  });

  it("épargne aussi une page longue même avec les mêmes constats : le seuil de mots s'applique", () => {
    expect(classify(ok, 80, linkRootFindings([f("design.cta"), f("design.navigation"), f(THIN_PAGE_ROOT, "minor")], 120), "high", 120)).toBe("GOOD");
  });

  it("le seuil de mots est franc : 49 mots est « quasi vide », 50 mots ne l'est plus", () => {
    const l = (w: number) => linkRootFindings([f("design.cta"), f("design.navigation"), f(THIN_PAGE_ROOT, "minor")], w);
    expect(classify(ok, 80, l(THIN_PAGE_WORDS - 1), "high", THIN_PAGE_WORDS - 1)).toBe("NEEDS_IMPROVEMENT");
    expect(classify(ok, 80, l(THIN_PAGE_WORDS), "high", THIN_PAGE_WORDS)).toBe("GOOD");
  });

  it("trop de problèmes graves DISTINCTS empêchent aussi un verdict positif, mais pas deux", () => {
    const distinct = (n: number) => Array.from({ length: n }, (_, i) => f(`seo.d${i}`));
    expect(MAX_DISTINCT_SERIOUS_FOR_POSITIVE).toBe(3);
    expect(classify(ok, 90, distinct(2), "high", 400)).toBe("EXCELLENT");
    expect(classify(ok, 90, distinct(3), "high", 400)).toBe("NEEDS_IMPROVEMENT");
    expect(classify(ok, 75, distinct(3), "high", 400)).toBe("NEEDS_IMPROVEMENT");
  });

  it("des constats dérivés du même fait ne comptent qu'une fois dans ce seuil", () => {
    const derived = linkRootFindings([f("trust.contact_method"), f("trust.phone"), f("seo.d1")], 400);
    expect(classify(ok, 90, derived, "high", 400)).toBe("EXCELLENT"); // 2 problèmes distincts
  });

  it("garde le comportement antérieur quand le nombre de mots n'est pas fourni", () => {
    expect(classify(ok, 92, [])).toBe("EXCELLENT");
    expect(classify(ok, 70, [])).toBe("GOOD");
  });

  it("explique pourquoi un verdict positif est refusé", () => {
    expect(positiveVerdictBlock(linked(3), 25)).toMatch(/quasi vide/i);
    expect(positiveVerdictBlock([f("a"), f("b"), f("c")], 400)).toMatch(/3 problèmes distincts/);
    expect(positiveVerdictBlock([f("a")], 400)).toBeNull();
    expect(positiveVerdictBlock([], null)).toBeNull();
  });
});

describe("P2/P3 : bout en bout sur les règles réelles", () => {
  const NEAR_EMPTY = `<!doctype html><html><head><title>Example Domain</title><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/s.css"></head><body><div><p>This domain is for use in documentation examples without needing permission. Avoid use in operations.</p></div></body></html>`;
  const run = (html: string) => {
    const cap = capture(page(html));
    const categories = scoreCategories(cap);
    const raw = sortFindings(Object.values(categories).flatMap((c) => c.findings));
    return { cap, raw, linked: linkRootFindings(raw, cap.home!.facts.wordCount), overall: overallScore(categories) };
  };

  it("sur une page quasi vide, les constats gradués sont regroupés mais tous conservés, et le verdict positif est refusé", () => {
    const { raw, linked: l, overall } = run(NEAR_EMPTY);
    expect(l.map((x) => x.id)).toEqual(raw.map((x) => x.id)); // rien de supprimé, ordre inchangé
    expect(l.some((x) => x.rootId === THIN_PAGE_ROOT)).toBe(true);
    expect(countDistinctSerious(l)).toBeLessThan(countDistinctSerious(raw));
    expect(classify(detection(), Math.max(overall.score ?? 0, 90), l, "high", run(NEAR_EMPTY).cap.home!.facts.wordCount)).toBe("NEEDS_IMPROVEMENT");
  });

  it("une page complète et bien construite n'est ni regroupée ni bridée", () => {
    const { linked: l, overall, cap } = run(GOOD_HTML);
    expect(l.every((x) => x.rootId === undefined)).toBe(true);
    expect(classify(detection(), overall.score, l, overall.confidence, cap.home!.facts.wordCount)).toMatch(/GOOD|EXCELLENT/);
  });
});
