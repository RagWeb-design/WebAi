import { createServer, type Server } from "node:http";

/**
 * Supervision du worker hébergé, sans table ni migration :
 *  - une sonde HTTP locale `/healthz` (sondée par Docker, jamais publiée sur Internet) ;
 *  - un chien de garde : si plus aucune activité (passe ou tâche) pendant `staleMs`, le processus s'arrête avec un code non nul
 *    et le gestionnaire (Docker `restart`, systemd) le relance ; les tâches interrompues reprennent à l'expiration de leur bail ;
 *  - un signal de vie facultatif (`HEARTBEAT_URL`, ex. un service de surveillance) envoyé après chaque passe réussie.
 * Rien de sensible n'est exposé : ni chaîne de connexion, ni identifiant, ni contenu de tâche.
 */
export class WorkerHealth {
  readonly startedAt: number;
  lastActivityAt: number;
  lastOkPassAt: number | null = null;
  passes = 0;
  handled = 0;
  failedPasses = 0;
  consecutiveFailures = 0;

  constructor(private readonly now: () => number = Date.now) {
    this.startedAt = now();
    this.lastActivityAt = this.startedAt;
  }

  /** Une tâche ou une étape vient de se terminer : le worker n'est pas figé. */
  activity(): void { this.lastActivityAt = this.now(); }

  passDone(ok: boolean, handled: number): void {
    this.activity();
    this.passes += 1;
    this.handled += handled;
    if (ok) { this.lastOkPassAt = this.now(); this.consecutiveFailures = 0; } else { this.failedPasses += 1; this.consecutiveFailures += 1; }
  }

  idleMs(): number { return this.now() - this.lastActivityAt; }

  /** Sain : actif récemment, et pas trois passes d'échec d'affilée (base injoignable). */
  isHealthy(staleMs: number): boolean { return this.idleMs() < staleMs && this.consecutiveFailures < 3; }

  snapshot(staleMs: number): Record<string, unknown> {
    return {
      status: this.isHealthy(staleMs) ? "ok" : "degraded",
      uptimeSeconds: Math.round((this.now() - this.startedAt) / 1000),
      idleSeconds: Math.round(this.idleMs() / 1000),
      passes: this.passes,
      handled: this.handled,
      failedPasses: this.failedPasses,
      consecutiveFailures: this.consecutiveFailures,
      lastOkPassSecondsAgo: this.lastOkPassAt === null ? null : Math.round((this.now() - this.lastOkPassAt) / 1000),
    };
  }
}

export function startHealthServer(port: number, health: WorkerHealth, staleMs: number): Server {
  const server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/healthz") {
      res.writeHead(health.isHealthy(staleMs) ? 200 : 503, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(health.snapshot(staleMs)));
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(port);
  server.unref();
  return server;
}

/** Chien de garde : appelle `onStall` si le worker est figé depuis `staleMs` (Chromium ou base bloqués). */
export function startWatchdog(health: WorkerHealth, staleMs: number, onStall: (idleMs: number) => void, checkEveryMs = 30_000): NodeJS.Timeout {
  const timer = setInterval(() => { if (health.idleMs() >= staleMs) onStall(health.idleMs()); }, checkEveryMs);
  timer.unref();
  return timer;
}

/** Signal de vie (HTTPS seulement, 5 s maximum, erreurs ignorées : la surveillance ne doit jamais faire échouer le travail). */
export async function pingHeartbeat(url: string | undefined, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!url || !/^https:\/\//i.test(url)) return false;
  try {
    const r = await fetchImpl(url, { method: "GET", signal: AbortSignal.timeout(5000), redirect: "error" });
    return r.ok;
  } catch {
    return false;
  }
}
