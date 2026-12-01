import dgram from "node:dgram";
import dns from "node:dns";
import { readFileSync } from "node:fs";
import net from "node:net";

/**
 * Garde-fou « aucun réseau » du mode instantané local (défense en profondeur ; la preuve principale est l'espace réseau isolé).
 *
 * Une fois installé, TOUTE tentative de connexion, de résolution DNS ou de `fetch` vers autre chose que la boucle locale
 * est consignée dans `blocked` puis refusée par une erreur. Le rapport final exige `blocked.length === 0` :
 * l'Auditor et Business Research n'ont rien tenté du tout.
 */

const LOOPBACK_NAMES = new Set(["localhost", "::1", "[::1]", "::ffff:127.0.0.1"]);
const isLoopback = (h: string | null | undefined): boolean => h != null && (LOOPBACK_NAMES.has(h.toLowerCase()) || /^127(\.\d{1,3}){3}$/.test(h));

export interface NetworkGuard {
  /** Tentatives refusées (doit rester vide). */
  blocked: string[];
  /** Connexions locales (boucle locale, sockets Unix) autorisées, comptées pour information. */
  allowedLocal: number;
  restore(): void;
}

/**
 * Destination d'un appel `Socket.prototype.connect`. Node transmet soit (options), soit (port, hôte), soit (chemin), soit sa forme
 * NORMALISÉE interne : un tableau `[options, rappel]` (cas de `net.connect`, `tls.connect`, `http(s).request`).
 * ÉCHEC FERMÉ : toute forme non reconnue est traitée comme une destination externe et refusée.
 */
function connectTarget(args: unknown[]): { host: string | null; unix: boolean } {
  let a0 = args[0];
  if (Array.isArray(a0)) a0 = a0[0]; // forme normalisée interne de Node
  if (a0 && typeof a0 === "object") {
    const o = a0 as { path?: unknown; host?: unknown; port?: unknown };
    if (typeof o.path === "string") return { host: null, unix: true };
    if (typeof o.host === "string") return { host: o.host, unix: false };
    if (o.host === undefined && o.port !== undefined) return { host: "localhost", unix: false }; // valeur par défaut de Node
    return { host: "?", unix: false };
  }
  if (typeof a0 === "number" || (typeof a0 === "string" && /^\d+$/.test(a0))) return { host: typeof args[1] === "string" ? args[1] : "localhost", unix: false };
  if (typeof a0 === "string") return { host: null, unix: true }; // chemin de socket Unix
  return { host: "?", unix: false };
}

export function installNetworkGuard(): NetworkGuard {
  const guard: NetworkGuard = { blocked: [], allowedLocal: 0, restore: () => undefined };
  const deny = (what: string): Error => {
    guard.blocked.push(what);
    return new Error(`Accès réseau interdit en mode instantané local : ${what}`);
  };
  const refuse = (what: string): never => {
    throw deny(what);
  };
  const undo: (() => void)[] = [];
  const patch = <T extends object, K extends keyof T>(obj: T, key: K, make: (orig: T[K]) => T[K]) => {
    const orig = obj[key];
    obj[key] = make(orig);
    undo.push(() => { obj[key] = orig; });
  };

  // connexions TCP (couvre aussi http, https et tls, qui passent par net.Socket)
  patch(net.Socket.prototype, "connect", (orig) => function (this: net.Socket, ...args: unknown[]) {
    const t = connectTarget(args);
    if (!t.unix && !isLoopback(t.host)) refuse(`connexion vers ${t.host ?? "?"}`);
    guard.allowedLocal++;
    return (orig as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof orig);

  // résolution de noms
  const dnsAny = dns as unknown as Record<string, unknown>;
  const promisesAny = dns.promises as unknown as Record<string, unknown>;
  for (const name of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny", "resolveCname", "resolveMx", "resolveNs", "resolveSrv", "resolveTxt", "reverse"]) {
    for (const host of [dnsAny, promisesAny]) {
      const orig = host[name];
      if (typeof orig !== "function") continue;
      host[name] = function (hostname: unknown, ...rest: unknown[]) {
        if (typeof hostname === "string" && !isLoopback(hostname)) {
          const err = deny(`résolution DNS de ${hostname}`);
          if (host === promisesAny) return Promise.reject(err); // l'API « promises » refuse par un rejet, jamais par une exception synchrone
          throw err;
        }
        return (orig as (...a: unknown[]) => unknown).call(host, hostname, ...rest);
      };
      undo.push(() => { host[name] = orig; });
    }
  }

  // UDP
  const udp = dgram.Socket.prototype as unknown as Record<string, unknown>;
  for (const name of ["send", "connect"]) {
    const orig = udp[name] as (...a: unknown[]) => unknown;
    udp[name] = function (this: unknown, ...args: unknown[]) {
      const host = args.find((a): a is string => typeof a === "string" && !/^\d+$/.test(a));
      if (!isLoopback(host)) refuse(`datagramme UDP vers ${host ?? "?"}`);
      return orig.apply(this, args);
    };
    undo.push(() => { udp[name] = orig; });
  }

  // fetch global
  const g = globalThis as { fetch?: typeof fetch };
  if (typeof g.fetch === "function") {
    const orig = g.fetch;
    g.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      let host = "?";
      try {
        host = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url).hostname;
      } catch {
        /* URL invalide : refusée ci-dessous */
      }
      if (!isLoopback(host)) refuse(`fetch vers ${host}`);
      return orig(input, init);
    }) as typeof fetch;
    undo.push(() => { g.fetch = orig; });
  }

  guard.restore = () => { for (const u of undo.reverse()) u(); undo.length = 0; };
  return guard;
}

// ---------- preuve d'absence de réseau ----------

export interface NetworkProof {
  at: string;
  /** Interfaces réseau visibles par ce processus (lues dans /proc, sans aucun trafic). */
  interfaces: string[];
  /** Routes IPv4 (hors en-tête) : aucune dans un espace réseau isolé. */
  routes: number;
  /** Tentative de connexion vers une adresse de documentation (RFC 5737) : doit échouer localement, faute de route. */
  connectAttempt: { target: string; code: string | null } | null;
  /** Résolution d'un nom réservé (TLD `.invalid`, RFC 2606) : doit échouer. */
  dnsAttempt: { name: string; code: string | null } | null;
  isolated: boolean;
  reasons: string[];
}

/**
 * Prouve que ce processus n'a AUCUN accès réseau, AVANT d'exécuter quoi que ce soit.
 * D'abord par lecture passive (/proc/net) : si une interface autre que `lo` ou une route existe, on s'arrête là (aucune tentative n'est faite).
 * Seulement ensuite, deux tentatives qui ne peuvent pas quitter la machine (aucune route) doivent échouer ; aucune ne vise l'entreprise testée.
 */
export async function proveNetworkIsolation(): Promise<NetworkProof> {
  const proof: NetworkProof = { at: new Date().toISOString(), interfaces: [], routes: -1, connectAttempt: null, dnsAttempt: null, isolated: false, reasons: [] };
  try {
    proof.interfaces = readFileSync("/proc/net/dev", "utf8").split("\n").slice(2).map((l) => l.split(":")[0]!.trim()).filter((n) => n !== "");
    proof.routes = Math.max(0, readFileSync("/proc/net/route", "utf8").split("\n").filter((l) => l.trim() !== "").length - 1);
  } catch {
    proof.reasons.push("Lecture de /proc/net impossible (Linux requis) : isolement non démontrable.");
    return proof;
  }
  const others = proof.interfaces.filter((n) => n !== "lo");
  if (others.length > 0) proof.reasons.push(`Interface(s) réseau présente(s) : ${others.join(", ")} (attendu : seulement « lo »).`);
  if (proof.routes > 0) proof.reasons.push(`${proof.routes} route(s) IPv4 présente(s) (attendu : aucune).`);
  if (proof.reasons.length > 0) return proof; // pas d'essai actif : rien ne doit être tenté hors d'un espace isolé

  proof.connectAttempt = { target: "192.0.2.1:443", code: await new Promise<string | null>((resolve) => {
    const s = net.connect({ host: "192.0.2.1", port: 443 });
    const t = setTimeout(() => { s.destroy(); resolve(null); }, 3000);
    s.once("error", (e: NodeJS.ErrnoException) => { clearTimeout(t); resolve(e.code ?? "ERROR"); });
    s.once("connect", () => { clearTimeout(t); s.destroy(); resolve("CONNECTED"); });
  }) };
  if (proof.connectAttempt.code === null || proof.connectAttempt.code === "CONNECTED") proof.reasons.push("Une connexion vers une adresse externe n'a pas échoué immédiatement.");
  try {
    await dns.promises.lookup("proof.invalid");
    proof.dnsAttempt = { name: "proof.invalid", code: null };
    proof.reasons.push("Une résolution DNS externe a réussi.");
  } catch (e) {
    proof.dnsAttempt = { name: "proof.invalid", code: (e as NodeJS.ErrnoException).code ?? "ERROR" };
  }
  proof.isolated = proof.reasons.length === 0;
  return proof;
}
