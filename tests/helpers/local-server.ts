import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";

export type Handler = (req: IncomingMessage, res: ServerResponse) => void;

export interface LocalServer {
  port: number;
  /** Noms d'hôte fictifs → tous résolus vers 127.0.0.1 par `resolver`. */
  resolver: (host: string) => Promise<string[]>;
  url(host: string, path?: string): string;
  close(): Promise<void>;
  server: Server;
}

/**
 * Serveur HTTP local pour les tests : aucun trafic externe. Les noms d'hôte fictifs (`*.fixture.test`)
 * sont résolus vers 127.0.0.1 par un résolveur injecté.
 */
export async function startLocalServer(handler: Handler, opts: { tls?: { key: string; cert: string } } = {}): Promise<LocalServer> {
  const server = opts.tls ? createHttpsServer(opts.tls, handler) : createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const scheme = opts.tls ? "https" : "http";
  return {
    port,
    server,
    resolver: async () => ["127.0.0.1"],
    url: (host, path = "/") => `${scheme}://${host}:${port}${path}`,
    close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}
