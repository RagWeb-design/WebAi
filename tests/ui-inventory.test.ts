import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildInventory, type FormInfo, type UiInventory } from "../scripts/lib/ui-inventory";

/**
 * Garde-fou de la refonte du design : l'interface actuelle ne doit rien perdre.
 * `tests/fixtures/ui-inventory-baseline.json` est l'inventaire de l'interface AVANT la refonte (routes, formulaires et leurs champs,
 * liens, boutons). Tout ce qui y figure doit exister encore. Ajouter des choses est permis ; en retirer ne l'est pas.
 */
const baseline = JSON.parse(readFileSync("tests/fixtures/ui-inventory-baseline.json", "utf8")) as UiInventory;
const current = buildInventory(process.cwd());

describe("inventaire de l'interface : aucune fonctionnalité ne disparaît", () => {
  it("toutes les routes existent encore", () => {
    expect(baseline.routes.filter((r) => !current.routes.includes(r))).toEqual([]);
  });

  it("chaque formulaire existe encore avec sa même action et tous ses champs", () => {
    const pool: FormInfo[] = [...current.forms];
    const missing: string[] = [];
    for (const f of baseline.forms) {
      const i = pool.findIndex((c) => c.action === f.action && f.fields.every((n) => c.fields.includes(n)) && f.required.every((n) => c.required.includes(n)) && c.method === f.method);
      if (i === -1) missing.push(`${f.action} [${f.fields.join(", ")}]`);
      else pool.splice(i, 1);
    }
    expect(missing).toEqual([]);
  });

  it("tous les champs nommés existent encore", () => {
    expect(baseline.fields.filter((n) => !current.fields.includes(n))).toEqual([]);
  });

  it("tous les liens internes existent encore", () => {
    expect(baseline.links.filter((l) => !current.links.includes(l))).toEqual([]);
  });

  it("aucun bouton n'est perdu", () => {
    expect(current.buttonCount).toBeGreaterThanOrEqual(baseline.buttonCount);
  });
});
