import { describe, expect, it } from "vitest";
import {
  CATEGORY_WEIGHTS, MIN_CATEGORY_COVERAGE, classify, commercialPriority, overallScore, scoreCategories, scoreCategory, sortFindings,
} from "@/agents/website-auditor/scoring";
import type { CheckOutcome, Finding } from "@/agents/website-auditor/types";
import { browserOk, capture, detection, GOOD_HTML, page, subject } from "./helpers/capture";

const o = (id: string, weight: number, status: CheckOutcome["status"]): CheckOutcome => ({ id, category: "seo", weight, status });
const f = (severity: Finding["severity"], id = "x"): Finding => ({ id, category: "seo", severity, title: "t", evidence: "e", recommendation: "r", confidence: "high" });

describe("pondérations", () => {
  it("totalisent 100 : design 25, mobile 20, performance 20, SEO 15, confiance 20", () => {
    expect(CATEGORY_WEIGHTS).toEqual({ design: 25, mobile: 20, performance: 20, seo: 15, trust: 20 });
    expect(Object.values(CATEGORY_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
  });
});

describe("score d'une catégorie", () => {
  it("vaut 100 quand tout est conforme et 0 quand tout échoue", () => {
    expect(scoreCategory("seo", [o("a", 60, "pass"), o("b", 40, "pass")]).score).toBe(100);
    expect(scoreCategory("seo", [o("a", 60, "fail"), o("b", 40, "fail")]).score).toBe(0);
  });

  it("compte un contrôle partiel pour moitié", () => {
    expect(scoreCategory("seo", [o("a", 50, "partial"), o("b", 50, "pass")]).score).toBe(75);
  });

  it("EXCLUT les contrôles inconnus du calcul au lieu de les pénaliser", () => {
    const withUnknown = scoreCategory("seo", [o("a", 50, "pass"), o("b", 30, "unknown"), o("c", 20, "fail")]);
    expect(withUnknown.score).toBe(71); // 50 / (50 + 20), et non 50 / 100
    expect(withUnknown.coverage).toBe(0.7);
    // la même catégorie sans le contrôle inconnu donne le même résultat par proportion
    expect(scoreCategory("seo", [o("a", 50, "pass"), o("c", 20, "fail")]).score).toBe(71);
  });

  it("ne note pas une catégorie insuffisamment vérifiée", () => {
    const r = scoreCategory("seo", [o("a", 30, "fail"), o("b", 70, "unknown")]);
    expect(r.coverage).toBeLessThan(MIN_CATEGORY_COVERAGE);
    expect(r.score).toBeNull();
    expect(r.evaluated).toBe(false);
    expect(r.confidence).toBe("low");
  });

  it("conserve les constats même si la catégorie n'est pas notée", () => {
    const outcome: CheckOutcome = { ...o("a", 30, "fail"), finding: { severity: "major", title: "T", evidence: "E", recommendation: "R", confidence: "high" } };
    const r = scoreCategory("seo", [outcome, o("b", 70, "unknown")]);
    expect(r.findings).toEqual([{ id: "a", category: "seo", severity: "major", title: "T", evidence: "E", recommendation: "R", confidence: "high" }]);
  });

  it("indique la confiance selon la part vérifiée", () => {
    expect(scoreCategory("seo", [o("a", 100, "pass")]).confidence).toBe("high");
    expect(scoreCategory("seo", [o("a", 70, "pass"), o("b", 30, "unknown")]).confidence).toBe("medium");
    expect(scoreCategory("seo", [o("a", 45, "pass"), o("b", 55, "unknown")]).confidence).toBe("low");
  });
});

describe("score global", () => {
  it("est déterministe : mêmes observations, même résultat", () => {
    const run = () => {
      const cats = scoreCategories(capture(page(GOOD_HTML)));
      return { cats, overall: overallScore(cats) };
    };
    expect(run()).toEqual(run());
  });

  it("note un site complet très haut et un site pauvre bas", () => {
    const good = overallScore(scoreCategories(capture(page(GOOD_HTML))));
    expect(good.score).toBeGreaterThanOrEqual(90);
    const poor = overallScore(scoreCategories(capture(page("<html><body><font>Bonjour</font></body></html>"), {
      browser: browserOk({ mobile: { horizontalOverflow: true, scrollWidth: 1200, overflowingElements: 8, text: { chars: 800, smallChars: 700, medianFontPx: 10 }, interactive: { total: 8, small: 8 }, images: { total: 2, widerThanViewport: 2, oversized: [] }, nav: { visibleLinks: 0, menuToggle: false, hasNavElement: false } },
        desktop: { text: { chars: 800, smallChars: 0, medianFontPx: 10 }, contrast: { sampled: 30, failing: 25 }, palette: { distinctColors: 22 }, ctaAboveFold: 0 } }),
      stylesheets: { checked: 0, mediaQueries: 0 }, linkCheck: { checked: 6, broken: [1, 2, 3, 4].map((i) => ({ url: `https://exemple.fixture.test/${i}`, status: 404, kind: null })), skippedReason: null },
    })));
    expect(poor.score).not.toBeNull();
    expect(poor.score as number).toBeLessThan(40);
  });

  it("ne pénalise pas l'absence de navigateur : les catégories non vérifiables sont exclues et la note est renormalisée", () => {
    const cats = scoreCategories(capture(page(GOOD_HTML), { browser: { ok: false, reason: "error", message: "Chromium indisponible" } }));
    expect(cats.mobile.evaluated).toBe(false); // viewport + CSS = 25 % seulement
    expect(cats.performance.evaluated).toBe(false);
    const overall = overallScore(cats);
    expect(overall.score).not.toBeNull();
    expect(overall.score as number).toBeGreaterThanOrEqual(85); // un site correct reste noté correct
    expect(overall.evaluatedWeight).toBeLessThan(100);
    expect(overall.confidence).toBe("medium"); // 60 points vérifiés : note prudente mais exploitable
  });

  it("note avec une confiance faible quand peu de catégories sont vérifiables, et renvoie null sous le seuil", () => {
    const base = scoreCategories(capture(page(GOOD_HTML)));
    const only = (keep: ("design" | "seo" | "trust" | "mobile" | "performance")[]) =>
      Object.fromEntries((Object.keys(base) as (keyof typeof base)[]).map((k) => [k, keep.includes(k) ? base[k] : { ...base[k], evaluated: false, score: null }])) as typeof base;
    const two = overallScore(only(["design", "seo"])); // 40 points : noté, prudemment
    expect(two.score).not.toBeNull();
    expect(two.confidence).toBe("low");
    expect(overallScore(only(["seo"])).score).toBeNull(); // 15 points : trop peu
  });

  it("renvoie null (et non 0) quand trop peu a pu être évalué", () => {
    const empty = scoreCategories(capture(page('<html><head><title>App</title></head><body><div id="root"></div><script src="/b.js"></script></body></html>'), {
      browser: { ok: false, reason: "error", message: "x" }, stylesheets: { checked: 0, mediaQueries: 0 }, robots: { fetched: false, status: null, policy: { present: false, groups: [], sitemaps: [] } }, sitemap: { checked: false, exists: null }, linkCheck: { checked: 0, broken: [], skippedReason: "x" },
    }));
    expect(overallScore(empty).score === null || (overallScore(empty).evaluatedWeight ?? 0) >= 35).toBe(true);
    const none = { design: { ...empty.design, evaluated: false, score: null }, mobile: { ...empty.mobile, evaluated: false, score: null }, performance: { ...empty.performance, evaluated: false, score: null }, seo: { ...empty.seo, evaluated: false, score: null }, trust: { ...empty.trust, evaluated: false, score: null } };
    expect(overallScore(none)).toMatchObject({ score: null, evaluatedWeight: 0, confidence: "low" });
  });

  it("trie les constats du plus grave au moins grave", () => {
    expect(sortFindings([f("info", "a"), f("minor", "b"), f("critical", "c"), f("major", "d")]).map((x) => x.severity)).toEqual(["critical", "major", "minor", "info"]);
  });
});

describe("classification commerciale", () => {
  const ok = detection();
  it.each([[95, "EXCELLENT"], [85, "EXCELLENT"], [84, "GOOD"], [70, "GOOD"], [69, "NEEDS_IMPROVEMENT"], [45, "NEEDS_IMPROVEMENT"], [44, "POOR"], [0, "POOR"]] as const)(
    "note %i → %s", (score, expected) => {
      expect(classify(ok, score, [])).toBe(expected);
    },
  );

  it("rétrograde un site bien noté qui a un problème critique", () => {
    expect(classify(ok, 92, [f("critical")])).toBe("NEEDS_IMPROVEMENT");
    expect(classify(ok, 75, [f("critical")])).toBe("NEEDS_IMPROVEMENT");
    expect(classify(ok, 50, [f("critical")])).toBe("NEEDS_IMPROVEMENT");
    expect(classify(ok, 30, [f("critical")])).toBe("POOR");
  });

  it("n'attribue jamais un verdict positif sans preuves suffisantes (confiance faible)", () => {
    expect(classify(ok, 92, [], "low")).toBe("UNREACHABLE");
    expect(classify(ok, 75, [], "low")).toBe("UNREACHABLE");
    expect(classify(ok, 92, [], "medium")).toBe("EXCELLENT");
    // un verdict négatif repose sur des problèmes constatés : il reste possible avec une confiance faible
    expect(classify(ok, 30, [], "low")).toBe("POOR");
    expect(classify(ok, 60, [], "low")).toBe("NEEDS_IMPROVEMENT");
  });

  it("distingue absence de site, site inaccessible et analyse impossible", () => {
    expect(classify(detection({ status: "no_website" }), null, [])).toBe("NO_WEBSITE");
    expect(classify(detection({ status: "social_only" }), null, [])).toBe("NO_WEBSITE");
    for (const status of ["unreachable", "http_error", "blocked_robots", "blocked_destination", "not_html"] as const) expect(classify(detection({ status }), null, [])).toBe("UNREACHABLE");
    expect(classify(ok, null, [])).toBe("UNREACHABLE"); // page lue mais trop peu évaluable
  });
});

describe("priorité commerciale", () => {
  const sub: { hasContactChannel: boolean; phoneE164: string | null; sectorConfidence: number } = { hasContactChannel: true, phoneE164: "+224600000101", sectorConfidence: 0.95 };
  const prio = (classification: Parameters<typeof commercialPriority>[0]["classification"], findings: Finding[] = [], over: Partial<typeof sub> = {}, det = ok()) =>
    commercialPriority({ classification, detection: det, findings, subject: { ...sub, ...over } });
  function ok() { return detection(); }

  it("place un prospect sans site et joignable en priorité très élevée", () => {
    const p = prio("NO_WEBSITE", [], {}, detection({ status: "no_website" }));
    expect(p).toMatchObject({ level: "very_high", score: 95 });
    expect(p.reasons.join(" ")).toMatch(/Aucun site/);
  });

  it("baisse la priorité d'un prospect impossible à joindre ou au secteur incertain", () => {
    expect(prio("NO_WEBSITE", [], { hasContactChannel: false, phoneE164: null }, detection({ status: "no_website" }))).toMatchObject({ level: "high", score: 65 });
    expect(prio("NO_WEBSITE", [], { sectorConfidence: 0.4 }, detection({ status: "no_website" }))).toMatchObject({ score: 85, level: "very_high" });
    expect(prio("NO_WEBSITE", [], { hasContactChannel: false, phoneE164: null, sectorConfidence: 0.4 }, detection({ status: "no_website" }))).toMatchObject({ score: 55, level: "medium" });
  });

  it("dépend des problèmes réellement constatés", () => {
    expect(prio("POOR", [f("major"), f("critical")])).toMatchObject({ level: "very_high", score: 85 });
    expect(prio("NEEDS_IMPROVEMENT", [f("minor")])).toMatchObject({ level: "medium", score: 55 }); // aucun problème majeur : pas de priorité élevée
    expect(prio("NEEDS_IMPROVEMENT", [f("major"), f("major")])).toMatchObject({ level: "high", score: 65 });
    expect(prio("NEEDS_IMPROVEMENT", Array.from({ length: 6 }, () => f("major")))).toMatchObject({ level: "high", score: 75 }); // plafonné : jamais « très élevée »
    expect(prio("GOOD")).toMatchObject({ level: "low" });
    expect(prio("EXCELLENT")).toMatchObject({ level: "low", score: 10 });
  });

  it("traite un site cassé comme une opportunité mais une analyse impossible comme neutre", () => {
    const broken = prio("UNREACHABLE", [], {}, detection({ status: "unreachable", errorKind: "dns_not_found" }));
    expect(broken).toMatchObject({ level: "high", score: 75 });
    expect(prio("UNREACHABLE", [], {}, detection({ status: "unreachable", errorKind: "timeout" }))).toMatchObject({ level: "low", score: 20 });
    expect(prio("UNREACHABLE", [], {}, detection({ status: "blocked_robots", errorKind: "robots_disallow" })).reasons.join(" ")).toMatch(/n'est PAS jugé mauvais/);
  });

  it("reste borné entre 0 et 100", () => {
    const p = prio("EXCELLENT", [], { hasContactChannel: false, phoneE164: null, sectorConfidence: 0 });
    expect(p.score).toBe(0);
    expect(p.level).toBe("low");
  });
});

describe("cohérence des sujets de test", () => {
  it("le sujet de référence est joignable par téléphone", () => {
    expect(subject().phoneE164).toBe("+224600000101");
  });
});
