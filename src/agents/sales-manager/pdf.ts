/**
 * Générateur PDF minimal (PDF 1.4, polices standard Helvetica / Courier, aucun module externe, aucun accès réseau). Suffit pour un devis imprimable :
 * texte, tableau à chasse fixe, pagination. Les caractères hors WinAnsi sont remplacés par un équivalent sûr.
 */
const WIN: Record<string, number> = { "€": 0x80, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "–": 0x96, "—": 0x97, "…": 0x85, "•": 0x95, "œ": 0x9c, "Œ": 0x8c };
function encodeWinAnsi(s: string): string {
  let out = "";
  for (const ch of s.normalize("NFC")) {
    const c = ch.codePointAt(0)!;
    if (ch === " " || ch === " ") out += " ";
    else if (ch === "−") out += "-";
    else if (WIN[ch] !== undefined) out += String.fromCharCode(WIN[ch]!);
    else if (c >= 0x20 && c <= 0x7e) out += ch;
    else if (c >= 0xa1 && c <= 0xff) out += ch;
    else if (c === 0x0a) out += " ";
    else out += "?";
  }
  return out;
}
const esc = (s: string) => encodeWinAnsi(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

export type PdfFont = "F1" | "F2" | "F3"; // Helvetica, Helvetica-Bold, Courier
const PAGE_W = 595, PAGE_H = 842, MARGIN = 50;

export class PdfDoc {
  private pages: string[][] = [[]];
  private y = PAGE_H - MARGIN;
  constructor(private readonly footer: string) {}

  private ensure(h: number): void {
    if (this.y - h < MARGIN + 20) { this.pages.push([]); this.y = PAGE_H - MARGIN; }
  }
  /** Écrit une ligne (déjà tronquée à la largeur utile). `x` en points depuis la marge gauche. */
  line(text: string, o: { font?: PdfFont; size?: number; x?: number; gap?: number; gray?: number } = {}): void {
    const size = o.size ?? 10;
    this.ensure(size + (o.gap ?? 4));
    const g = o.gray ?? 0;
    this.pages[this.pages.length - 1]!.push(`BT /${o.font ?? "F1"} ${size} Tf ${g} g ${MARGIN + (o.x ?? 0)} ${this.y} Td (${esc(text)}) Tj ET`);
    this.y -= size + (o.gap ?? 4);
  }
  /** Paragraphe avec retour à la ligne (estimation de largeur : 0,5 em Helvetica, 0,6 em Courier). */
  para(text: string, o: { font?: PdfFont; size?: number; x?: number; gray?: number } = {}): void {
    const size = o.size ?? 10;
    const em = o.font === "F3" ? 0.6 : 0.5;
    const max = Math.max(10, Math.floor((PAGE_W - 2 * MARGIN - (o.x ?? 0)) / (size * em)));
    for (const raw of text.split("\n")) {
      let cur = "";
      for (const w of raw.split(/\s+/).filter(Boolean)) {
        if ((cur + " " + w).trim().length > max) { if (cur) this.line(cur, o); cur = w; } else cur = (cur + " " + w).trim();
      }
      this.line(cur, o);
    }
  }
  space(h = 8): void { this.y -= h; }
  rule(): void {
    this.ensure(8);
    this.pages[this.pages.length - 1]!.push(`0.6 G 0.5 w ${MARGIN} ${this.y + 2} m ${PAGE_W - MARGIN} ${this.y + 2} l S`);
    this.y -= 8;
  }
  /** Largeur utile en caractères Courier pour une taille donnée. */
  monoWidth(size: number): number { return Math.floor((PAGE_W - 2 * MARGIN) / (size * 0.6)); }

  build(): Buffer {
    const objs: string[] = [];
    const add = (s: string) => { objs.push(s); return objs.length; };
    add("<< /Type /Catalog /Pages 2 0 R >>");
    add("");                                                // 2 : pages, rempli plus bas
    add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    add("<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>");
    const kids: number[] = [];
    this.pages.forEach((ops, i) => {
      const foot = `BT /F1 8 Tf 0.4 g ${MARGIN} 30 Td (${esc(`${this.footer} - page ${i + 1}/${this.pages.length}`)}) Tj ET`;
      const stream = [...ops, foot].join("\n");
      const c = add(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
      kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${c} 0 R >>`));
    });
    objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
    // les chaînes sont déjà encodées en WinAnsi (1 octet par caractère) : écriture en latin1
    let out = "%PDF-1.4\n";
    const offsets: number[] = [];
    objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, "latin1")); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = Buffer.byteLength(out, "latin1");
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, "latin1");
  }
}
