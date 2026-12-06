import { createServer } from "node:http";

/**
 * FAUX serveur Hunter, LOCAL, pour tester le bouton « Trouver l'e-mail » sans compte ni réseau. Il imite /v2/account et /v2/domain-search, avec un compteur de
 * crédits (1 crédit par recherche). Usage : npx tsx scripts/fake-hunter-server.ts [port] [crédits déjà utilisés]
 * Domaines spéciaux : « vide.example » → aucune adresse ; tout autre domaine → une adresse générique fiable, une nominative et une peu fiable.
 */
const port = Number(process.argv[2] ?? 4011);
let used = Number(process.argv[3] ?? 0);
const KEY_PREFIX = "fake_hunter_key";
createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${port}`);
  const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (!String(req.headers["x-api-key"] ?? "").startsWith(KEY_PREFIX)) return send(401, { errors: [{ id: "authentication_failed" }] });
  if (url.pathname === "/v2/account") return send(200, { data: { plan_name: "Free", reset_date: "2027-01-01", requests: { credits: { used, available: Math.max(0, 50 - used) } } } });
  if (url.pathname === "/v2/domain-search") {
    const domain = url.searchParams.get("domain") ?? "";
    if (used >= 50) return send(429, { errors: [{ id: "usage_limit_reached" }] });
    if (domain === "vide.example") return send(200, { data: { domain, emails: [] } }); // aucune adresse : aucun crédit
    used += 1;
    return send(200, { data: { domain, emails: [
      { value: `info@${domain}`, type: "generic", confidence: 95 },
      { value: `prenom.nom@${domain}`, type: "personal", confidence: 99 },
      { value: `incertain@${domain}`, type: "generic", confidence: 30 },
    ] } });
  }
  send(404, {});
}).listen(port, "127.0.0.1", () => console.log(`faux Hunter sur http://localhost:${port}/v2 (crédits utilisés : ${used})`));
