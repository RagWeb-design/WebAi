import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkerHealth, pingHeartbeat, startHealthServer, startWatchdog } from "@/runners/worker-health";

/** Supervision du worker hébergé : sonde de santé, chien de garde, signal de vie. Horloge simulée, aucun réseau. */
afterEach(() => { vi.useRealTimers(); });

describe("WorkerHealth", () => {
  it("sain tant qu'il y a de l'activité ; figé au-delà du délai ; dégradé après trois échecs de passe d'affilée", () => {
    let t = 0;
    const h = new WorkerHealth(() => t);
    expect(h.isHealthy(60_000)).toBe(true);
    t = 59_000; expect(h.isHealthy(60_000)).toBe(true);
    t = 61_000; expect(h.isHealthy(60_000)).toBe(false); // plus aucune activité
    h.activity(); expect(h.isHealthy(60_000)).toBe(true);
    h.passDone(false, 0); h.passDone(false, 0);
    expect(h.isHealthy(60_000)).toBe(true);
    h.passDone(false, 0);
    expect(h.isHealthy(60_000)).toBe(false); // base injoignable : dégradé, mais pas figé
    h.passDone(true, 4);
    expect(h.isHealthy(60_000)).toBe(true);
    expect(h.snapshot(60_000)).toMatchObject({ status: "ok", passes: 4, handled: 4, failedPasses: 3, consecutiveFailures: 0 });
  });

  it("l'instantané ne contient aucune donnée sensible", () => {
    const text = JSON.stringify(new WorkerHealth().snapshot(1000));
    expect(text).not.toMatch(/postgres|password|mot de passe|DATABASE_URL|secret/i);
  });
});

describe("startWatchdog", () => {
  it("déclenche l'arrêt quand le worker est figé, pas quand il travaille", () => {
    vi.useFakeTimers();
    let t = 0;
    const h = new WorkerHealth(() => t);
    const stalled = vi.fn();
    startWatchdog(h, 120_000, stalled, 30_000);
    t = 100_000; vi.advanceTimersByTime(30_000);
    expect(stalled).not.toHaveBeenCalled();
    h.activity(); // une tâche vient de se terminer
    t = 200_000; vi.advanceTimersByTime(30_000);
    expect(stalled).not.toHaveBeenCalled();
    t = 240_000; vi.advanceTimersByTime(30_000); // 120 s sans activité
    expect(stalled).toHaveBeenCalledTimes(1);
  });
});

describe("startHealthServer", () => {
  it("/healthz répond 200 puis 503 quand le worker est figé ; toute autre route : 404", async () => {
    let t = 0;
    const h = new WorkerHealth(() => t);
    const server = startHealthServer(0, h, 60_000);
    await new Promise<void>((r) => server.once("listening", () => r()));
    const port = (server.address() as { port: number }).port;
    try {
      const ok = await fetch(`http://127.0.0.1:${port}/healthz`);
      expect(ok.status).toBe(200);
      t = 120_000;
      expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(503);
      expect((await fetch(`http://127.0.0.1:${port}/autre`)).status).toBe(404);
    } finally { server.close(); }
  });
});

describe("pingHeartbeat", () => {
  it("n'appelle que des URL HTTPS ; une erreur réseau ne fait jamais échouer le worker", async () => {
    const calls: string[] = [];
    const okFetch = (async (u: string) => { calls.push(u); return { ok: true } as Response; }) as unknown as typeof fetch;
    expect(await pingHeartbeat(undefined, okFetch)).toBe(false);
    expect(await pingHeartbeat("http://exemple.test/ping", okFetch)).toBe(false);
    expect(calls).toEqual([]);
    expect(await pingHeartbeat("https://exemple.test/ping", okFetch)).toBe(true);
    const badFetch = (async () => { throw new Error("réseau coupé"); }) as unknown as typeof fetch;
    expect(await pingHeartbeat("https://exemple.test/ping", badFetch)).toBe(false);
  });
});
