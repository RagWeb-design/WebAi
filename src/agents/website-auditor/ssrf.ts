import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Protection contre les attaques SSRF : l'auditeur ne doit jamais devenir un moyen d'atteindre une ressource
 * interne. Toute destination est validée AVANT la connexion (forme de l'URL), puis APRÈS résolution DNS
 * (adresses IP), à chaque redirection. Le client HTTP se connecte ensuite à l'adresse validée, jamais à
 * une résolution ultérieure (voir safe-fetch.ts : pas de fenêtre pour un « DNS rebinding »).
 */

export type BlockReason =
  | "invalid_url"
  | "blocked_scheme"
  | "blocked_credentials"
  | "blocked_port"
  | "blocked_host"
  | "blocked_address"
  | "egress_host_not_allowed";

export class UnsafeDestinationError extends Error {
  constructor(
    public readonly reason: BlockReason,
    message: string,
  ) {
    super(message);
    this.name = "UnsafeDestinationError";
  }
}

export class DnsError extends Error {
  constructor(
    public readonly kind: "not_found" | "temporary",
    message: string,
  ) {
    super(message);
    this.name = "DnsError";
  }
}

/**
 * Mode « sortie par proxy » (OPTIONNEL, désactivé par défaut). Le proxy de sortie résout lui-même les noms de domaine : l'adresse IP
 * réellement contactée n'est ni visible ni imposable par le client, donc l'épinglage d'IP et la validation DNS locale ne sont pas
 * applicables. Les protections de remplacement sont : liste FERMÉE de noms d'hôte exacts (vérifiée par le client avant tout contact
 * avec le proxy, et à chaque redirection), HTTPS seulement, contrôles de forme inchangés, proxy en boucle locale uniquement.
 * Voir docs/EGRESS-PROXY.md. Jamais défini par les runners ni l'interface : seul scripts/real-test.ts peut l'activer.
 */
export interface EgressProxyConfig {
  /** URL du proxy : `http://127.0.0.1:<port>` ou `http://localhost:<port>` (boucle locale seulement, sans identifiants). */
  url: string;
  /** Noms d'hôte EXACTS autorisés (aucun joker, aucune adresse IP). Une liste vide est refusée. */
  allowedHosts: readonly string[];
  /** Autorité de certification de confiance (TESTS uniquement). Vide : magasin système et NODE_EXTRA_CA_CERTS. */
  ca?: string;
  /** Connexions simultanées au proxy (défaut 4, max 8). */
  maxConcurrent?: number;
}

export interface NetworkPolicy {
  /** Sortie par proxy à liste d'hôtes fermée (voir EgressProxyConfig). Incompatible avec `allowPrivateHosts` et `fixture`. */
  egressProxy?: EgressProxyConfig;
  /**
   * Noms d'hôte EXACTS autorisés à résoudre vers une adresse privée ou de boucle locale. RÉSERVÉ aux tests et
   * aux sites fictifs locaux : vide en production (vérifié par tests/auditor-boundaries.test.ts). Tout autre
   * hôte reste soumis aux contrôles, y compris quand un site fictif le désigne dans une redirection.
   */
  allowPrivateHosts?: readonly string[];
  /** Ports autorisés. Par défaut : 80 et 443 uniquement. */
  allowedPorts?: readonly number[];
  /**
   * Transport de TEST : les hôtes de `allowPrivateHosts` sont joints en HTTP clair sur 127.0.0.1:port, quel que soit
   * le schéma de l'URL logique. Permet de simuler des sites HTTPS fictifs sans certificat. Jamais défini en production.
   */
  fixture?: { port: number };
}

const normalizeHost = (h: string) => h.toLowerCase().replace(/\.$/, "");
const isPrivateHostAllowed = (host: string, policy: NetworkPolicy) => (policy.allowPrivateHosts ?? []).some((h) => normalizeHost(h) === host);

export type Resolver = (hostname: string) => Promise<string[]>;

const DEFAULT_PORTS = [80, 443] as const;
const MAX_URL_LENGTH = 2048;
const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa", ".lan", ".intranet", ".corp"];
const BLOCKED_HOSTS = new Set(["localhost", "metadata", "metadata.google.internal", "instance-data"]);

// ---------- IPv4 ----------

function parseIPv4(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

const toInt = (o: number[]) => ((o[0]! << 24) | (o[1]! << 16) | (o[2]! << 8) | o[3]!) >>> 0;

/** Plages IPv4 non routables sur Internet public : [base, longueur du préfixe]. */
const BLOCKED_V4: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8], // « ce réseau »
  ["10.0.0.0", 8], // privé
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // boucle locale
  ["169.254.0.0", 16], // link-local (dont les métadonnées cloud 169.254.169.254)
  ["172.16.0.0", 12], // privé
  ["192.0.0.0", 24], // IETF
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relais
  ["192.168.0.0", 16], // privé
  ["198.18.0.0", 15], // tests de performance
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // réservé (dont 255.255.255.255)
];

const V4_RANGES = BLOCKED_V4.map(([b, len]) => ({ base: toInt(parseIPv4(b)!), mask: len === 0 ? 0 : (0xffffffff << (32 - len)) >>> 0 }));

function isPublicIPv4(octets: number[]): boolean {
  const n = toInt(octets);
  return !V4_RANGES.some((r) => ((n & r.mask) >>> 0) === ((r.base & r.mask) >>> 0));
}

// ---------- IPv6 ----------

/** Analyse une adresse IPv6 en huit groupes de 16 bits. Rejette tout ce qui est ambigu (zone, forme invalide). */
function parseIPv6(raw: string): number[] | null {
  if (raw.includes("%")) return null;
  let s = raw.toLowerCase();
  // partie IPv4 finale (::ffff:1.2.3.4)
  const lastColon = s.lastIndexOf(":");
  const tail = s.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIPv4(tail);
    if (!v4) return null;
    s = `${s.slice(0, lastColon + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] === "" ? [] : halves[0]!.split(":");
  const rest = halves.length === 2 ? (halves[1] === "" ? [] : halves[1]!.split(":")) : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (halves.length === 2 && head.length + rest.length > 7) return null;
  const fill = halves.length === 2 ? new Array<string>(8 - head.length - rest.length).fill("0") : [];
  const groups = [...head, ...fill, ...rest];
  if (groups.length !== 8) return null;
  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(parseInt(g, 16));
  }
  return out;
}

const v4FromGroups = (hi: number, lo: number) => [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255];

function isPublicIPv6(g: number[]): boolean {
  const [a, b, c, d, e, f, hi, lo] = g as [number, number, number, number, number, number, number, number];
  const first96zero = a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0;
  if (first96zero) return false; // :: , ::1 et ::a.b.c.d (compatible IPv4, obsolète)
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff) return isPublicIPv4(v4FromGroups(hi, lo)); // ::ffff:a.b.c.d
  if (a === 0x64 && b === 0xff9b) {
    if (c === 0 && d === 0 && e === 0 && f === 0) return isPublicIPv4(v4FromGroups(hi, lo)); // NAT64 64:ff9b::/96
    return false; // 64:ff9b:1::/48 et autres
  }
  if (a === 0x2002) return isPublicIPv4(v4FromGroups(b, c)); // 6to4 : IPv4 embarquée
  if (a === 0x2001 && b === 0) return false; // Teredo
  if (a === 0x2001 && b === 0xdb8) return false; // documentation
  if (a === 0x2001 && b >= 0x10 && b <= 0x2f) return false; // ORCHID
  if (a === 0x3fff && b <= 0x0fff) return false; // documentation (3fff::/20)
  // Liste blanche : seul le monodiffusion global 2000::/3 est routable publiquement.
  return (a & 0xe000) === 0x2000;
}

/** Vrai si l'adresse est publique et routable. Toute adresse invalide est considérée non publique. */
export function isPublicIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) {
    const o = parseIPv4(ip);
    return o !== null && isPublicIPv4(o);
  }
  if (family === 6) {
    const g = parseIPv6(ip);
    return g !== null && isPublicIPv6(g);
  }
  return false;
}

// ---------- URL et DNS ----------

/** Valide la forme d'une URL (schéma, identifiants, port, nom d'hôte). Ne résout rien. */
export function validateUrlShape(raw: string, policy: NetworkPolicy = {}): URL {
  if (raw.length > MAX_URL_LENGTH) throw new UnsafeDestinationError("invalid_url", "URL trop longue.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeDestinationError("invalid_url", "URL invalide.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeDestinationError("blocked_scheme", `Schéma refusé : ${url.protocol}`);
  }
  if (url.username !== "" || url.password !== "") {
    throw new UnsafeDestinationError("blocked_credentials", "Les identifiants dans l'URL sont refusés.");
  }
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  const allowed = policy.allowedPorts ?? DEFAULT_PORTS;
  if (!allowed.includes(port)) throw new UnsafeDestinationError("blocked_port", `Port refusé : ${port}`);

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host === "") throw new UnsafeDestinationError("invalid_url", "Nom d'hôte vide.");
  if (!isPrivateHostAllowed(host, policy)) {
    if (BLOCKED_HOSTS.has(host) || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
      throw new UnsafeDestinationError("blocked_host", `Nom d'hôte interne refusé : ${host}`);
    }
    // les formes décimales, octales ou hexadécimales (http://2130706433/) sont normalisées par URL en 127.0.0.1
    const literal = host.startsWith("[") ? host.slice(1, -1) : host;
    if (isIP(literal) !== 0 && !isPublicIp(literal)) {
      throw new UnsafeDestinationError("blocked_address", "Adresse IP non publique refusée.");
    }
  }
  return url;
}

/** Résolveur DNS par défaut : toutes les adresses, ordre d'origine. */
export const systemResolver: Resolver = async (hostname) => {
  try {
    const res = await lookup(hostname, { all: true, verbatim: true });
    return res.map((r) => r.address);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOTFOUND" || code === "ENODATA") throw new DnsError("not_found", `Domaine introuvable : ${hostname}`);
    throw new DnsError("temporary", `Résolution DNS indisponible (${code ?? "erreur"}) pour ${hostname}`);
  }
};

/**
 * Résout le nom d'hôte et refuse la destination si UNE SEULE adresse est non publique (une réponse mixte
 * est un signe d'attaque). Renvoie les adresses validées : le client doit se connecter à celles-ci.
 */
export async function resolvePublicAddresses(url: URL, resolver: Resolver, policy: NetworkPolicy = {}): Promise<string[]> {
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const literal = host.startsWith("[") ? host.slice(1, -1) : host;
  const addresses = isIP(literal) !== 0 ? [literal] : await resolver(host);
  if (addresses.length === 0) throw new DnsError("not_found", `Aucune adresse pour ${host}`);
  if (!isPrivateHostAllowed(host, policy)) {
    for (const a of addresses) {
      if (!isPublicIp(a)) throw new UnsafeDestinationError("blocked_address", `${host} résout vers une adresse non publique.`);
    }
  }
  return addresses;
}
