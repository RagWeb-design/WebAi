import { describe, expect, it } from "vitest";
import { AGENTS, agentsForZone, getAgent } from "@/agents";
import { JOB_STEPS } from "@/core/jobs";

describe("registre des huit agents", () => {
  it("contient exactement huit agents, numérotés de 1 à 8, sans doublon", () => {
    expect(AGENTS).toHaveLength(8);
    expect(AGENTS.map((a) => a.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(new Set(AGENTS.map((a) => a.id)).size).toBe(8);
  });

  it("ne rattache la zone production qu'à l'agent 8", () => {
    expect(agentsForZone("production").map((a) => a.id)).toEqual(["client-onboarding"]);
  });

  it("garde l'Outreach en A1 : un humain valide toujours l'envoi", () => {
    expect(getAgent("outreach").autonomy).toBe("A1");
  });

  it("couvre chaque étape de tâche exactement une fois (sauf `purge_demo` rattachée au Demo Publisher)", () => {
    const consumed = AGENTS.flatMap((a) => [...a.consumes]);
    for (const step of JOB_STEPS) {
      expect(consumed.filter((s) => s === step), step).toHaveLength(1);
    }
  });

  it("ne produit que des étapes que quelqu'un consomme (pipeline sans impasse)", () => {
    const consumed = new Set(AGENTS.flatMap((a) => [...a.consumes]));
    for (const a of AGENTS) for (const p of a.produces) expect(consumed.has(p), `${a.id} → ${p}`).toBe(true);
  });

  it("enchaîne prospection → audit → recherche → démonstration → publication → brouillon", () => {
    const chain = ["prospector", "website-auditor", "business-research", "website-builder", "demo-publisher"] as const;
    for (let i = 0; i < chain.length - 1; i++) {
      const from = getAgent(chain[i]!);
      const to = getAgent(chain[i + 1]!);
      expect(to.consumes.some((s) => from.produces.includes(s)), `${from.id} → ${to.id}`).toBe(true);
    }
  });
});
