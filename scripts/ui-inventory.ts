import { writeFileSync } from "node:fs";
import { buildInventory } from "./lib/ui-inventory";

/** `npx tsx scripts/ui-inventory.ts [fichier-de-sortie]` : écrit l'inventaire statique de l'interface (JSON). */
const out = process.argv[2];
const inv = buildInventory(process.cwd());
const json = JSON.stringify(inv, null, 1);
if (out) writeFileSync(out, json + "\n");
else console.log(json);
console.error(`${inv.routes.length} routes, ${inv.forms.length} formulaires, ${inv.fields.length} champs distincts, ${inv.links.length} liens, ${inv.buttonCount} boutons`);
