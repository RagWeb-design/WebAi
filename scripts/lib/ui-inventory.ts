import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/**
 * Inventaire STATIQUE de l'interface : routes, formulaires (action + champs), liens et boutons.
 * Sert de garde-fou de non-régression à la refonte du design : ce qui existait doit exister encore.
 * L'inventaire est global (tous les fichiers de `src/app` et `src/components`) : déplacer un formulaire dans un composant partagé ne le fait pas « disparaître ».
 */
export interface FormInfo { action: string; method: string; fields: string[]; required: string[] }
export interface UiInventory {
  routes: string[];
  forms: FormInfo[];
  fields: string[];
  links: string[];
  buttonCount: number;
}

const BUTTONS = new Set(["button", "SubmitButton", "LinkButton"]);
const FIELD_TAGS = new Set(["input", "select", "textarea", "button", "SubmitButton", "TextField", "SelectField", "TextareaField"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx|ts)$/.test(name)) out.push(p);
  }
  return out;
}

const tagName = (n: ts.JsxOpeningLikeElement) => n.tagName.getText();
const attrs = (n: ts.JsxOpeningLikeElement) => n.attributes.properties.filter(ts.isJsxAttribute);
const attrText = (n: ts.JsxOpeningLikeElement, name: string): string | null => {
  const a = attrs(n).find((x) => x.name.getText() === name);
  if (!a) return null;
  const init = a.initializer;
  if (!init) return "true";
  if (ts.isStringLiteral(init)) return init.text;
  if (ts.isJsxExpression(init) && init.expression) return init.expression.getText().replace(/\s+/g, " ");
  return init.getText();
};
/** Partie STABLE d'une adresse : texte avant la première expression dynamique. */
const stable = (s: string) => s.replace(/^[`'"]|[`'"]$/g, "").split("${")[0]!;

export function buildInventory(root: string): UiInventory {
  const inv: UiInventory = { routes: [], forms: [], fields: [], links: [], buttonCount: 0 };
  const fields = new Set<string>();
  const links = new Set<string>();
  for (const base of ["src/app", "src/components"]) {
    let files: string[] = [];
    try { files = walk(join(root, base)); } catch { continue; }
    for (const file of files) {
      const rel = relative(root, file).replace(/\\/g, "/");
      if (/\/(page|route)\.tsx?$/.test(rel)) inv.routes.push(rel.replace(/^src\/app/, "").replace(/\/(page|route)\.tsx?$/, "") || "/");
      const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const visit = (node: ts.Node) => {
        // liens déclarés comme données (configuration de navigation) : { href: "/prospector", … }
        if (ts.isPropertyAssignment(node) && node.name.getText() === "href" && ts.isStringLiteralLike(node.initializer) && node.initializer.text.startsWith("/")) links.add(stable(node.initializer.text));
        if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
          const open = ts.isJsxElement(node) ? node.openingElement : node;
          const tag = tagName(open);
          if (BUTTONS.has(tag)) inv.buttonCount++;
          if (tag === "input" && /^(submit|button)$/.test(attrText(open, "type") ?? "")) inv.buttonCount++;
          if (tag === "Link" || tag === "a") {
            const href = attrText(open, "href");
            if (href && /^[`'"]?\//.test(href)) links.add(stable(href));
          }
          if (FIELD_TAGS.has(tag)) {
            const name = attrText(open, "name");
            if (name && !name.includes("{") && /^[A-Za-z0-9_.\-[\]]+$/.test(name)) fields.add(name);
          }
          if (tag === "form") {
            const fieldNames = new Set<string>();
            const required = new Set<string>();
            const scan = (n: ts.Node) => {
              if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
                const o = ts.isJsxElement(n) ? n.openingElement : n;
                if (FIELD_TAGS.has(tagName(o))) {
                  const nm = attrText(o, "name");
                  if (nm && /^[A-Za-z0-9_.\-[\]]+$/.test(nm)) {
                    fieldNames.add(nm);
                    if (attrText(o, "required") !== null) required.add(nm);
                  }
                }
              }
              ts.forEachChild(n, scan);
            };
            ts.forEachChild(node, scan);
            inv.forms.push({ action: attrText(open, "action") ?? "(aucune)", method: attrText(open, "method") ?? "post", fields: [...fieldNames].sort(), required: [...required].sort() });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  }
  inv.routes.sort();
  inv.fields = [...fields].sort();
  inv.links = [...links].sort();
  inv.forms.sort((a, b) => (a.action + a.fields.join()).localeCompare(b.action + b.fields.join()));
  return inv;
}
