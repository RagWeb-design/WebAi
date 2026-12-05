import { describe, expect, it } from "vitest";
import { runWorkerLoop, type LoopPass } from "@/runners/worker-loop";

/** Boucle du worker externe : reprise après panne, arrêt propre, une passe pour un planificateur. Aucune base ni horloge réelle. */
function fakeClock() {
  let t = 0;
  const sleeps: number[] = [];
  return { now: () => t, sleep: async (ms: number) => { sleeps.push(ms); t += ms; }, sleeps };
}

describe("runWorkerLoop", () => {
  it("--once : une seule passe, les tâches expirées sont d'abord remises en file", async () => {
    const calls: string[] = [];
    const pass: LoopPass = { recover: async () => { calls.push("recover"); return 2; }, handle: async () => { calls.push("handle"); return 3; } };
    const r = await runWorkerLoop(pass, { once: true, intervalMs: 1000, ...fakeClock() });
    expect(calls).toEqual(["recover", "handle"]);
    expect(r).toEqual({ passes: 1, handled: 3, recovered: 2, failedPasses: 0, healthy: true });
  });

  it("--once : une passe en échec est signalée (code de sortie non nul côté planificateur) sans lever d'exception", async () => {
    const r = await runWorkerLoop({ recover: async () => 0, handle: async () => { throw new Error("connexion coupée"); } }, { once: true, intervalMs: 1000, ...fakeClock() });
    expect(r.healthy).toBe(false);
    expect(r.failedPasses).toBe(1);
  });

  it("une panne passagère n'arrête pas la boucle : attente exponentielle bornée, puis reprise", async () => {
    const clock = fakeClock();
    let n = 0;
    const stop = { stop: false };
    const pass: LoopPass = {
      recover: async () => 0,
      handle: async () => { n += 1; if (n <= 3) throw new Error("base injoignable"); if (n === 5) stop.stop = true; return 1; },
    };
    const r = await runWorkerLoop(pass, { once: false, intervalMs: 1000, maxBackoffMs: 5000, ...clock }, stop);
    expect(r.failedPasses).toBe(3);
    expect(r.healthy).toBe(true);
    expect(r.handled).toBe(2);
    expect(clock.sleeps.slice(0, 3)).toEqual([2000, 4000, 5000]); // 1 s × 2, ×4, plafonné à 5 s
    expect(clock.sleeps[3]).toBe(1000); // retour à la cadence normale après le succès
  });

  it("arrêt propre au-delà de la durée maximale (limite d'un job planifié)", async () => {
    const clock = fakeClock();
    const r = await runWorkerLoop({ recover: async () => 0, handle: async () => 0 }, { once: false, intervalMs: 60_000, maxRuntimeMs: 150_000, ...clock });
    expect(r.passes).toBe(3); // t = 0, 60 s, 120 s ; à 180 s la limite de 150 s est dépassée
    expect(clock.sleeps).toEqual([60_000, 60_000, 60_000]);
  });

  it("le signal d'arrêt interrompt le traitement en cours entre deux tâches", async () => {
    const stop = { stop: false };
    let handled = 0;
    const pass: LoopPass = { recover: async () => 0, handle: async (shouldStop) => { while (!shouldStop()) { handled += 1; if (handled === 2) stop.stop = true; } return handled; } };
    const r = await runWorkerLoop(pass, { once: false, intervalMs: 1000, ...fakeClock() }, stop);
    expect(r.handled).toBe(2);
    expect(r.passes).toBe(1);
  });
});
