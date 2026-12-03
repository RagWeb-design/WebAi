import { NextResponse, type NextRequest } from "next/server";
import { GATE_HEADER, checkBasicAuth, gateToken, readAccessConfig } from "@/core/access";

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
  if (!checkBasicAuth(req.headers.get("authorization"), cfg)) {
    return new NextResponse("Authentification requise.", { status: 401, headers: { ...PLAIN, "www-authenticate": 'Basic realm="AI Web Agency", charset="UTF-8"' } });
  }
  headers.set(GATE_HEADER, gateToken(cfg));
  return NextResponse.next({ request: { headers } });
}
