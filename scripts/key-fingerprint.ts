import { keyFingerprint, keySha256 } from "../src/integrations/config";

/**
 * Calcule l'empreinte d'une clé d'API LUE SUR L'ENTRÉE STANDARD (jamais en argument de ligne de commande, donc jamais dans l'historique du shell).
 *   read -rs KEY; printf '%s' "$KEY" | npx tsx scripts/key-fingerprint.ts; unset KEY
 * Affiche l'empreinte courte (8 caractères : à comparer avec celle de /configuration) et l'empreinte complète SHA-256 (à ajouter à REVOKED_API_KEY_SHA256
 * pour une clé RÉVOQUÉE : elle ne sera alors jamais utilisée). L'empreinte ne permet pas de retrouver la clé ; la clé elle-même n'est jamais affichée.
 */
let data = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { data += c; });
process.stdin.on("end", () => {
  const key = data.replace(/[\r\n]+$/, "");
  if (key.length < 10) { console.error("clé trop courte ou absente (lue sur l'entrée standard)"); process.exit(2); }
  console.log(`empreinte courte : ${keyFingerprint(key)}\nSHA-256 complet : ${keySha256(key)}`);
});
