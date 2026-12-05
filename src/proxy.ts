import { NextResponse, type NextRequest } from "next/server";
import { GATE_HEADER, checkBasicAuth, gateToken, readAccessConfig } from "@/core/access";
import { SELFTEST_PATH, verifySelftest } from "@/core/selftest-auth";
import { TICK_HEADER_SIGNATURE, TICK_HEADER_TIMESTAMP, TICK_PATH, verifyTick } from "@/core/tick-auth";

/**
 * Garde d'accès de TOUTE l'application (pages, actions serveur, routes, téléchargements, aperçus).
 * Production : fermée par défaut. Sans identifiants configurés (APP_ACCESS_USER, APP_ACCESS_PASSWORD de 20 caractères au moins), le serveur répond 503.
 * Développement local : ouvert (base locale jetable), sauf si les identifiants sont configurés.
 * L'en-tête interne du jeton est TOUJOURS écrasé : un client ne peut pas le forger.
 */
const PLAIN = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } as const;

export function proxy(req: NextRequest): NextResponse {
  const production = process.env.NODE_ENV === "production";
  const cfg = readAccessConfig(process.env);
  const headers = new Headers(req.headers);
  headers.delete(GATE_HEADER);
  if (!cfg) {
    if (production) return new NextResponse("Service indisponible : la protection d'accès n'est pas configurée.", { status: 503, headers: PLAIN });
    return NextResponse.next({ request: { headers } });
  }
  // Appel planifié (pg_cron) : cette seule route, en POST, s'authentifie par signature HMAC horodatée (secret technique dédié, jamais le mot de passe d accès) ;
  // les identifiants Basic n'y sont pas acceptés, et la signature n'ouvre aucune autre route.
  if (req.nextUrl.pathname === TICK_PATH) {
    const verdict = verifyTick({
      secret: process.env.WORKER_TICK_SECRET, timestamp: req.headers.get(TICK_HEADER_TIMESTAMP), signature: req.headers.get(TICK_HEADER_SIGNATURE),
      method: req.method, path: req.nextUrl.pathname,
    });
    if (verdict !== "ok") return new NextResponse("Authentification requise.", { status: 401, headers: PLAIN });
    headers.set(GATE_HEADER, gateToken(cfg));
    return NextResponse.next({ request: { headers } });
  }
  // AUTO-TEST TEMPORAIRE (Preview seulement, supprimé après validation) : ce seul chemin, en GET, accepte une signature HMAC à usage unique.
  // Hors des conditions (Preview, interrupteur, secret, expiration), le chemin retombe sur la garde ci-dessous comme toute autre route.
  if (req.nextUrl.pathname === SELFTEST_PATH && req.nextUrl.searchParams.has("sig")) {
    const sp = req.nextUrl.searchParams;
    const verdict = verifySelftest({ env: process.env, method: req.method, path: req.nextUrl.pathname, step: sp.get("step"), n: sp.get("n"), timestamp: sp.get("ts"), signature: sp.get("sig"), remember: true });
    if (verdict === "ok") {
      headers.set(GATE_HEADER, gateToken(cfg));
      return NextResponse.next({ request: { headers } });
    }
    if (verdict !== "disabled") return new NextResponse("Authentification requise.", { status: 401, headers: PLAIN });
  }
  if (!checkBasicAuth(req.headers.get("authorization"), cfg)) {
    return new NextResponse("Authentification requise.", { status: 401, headers: { ...PLAIN, "www-authenticate": 'Basic realm="AI Web Agency", charset="UTF-8"' } });
  }
  headers.set(GATE_HEADER, gateToken(cfg));
  return NextResponse.next({ request: { headers } });
}
