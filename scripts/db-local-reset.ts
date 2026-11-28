import { rmSync } from "node:fs";
import { join } from "node:path";

/** Supprime la base de développement locale (PGlite). N'affecte aucune base distante. */
const dir = join(process.cwd(), ".data", "dev-db");
rmSync(dir, { recursive: true, force: true });
console.log(`Base locale supprimée : ${dir}`);
