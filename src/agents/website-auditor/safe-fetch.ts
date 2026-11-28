import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { DnsError, resolvePublicAddresses, systemResolver, UnsafeDestinationError, validateUrlShape, type NetworkPolicy, type Resolver } from "./ssrf";

/**
 * Client HTTP sécurisé de l'auditeur. Il ne fait JAMAIS confiance à l'URL qu'on lui donne :
 *  - validation de la forme puis des adresses résolues, à chaque redirection ;
 *  - connexion à l'adresse validée (pas de seconde résolution : pas de DNS rebinding) ;
 *  - délais, taille décodée, nombre de redirections bornés ;
 *  - aucun cookie, aucun identifiant, aucune exécution de contenu.
 */

export type FetchErrorKind =
  | "invalid_url"
  | "blocked_destination"
  | "dns_not_found"
  | "dns_temporary"
  | "ssl_error"
  | "connection_refused"
  | "connection_reset"
  | "timeout"
  | "too_many_redirects"
  | "network_error";

export interface RedirectHop {
  url: string;
  status: number;
}

export interface FetchSuccess {
  ok: true;
  url: string;
  finalUrl: string;
  status: number;
  headers: Record<string, string>;
  /** Corps décodé (décompressé), éventuellement tronqué. */
  body: Buffer;
  truncated: boolean;
  contentType: string;
  chain: RedirectHop[];
  timings: { ttfbMs: number; totalMs: number };
  bytes: { transferred: number; decoded: number };
  tls?: { protocol: string | null; authorized: boolean; validTo: string | null };
}

export interface FetchFailure {
  ok: false;
  kind: FetchErrorKind;
  message: string;
  url: string;
  chain: RedirectHop[];
  /** Code précis (ex. CERT_HAS_EXPIRED, ENOTFOUND, motif de blocage SSRF). */
  detail?: string;
}

export type FetchResult = FetchSuccess | FetchFailure;

export interface FetchOptions {
  method?: "GET" | "HEAD";
  /** Suivre les redirections (jusqu'à maxRedirects). Faux : renvoie la réponse 3xx telle quelle. */
  follow?: boolean;
  maxBytes?: number;
  timeoutMs?: number;
  accept?: string;
  /** Faux : pas de pause de politesse (sous-ressources d'une page, que tout navigateur charge en parallèle). */
  pace?: boolean;
}

export interface SafeFetcherOptions {
  userAgent: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** Pause minimale entre deux requêtes (politesse). */
  minDelayMs?: number;
  resolver?: Resolver;
  policy?: NetworkPolicy;
}

export const DEFAULT_USER_AGENT = "AIWebAgencyAuditBot/0.1 (audit de présence en ligne ; opposition : répondre à notre message)";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function mapNetworkError(e: unknown): { kind: FetchErrorKind; detail: string; message: string } {
  const code = (e as NodeJS.ErrnoException)?.code ?? "";
  const msg = (e as Error)?.message ?? String(e);
  if (/^(CERT_|DEPTH_ZERO|UNABLE_TO_(VERIFY|GET)|SELF_SIGNED|ERR_TLS_CERT|ERR_SSL|HOSTNAME_MISMATCH|EPROTO)/.test(code) || /certificate|ssl|tls/i.test(msg)) {
    return { kind: "ssl_error", detail: code || "TLS", message: "Erreur de certificat ou de connexion sécurisée." };
  }
  if (code === "ENOTFOUND" || code === "ENODATA") return { kind: "dns_not_found", detail: code, message: "Domaine introuvable." };
  if (code === "EAI_AGAIN") return { kind: "dns_temporary", detail: code, message: "Résolution DNS temporairement indisponible." };
  if (code === "ECONNREFUSED") return { kind: "connection_refused", detail: code, message: "Connexion refusée par le serveur." };
  if (code === "ECONNRESET" || code === "EPIPE" || code === "ERR_STREAM_PREMATURE_CLOSE") {
    return { kind: "connection_reset", detail: code, message: "Connexion interrompue par le serveur." };
  }
  if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT" || code === "ABORT_TIMEOUT") return { kind: "timeout", detail: code, message: "Délai dépassé." };
  return { kind: "network_error", detail: code || "UNKNOWN", message: "Erreur réseau." };
}

export class SafeFetcher {
  private readonly resolver: Resolver;
  private readonly policy: NetworkPolicy;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly maxRedirects: number;
  private readonly minDelayMs: number;
  readonly userAgent: string;
  private lastRequestAt = 0;
  private queue: Promise<void> = Promise.resolve();
  /** Nombre de requêtes émises : plafond de politesse vérifié par l'appelant. */
  public requestCount = 0;

  constructor(opts: SafeFetcherOptions) {
    this.resolver = opts.resolver ?? systemResolver;
    this.policy = opts.policy ?? {};
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.maxBytes = opts.maxBytes ?? 3_000_000;
    this.maxRedirects = opts.maxRedirects ?? 5;
    this.minDelayMs = opts.minDelayMs ?? 300;
    this.userAgent = opts.userAgent;
  }

  /** Valide une destination sans la contacter (utile pour filtrer les sous-ressources du navigateur). */
  async checkDestination(rawUrl: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    try {
      const url = validateUrlShape(rawUrl, this.policy);
      await resolvePublicAddresses(url, this.resolver, this.policy);
      return { ok: true };
    } catch (e) {
      if (e instanceof UnsafeDestinationError) return { ok: false, reason: e.reason };
      if (e instanceof DnsError) return { ok: false, reason: e.kind === "not_found" ? "dns_not_found" : "dns_temporary" };
      return { ok: false, reason: "error" };
    }
  }

  async fetch(rawUrl: string, opts: FetchOptions = {}): Promise<FetchResult> {
    const follow = opts.follow ?? true;
    const chain: RedirectHop[] = [];
    let current = rawUrl;
    for (let hop = 0; hop <= this.maxRedirects; hop++) {
      const res = await this.once(current, opts, chain);
      if (!res.ok) return res;
      const isRedirect = res.status >= 300 && res.status < 400 && res.headers["location"] !== undefined;
      if (!isRedirect || !follow) return { ...res, chain };
      chain.push({ url: current, status: res.status });
      try {
        current = new URL(res.headers["location"]!, current).toString(); // la cible sera revalidée au tour suivant
      } catch {
        return { ok: false, kind: "invalid_url", message: "Redirection vers une URL invalide.", url: current, chain };
      }
    }
    return { ok: false, kind: "too_many_redirects", message: `Plus de ${this.maxRedirects} redirections.`, url: current, chain };
  }

  private async paced(): Promise<void> {
    // sérialise les requêtes et impose une pause minimale entre deux envois
    const turn = this.queue.then(async () => {
      const wait = this.lastRequestAt + this.minDelayMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastRequestAt = Date.now();
    });
    this.queue = turn.catch(() => undefined);
    await turn;
  }

  private async once(rawUrl: string, opts: FetchOptions, chain: RedirectHop[]): Promise<FetchResult> {
    let url: URL;
    let addresses: string[];
    try {
      url = validateUrlShape(rawUrl, this.policy);
      addresses = await resolvePublicAddresses(url, this.resolver, this.policy);
    } catch (e) {
      if (e instanceof UnsafeDestinationError) {
        return { ok: false, kind: e.reason === "invalid_url" ? "invalid_url" : "blocked_destination", message: e.message, url: rawUrl, chain, detail: e.reason };
      }
      if (e instanceof DnsError) {
        return { ok: false, kind: e.kind === "not_found" ? "dns_not_found" : "dns_temporary", message: e.message, url: rawUrl, chain };
      }
      throw e;
    }
    if (opts.pace !== false) await this.paced();
    this.requestCount++;
    return this.send(url, addresses, opts, chain);
  }

  private send(logicalUrl: URL, addresses: string[], opts: FetchOptions, chain: RedirectHop[]): Promise<FetchResult> {
    const maxBytes = opts.maxBytes ?? this.maxBytes;
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    const started = Date.now();
    // Transport de test : un hôte fictif nommé est joint en HTTP clair sur le serveur local (voir NetworkPolicy.fixture).
    const fixtureHost = this.policy.fixture !== undefined && (this.policy.allowPrivateHosts ?? []).some((h) => h.toLowerCase() === logicalUrl.hostname.toLowerCase());
    const url = fixtureHost ? new URL(`http://${logicalUrl.hostname}:${this.policy.fixture!.port}${logicalUrl.pathname}${logicalUrl.search}`) : logicalUrl;
    const isHttps = url.protocol === "https:";
    const logicalHttps = logicalUrl.protocol === "https:";

    // Connexion forcée vers l'adresse validée : le système ne refait jamais de résolution.
    const pinned: LookupFunction = (_host, options, cb) => {
      const list = addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
      if ((options as { all?: boolean }).all) (cb as unknown as (e: null, a: typeof list) => void)(null, list);
      else cb(null, list[0]!.address, list[0]!.family);
    };

    return new Promise<FetchResult>((resolve) => {
      let settled = false;
      const done = (r: FetchResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        resolve(r);
      };
      const fail = (e: unknown) => {
        const m = mapNetworkError(e);
        done({ ok: false, kind: m.kind, message: m.message, url: logicalUrl.toString(), chain, detail: m.detail });
      };

      const requester = isHttps ? httpsRequest : httpRequest;
      const req = requester(
        url,
        {
          method: opts.method ?? "GET",
          lookup: pinned,
          agent: false,
          // un certificat invalide est un RÉSULTAT d'audit, jamais un obstacle à contourner
          ...(isHttps ? { rejectUnauthorized: true, servername: url.hostname } : {}),
          headers: {
            "user-agent": this.userAgent,
            accept: opts.accept ?? "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
            "accept-language": "fr,en;q=0.5",
            "accept-encoding": "gzip, deflate, br",
            connection: "close",
          },
        },
        (res: IncomingMessage) => {
          const ttfbMs = Date.now() - started;
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
          const status = res.statusCode ?? 0;
          let transferred = 0;
          res.on("data", (c: Buffer) => (transferred += c.length));

          const enc = (headers["content-encoding"] ?? "").toLowerCase();
          const source =
            enc === "gzip" || enc === "x-gzip" ? res.pipe(createGunzip())
            : enc === "deflate" ? res.pipe(createInflate())
            : enc === "br" ? res.pipe(createBrotliDecompress())
            : res;
          source.on("error", fail);
          res.on("error", fail);

          const chunks: Buffer[] = [];
          let decoded = 0;
          let truncated = false;
          const finish = () => {
            const tlsSocket = res.socket as unknown as { getProtocol?: () => string | null; authorized?: boolean; getPeerCertificate?: () => { valid_to?: string } };
            done({
              ok: true,
              url: logicalUrl.toString(),
              finalUrl: logicalUrl.toString(),
              status,
              headers,
              body: Buffer.concat(chunks),
              truncated,
              contentType: (headers["content-type"] ?? "").toLowerCase(),
              chain,
              timings: { ttfbMs, totalMs: Date.now() - started },
              bytes: { transferred, decoded },
              ...(fixtureHost && logicalHttps
                ? { tls: { protocol: "TLSv1.3 (fixture)", authorized: true, validTo: null } }
                : isHttps
                  ? { tls: { protocol: tlsSocket.getProtocol?.() ?? null, authorized: tlsSocket.authorized === true, validTo: tlsSocket.getPeerCertificate?.().valid_to ?? null } }
                  : {}),
            });
          };
          source.on("data", (c: Buffer) => {
            if (truncated) return;
            if (decoded + c.length > maxBytes) {
              // limite de taille atteinte (protège aussi des bombes de décompression) : on garde le début
              chunks.push(c.subarray(0, maxBytes - decoded));
              decoded = maxBytes;
              truncated = true;
              res.destroy();
              source.destroy();
              finish();
              return;
            }
            chunks.push(c);
            decoded += c.length;
          });
          source.on("end", finish);
          source.on("close", () => {
            if (truncated) finish();
          });
        },
      );
      req.on("error", fail);
      const deadline = setTimeout(() => {
        const err = Object.assign(new Error("Délai dépassé."), { code: "ABORT_TIMEOUT" });
        req.destroy(err);
        fail(err);
      }, timeoutMs);
      req.end();
    });
  }
}
