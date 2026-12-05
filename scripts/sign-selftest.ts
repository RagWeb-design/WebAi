import { readFileSync } from "node:fs";
import { selftestSign, SELFTEST_STEPS } from "../src/core/selftest-auth";

/**
 * Signe une URL d'auto-test avec la clé PRIVÉE Ed25519, lue dans un FICHIER (SELFTEST_PRIVATE_KEY_FILE) et jamais affichée ; seule la signature (à usage unique,
 * valable 2 min) apparaît dans l'URL. Usage : SELFTEST_PRIVATE_KEY_FILE=… npx tsx scripts/sign-selftest.ts <base-url> <search|cache|cap|status> [n]
 */
const [base, step, nRaw] = process.argv.slice(2);
const file = process.env["SELFTEST_PRIVATE_KEY_FILE"];
if (!base || !step || !(SELFTEST_STEPS as readonly string[]).includes(step) || !file) { console.error("usage : SELFTEST_PRIVATE_KEY_FILE=… tsx scripts/sign-selftest.ts <base-url> <search|cache|cap|status> [n]"); process.exit(2); }
const n = nRaw ?? "0";
const ts = String(Math.floor(Date.now() / 1000));
console.log(`${base.replace(/\/$/, "")}/api/selftest/osm?step=${step}&n=${n}&ts=${ts}&sig=${selftestSign(readFileSync(file, "utf8").trim(), ts, step, n)}`);
