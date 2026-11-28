import { describe, expect, it } from "vitest";
import { hashInput, idempotencyKey, stableStringify, stepsForZones } from "@/core/jobs";

describe("empreintes et clés d'idempotence", () => {
  it("donne le même JSON quel que soit l'ordre des clés", () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe(stableStringify({ a: { c: 3, d: 2 }, b: 1 }));
  });

  it("ignore les valeurs undefined", () => {
    expect(hashInput({ a: 1, b: undefined })).toBe(hashInput({ a: 1 }));
  });

  it("change quand l'entrée, l'étape, le prospect ou la version changent", () => {
    const base = { leadId: "l1", step: "audit" as const, input: { url: "https://a.test" }, version: "1" };
    const k = idempotencyKey(base);
    expect(idempotencyKey(base)).toBe(k);
    expect(idempotencyKey({ ...base, input: { url: "https://b.test" } })).not.toBe(k);
    expect(idempotencyKey({ ...base, step: "research" })).not.toBe(k);
    expect(idempotencyKey({ ...base, leadId: "l2" })).not.toBe(k);
    expect(idempotencyKey({ ...base, version: "2" })).not.toBe(k);
  });
});

describe("zonage des étapes", () => {
  it("n'expose jamais `provision` aux zones prospection et préparation", () => {
    const steps = stepsForZones(["prospecting", "preparation"]);
    expect(steps).not.toContain("provision");
    expect(steps).toContain("prepare_package");
    expect(steps).toContain("discover");
  });

  it("réserve `provision` à la zone production", () => {
    expect(stepsForZones(["production"])).toEqual(["provision"]);
  });
});
