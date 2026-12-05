import { describe, expect, it } from "vitest";
import { runTick } from "@/runners/tick";
import type { JobReport } from "@/runners/worker";

/** Passe de traitement déclenchée par le planificateur : budget de temps, reprise des baux, compteurs seulement. Horloge simulée. */
const job = (outcome: JobReport["outcome"]): JobReport => ({ jobId: "j", step: "audit", outcome });

function clock() {
  let t = 0;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

describe("runTick", () => {
  it("traite les tâches jusqu'à épuisement de la file, après avoir remis en file les baux expirés", async () => {
    const c = clock();
    const queue: (JobReport | null)[] = [job("done"), job("done"), job("retry"), null];
    const r = await runTick({ recover: async () => 2, next: async () => { c.advance(1000); return queue.shift() ?? null; }, now: c.now }, { budgetMs: 240_000, minRemainingMs: 75_000 });
    expect(r).toMatchObject({ recovered: 2, handled: 3, byOutcome: { done: 2, retry: 1 }, stoppedBy: "empty" });
  });

  it("file vide : une passe très courte, aucune tâche", async () => {
    const r = await runTick({ recover: async () => 0, next: async () => null }, { budgetMs: 240_000, minRemainingMs: 75_000 });
    expect(r).toMatchObject({ recovered: 0, handled: 0, stoppedBy: "empty" });
  });

  it("ne démarre pas une nouvelle tâche quand il reste trop peu de temps (la fonction serait coupée en plein travail)", async () => {
    const c = clock();
    let started = 0;
    const r = await runTick({ recover: async () => 0, next: async () => { started += 1; c.advance(100_000); return job("done"); }, now: c.now }, { budgetMs: 240_000, minRemainingMs: 75_000 });
    // t=0 : reste 240 s → tâche 1 (fin à 100 s) ; reste 140 s → tâche 2 (fin à 200 s) ; reste 40 s < 75 s → arrêt
    expect(started).toBe(2);
    expect(r).toMatchObject({ handled: 2, stoppedBy: "budget" });
  });

  it("le résultat ne contient que des compteurs, aucune donnée de tâche", async () => {
    const r = await runTick({ recover: async () => 0, next: (() => { let n = 0; return async () => (n++ === 0 ? { jobId: "secret-id", step: "audit", outcome: "failed", error: "détail interne" } as JobReport : null); })() }, { budgetMs: 1000, minRemainingMs: 0 });
    expect(JSON.stringify(r)).not.toMatch(/secret-id|détail interne/);
  });
});
