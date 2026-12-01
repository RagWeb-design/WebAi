/**
 * Assemble le script de capture (`rfc-capture.js`) en UNE ligne utilisable comme bookmarklet (`javascript:…`).
 * Contrôles : aucun commentaire de ligne, aucun « % » ni « # » (Chrome décode l'URL d'un bookmarklet), aucun saut de ligne, taille raisonnable.
 */
export function buildBookmarklet(source: string, opts: { origin?: string } = {}): string {
  let code = source.replace(/\/\*[\s\S]*?\*\//g, "");
  if (opts.origin) code = code.replace(/var ORIGIN = "[^"]+";/, `var ORIGIN = ${JSON.stringify(opts.origin)};`);
  code = code.split("\n").map((l) => l.trim()).filter((l) => l !== "").join("");
  const problems: string[] = [];
  if (/[%#]/.test(code)) problems.push("contient « % » ou « # »");
  if (/\/\/[^"']/.test(code.replace(/"https?:\/\/[^"]*"/g, '""'))) problems.push("contient un commentaire de ligne");
  if (code.length > 6000) problems.push(`trop long (${code.length})`);
  if (problems.length > 0) throw new Error(`Bookmarklet invalide : ${problems.join(", ")}`);
  return `javascript:${code}`;
}
