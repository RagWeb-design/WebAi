/**
 * Calculs de couleur : tout est validé et dérivé ici, jamais concaténé tel quel dans une feuille de style
 * (une « couleur » issue d'un site tiers ne peut pas injecter de CSS).
 */

export const HEX = /^#[0-9a-f]{6}$/i;
export const isHex = (v: unknown): v is string => typeof v === "string" && HEX.test(v);

export interface Rgb { r: number; g: number; b: number }
export interface Hsl { h: number; s: number; l: number }

export function hexToRgb(hex: string): Rgb {
  if (!isHex(hex)) throw new Error(`Couleur invalide : ${String(hex).slice(0, 20)}`);
  return { r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) };
}
const h2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
export const rgbToHex = ({ r, g, b }: Rgb) => `#${h2(r)}${h2(g)}${h2(b)}`;

export function rgbToHsl({ r, g, b }: Rgb): Hsl {
  const [rr, gg, bb] = [r / 255, g / 255, b / 255] as const;
  const max = Math.max(rr, gg, bb), min = Math.min(rr, gg, bb), d = max - min;
  const l = (max + min) / 2;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === rr ? ((gg - bb) / d) % 6 : max === gg ? (bb - rr) / d + 2 : (rr - gg) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}
export function hslToRgb({ h, s, l }: Hsl): Rgb {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

/** Luminance relative WCAG 2. */
export function luminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** Assombrit (ou éclaircit) `fg` jusqu'à atteindre le contraste demandé sur `bg`. Garde la teinte. */
export function ensureContrast(fg: string, bg: string, min: number): string {
  if (contrast(fg, bg) >= min) return fg;
  const hsl = rgbToHsl(hexToRgb(fg));
  const darker = luminance(bg) > 0.4;
  for (let i = 0; i < 60; i++) {
    hsl.l = Math.max(0, Math.min(1, hsl.l + (darker ? -0.015 : 0.015)));
    const c = rgbToHex(hslToRgb(hsl));
    if (contrast(c, bg) >= min) return c;
  }
  return darker ? "#000000" : "#ffffff";
}

/** Mélange `hex` avec le blanc (t = part de couleur conservée, 0 à 1). */
export function tint(hex: string, t: number): string {
  const { r, g, b } = hexToRgb(hex);
  return rgbToHex({ r: 255 - (255 - r) * t, g: 255 - (255 - g) * t, b: 255 - (255 - b) * t });
}
export const saturation = (hex: string) => rgbToHsl(hexToRgb(hex)).s;
export const lightness = (hex: string) => rgbToHsl(hexToRgb(hex)).l;
export const withHue = (hex: string, hueShift: number, s?: number, l?: number): string => {
  const c = rgbToHsl(hexToRgb(hex));
  return rgbToHex(hslToRgb({ h: (c.h + hueShift + 360) % 360, s: s ?? c.s, l: l ?? c.l }));
};
