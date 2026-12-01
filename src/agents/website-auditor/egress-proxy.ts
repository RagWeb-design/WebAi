import { connect as netConnect, isIP, type Socket } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { UnsafeDestinationError, type EgressProxyConfig } from "./ssrf";

/**
 * Transport « sortie par proxy » : CONNECT HTTP vers un proxy LOCAL, puis TLS de bout en bout (vérifié) à travers le tunnel.
 *
 * Ce que ce mode NE PEUT PAS faire : valider l'adresse IP contactée (le proxy résout le nom lui-même et ne la communique pas) ni
 * observer le certificat du site (le proxy de cet environnement intercepte TLS). Il le compense par une liste fermée de noms
 * d'hôte exacts, vérifiée ICI avant toute connexion. Un refus du proxy (403/407) n'est jamais réessayé ni contourné.
 */

export type EgressErrorKind = "denied" | "unavailable" | "busy" | "upstream" | "protocol" | "timeout";

export class EgressError extends Error {
  constructor(
    public readonly kind: EgressErrorKind,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "EgressError";
  }
}

export class InvalidEgressConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidEgressConfigError";
  }
}

export interface NormalizedEgress {
  proxyHost: string;
  proxyPort: number;
  allowed: ReadonlySet<string>;
  ca: string | undefined;
  maxConcurrent: number;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const MAX_ALLOWED_HOSTS = 8;
const MAX_HEADER_BYTES = 8192;

/** Valide la configuration : proxy en boucle locale sans identifiants, liste d'hôtes exacts non vide, jamais d'adresse IP ni de joker. */
export function normalizeEgress(cfg: EgressProxyConfig): NormalizedEgress {
  let u: URL;
  try {
    u = new URL(cfg.url);
  } catch {
    throw new InvalidEgressConfigError("URL du proxy invalide.");
  }
  if (u.protocol !== "http:") throw new InvalidEgressConfigError("Le proxy doit être joint en http:// (CONNECT), sur la boucle locale.");
  if (u.username !== "" || u.password !== "") throw new InvalidEgressConfigError("Identifiants dans l'URL du proxy refusés.");
  if (!LOOPBACK.has(u.hostname.toLowerCase())) throw new InvalidEgressConfigError("Le proxy doit être sur la boucle locale (127.0.0.1) : aucun proxy externe.");
  if (u.pathname !== "/" || u.search !== "" || u.hash !== "") throw new InvalidEgressConfigError("URL du proxy : aucun chemin attendu.");
  const port = Number(u.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new InvalidEgressConfigError("Port du proxy invalide.");
  if (cfg.allowedHosts.length === 0) throw new InvalidEgressConfigError("Liste d'hôtes autorisés vide : le mode proxy exige des noms d'hôte explicites.");
  if (cfg.allowedHosts.length > MAX_ALLOWED_HOSTS) throw new InvalidEgressConfigError(`Trop d'hôtes autorisés (max ${MAX_ALLOWED_HOSTS}).`);
  const allowed = new Set<string>();
  for (const raw of cfg.allowedHosts) {
    const h = raw.trim().toLowerCase().replace(/\.$/, "");
    if (h.includes("*") || h.includes("/") || h.includes(":") || h.includes("@") || isIP(h) !== 0 || !HOSTNAME.test(h)) {
      throw new InvalidEgressConfigError(`Hôte autorisé invalide (nom de domaine exact attendu, ni joker ni adresse IP) : ${raw.slice(0, 60)}`);
    }
    allowed.add(h);
  }
  const maxConcurrent = Math.max(1, Math.min(cfg.maxConcurrent ?? 4, 8));
  return { proxyHost: u.hostname === "localhost" ? "127.0.0.1" : u.hostname.replace(/^\[|\]$/g, ""), proxyPort: port, allowed, ca: cfg.ca, maxConcurrent };
}

/**
 * La destination doit être en HTTPS sur le port 443 et son nom d'hôte (tel que normalisé par URL : minuscules, punycode) doit figurer
 * EXACTEMENT dans la liste. Aucune règle de sous-domaine : `www.x.com` et `x.com` sont deux entrées distinctes.
 */
export function assertHostAllowed(url: URL, e: NormalizedEgress): void {
  if (url.protocol !== "https:") throw new UnsafeDestinationError("blocked_scheme", "Mode proxy : HTTPS uniquement.");
  const port = url.port === "" ? 443 : Number(url.port);
  if (port !== 443) throw new UnsafeDestinationError("blocked_port", `Mode proxy : port refusé : ${port}`);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!e.allowed.has(host)) throw new UnsafeDestinationError("egress_host_not_allowed", `Hôte hors de la liste autorisée du mode proxy : ${host}`);
}

function readConnectResponse(socket: Socket, deadlineMs: number): Promise<{ status: number; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => done(new EgressError("timeout", "Le proxy n'a pas répondu à temps.")), deadlineMs);
    const done = (err: Error | null, value?: { status: number; rest: Buffer }) => {
      clearTimeout(timer);
      socket.removeListener("data", onData);
      socket.removeListener("error", onError);
      socket.removeListener("close", onClose);
      if (err) reject(err);
      else resolve(value!);
    };
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      const end = buf.indexOf("\r\n\r\n");
      if (end === -1 ? buf.length > MAX_HEADER_BYTES : end > MAX_HEADER_BYTES) return done(new EgressError("protocol", "Réponse du proxy trop volumineuse."));
      if (end === -1) return;
      const head = buf.subarray(0, end).toString("latin1");
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(head);
      if (!m) return done(new EgressError("protocol", "Réponse du proxy illisible."));
      done(null, { status: Number(m[1]), rest: buf.subarray(end + 4) });
    };
    const onError = (e: NodeJS.ErrnoException) => done(new EgressError("unavailable", `Proxy de sortie indisponible (${e.code ?? e.message}).`));
    const onClose = () => done(new EgressError("protocol", "Le proxy a fermé la connexion sans réponse."));
    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("close", onClose);
  });
}

/** Ouvre le tunnel CONNECT puis la session TLS vérifiée (nom d'hôte et chaîne). Le budget de temps couvre les deux étapes. */
export async function openTunnel(e: NormalizedEgress, host: string, timeoutMs: number): Promise<TLSSocket> {
  const started = Date.now();
  const left = () => Math.max(1, timeoutMs - (Date.now() - started));
  const raw = await new Promise<Socket>((resolve, reject) => {
    const s = netConnect({ host: e.proxyHost, port: e.proxyPort });
    const timer = setTimeout(() => { s.destroy(); reject(new EgressError("unavailable", "Connexion au proxy : délai dépassé.")); }, left());
    s.once("connect", () => { clearTimeout(timer); resolve(s); });
    s.once("error", (err: NodeJS.ErrnoException) => { clearTimeout(timer); reject(new EgressError("unavailable", `Proxy de sortie indisponible (${err.code ?? err.message}).`)); });
  });
  try {
    raw.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\nProxy-Connection: close\r\n\r\n`);
    const { status, rest } = await readConnectResponse(raw, left());
    if (status === 403 || status === 407) throw new EgressError("denied", "Accès refusé par la politique de sortie du proxy : hôte non autorisé dans cet environnement.", status);
    if (status === 429 || status === 503) throw new EgressError("busy", `Proxy de sortie occupé (${status}).`, status);
    if (status === 502 || status === 504) throw new EgressError("upstream", `Le proxy n'a pas pu joindre le site (${status}).`, status);
    if (status !== 200) throw new EgressError("protocol", `Réponse inattendue du proxy (${status}).`, status);
    if (rest.length > 0) throw new EgressError("protocol", "Données inattendues avant la négociation TLS.");
    return await new Promise<TLSSocket>((resolve, reject) => {
      const t = tlsConnect({
        socket: raw, servername: host, rejectUnauthorized: true, minVersion: "TLSv1.2", ALPNProtocols: ["http/1.1"], ...(e.ca ? { ca: e.ca } : {}),
      });
      t.once("close", () => raw.destroy()); // fermer le tunnel TLS ferme aussi la connexion TCP vers le proxy (jamais de connexion orpheline)
      const timer = setTimeout(() => { t.destroy(); reject(Object.assign(new Error("Délai dépassé."), { code: "ABORT_TIMEOUT" })); }, left());
      t.once("secureConnect", () => {
        clearTimeout(timer);
        if (!t.authorized) { t.destroy(); reject(Object.assign(new Error(String(t.authorizationError)), { code: String(t.authorizationError) })); return; }
        resolve(t);
      });
      t.once("error", (err) => { clearTimeout(timer); reject(err); });
    });
  } catch (err) {
    raw.destroy();
    throw err;
  }
}

/** Limite de connexions simultanées au proxy (il refuse en 429 au-delà d'un certain nombre). */
export class Semaphore {
  private active = 0;
  private waiters: (() => void)[] = [];
  constructor(private readonly max: number) {}
  async acquire(): Promise<() => void> {
    if (this.active >= this.max) await new Promise<void>((r) => this.waiters.push(r));
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      this.waiters.shift()?.();
    };
  }
}

/**
 * Sonde de vérification de la politique du proxy : envoie UNIQUEMENT une demande CONNECT vers `authority` (« hôte:port »), lit la
 * ligne d'état, puis ferme aussitôt. Aucune donnée n'est envoyée dans un tunnel. Sert à constater qu'une destination interne est refusée.
 */
export async function probeConnect(e: NormalizedEgress, authority: string, timeoutMs = 10_000): Promise<{ status: number | null; error: string | null }> {
  if (!/^[A-Za-z0-9.:\[\]-]{1,80}$/.test(authority)) return { status: null, error: "authority_invalid" };
  return new Promise((resolve) => {
    const s = netConnect({ host: e.proxyHost, port: e.proxyPort });
    let settled = false;
    const finish = (r: { status: number | null; error: string | null }) => {
      if (settled) return;
      settled = true;
      s.destroy();
      resolve(r);
    };
    s.setTimeout(timeoutMs, () => finish({ status: null, error: "timeout" }));
    s.once("error", (err: NodeJS.ErrnoException) => finish({ status: null, error: err.code ?? err.message }));
    s.once("connect", () => s.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Connection: close\r\n\r\n`));
    let buf = "";
    s.on("data", (d) => {
      buf += d.toString("latin1");
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(buf);
      if (m) finish({ status: Number(m[1]), error: null });
      else if (buf.length > 512) finish({ status: null, error: "protocol" });
    });
  });
}
