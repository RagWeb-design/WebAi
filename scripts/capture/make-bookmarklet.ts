import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildBookmarklet } from "./bookmarklet";

/** Régénère `rfc-capture.bookmarklet.txt` (une ligne `javascript:…`) à partir de `rfc-capture.js`. */
const dir = join(process.cwd(), "scripts", "capture");
const out = buildBookmarklet(readFileSync(join(dir, "rfc-capture.js"), "utf8"));
writeFileSync(join(dir, "rfc-capture.bookmarklet.txt"), `${out}\n`);
process.stdout.write(`rfc-capture.bookmarklet.txt : ${out.length} caractères\n`);
