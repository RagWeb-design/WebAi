import { generateKeyPairSync } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";

/**
 * Génère une paire Ed25519 pour l'auto-test. La clé PRIVÉE est écrite dans le fichier indiqué (droits 600) et n'est JAMAIS affichée ; seule la clé PUBLIQUE
 * (non secrète) est affichée, pour la variable Vercel SELFTEST_PUBLIC_KEY. Usage : npx tsx scripts/gen-selftest-key.ts <fichier-clé-privée>
 */
const file = process.argv[2];
if (!file) { console.error("usage : tsx scripts/gen-selftest-key.ts <fichier-clé-privée>"); process.exit(2); }
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
writeFileSync(file, privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"), { mode: 0o600 });
chmodSync(file, 0o600);
console.log(publicKey.export({ format: "der", type: "spki" }).toString("base64"));
