import { contrast, ensureContrast, hexToRgb, isHex, lightness, rgbToHsl, saturation, tint, withHue } from "./color";
import type { Theme } from "./config";
import type { TemplateDef } from "./templates";

/**
 * Identité visuelle d'un site : couleurs de marque OBSERVÉES en priorité (dossier : brand.colors confirmées), sinon la palette du
 * modèle, signalée comme « suggérée ». Tous les contrastes de texte sont calculés (WCAG AA, 4,5 : 1) : une couleur de marque trop
 * claire est assombrie, jamais utilisée telle quelle en texte. Aucune police externe : piles système (aucune requête tierce).
 */

export interface ThemeInput {
  def: TemplateDef;
  observedColors: string[];
  /** Hypothèses du dossier : modulent la densité et les arrondis, jamais présentées comme des faits. */
  positioning: string | null;
  tone: string | null;
}

const WHITE = "#ffffff";

function usableBrandColor(hex: string): boolean {
  if (!isHex(hex)) return false;
  const s = saturation(hex), l = lightness(hex);
  return s >= 0.25 && l >= 0.12 && l <= 0.78;
}

export function buildTheme(i: ThemeInput): Theme {
  const notes: string[] = [];
  const observed = i.observedColors.filter(usableBrandColor);
  const origin: Theme["origin"] = observed.length > 0 ? "observed" : "suggested";
  const rawPrimary = observed[0] ?? i.def.design.primary;
  const rawAccent = observed.find((c) => c !== rawPrimary && Math.abs(rgbToHsl(hexToRgb(c)).h - rgbToHsl(hexToRgb(rawPrimary)).h) > 25) ?? (observed.length > 0 ? withHue(rawPrimary, 150, 0.6, 0.45) : i.def.design.accent);
  notes.push(observed.length > 0 ? "Palette reprise des couleurs de marque observées sur le site de l'entreprise." : "Aucune couleur de marque confirmée : palette suggérée par le modèle, à faire valider.");

  const primary = ensureContrast(rawPrimary, WHITE, 4.5);
  if (primary.toLowerCase() !== rawPrimary.toLowerCase()) notes.push("Couleur principale assombrie pour garantir un texte lisible (contraste AA).");
  const primaryDark = ensureContrast(withHue(primary, 0, undefined, Math.max(0.12, lightness(primary) - 0.1)), WHITE, 7);
  // couleur secondaire : le texte posé dessus est blanc ou presque noir, au meilleur contraste
  const darkInk = "#161b18";
  const accentInk = contrast(rawAccent, darkInk) >= contrast(rawAccent, WHITE) ? darkInk : WHITE;
  const accent = ensureContrast(rawAccent, accentInk, 4.5);
  const soft = tint(primary, 0.08);
  const ink = withHue(primary, 0, 0.14, 0.11);
  const muted = ensureContrast("#5c6760", soft, 4.5);
  const line = tint(primary, 0.22);

  let radius = i.def.design.radius;
  let density = i.def.design.density;
  const pos = `${i.positioning ?? ""} ${i.tone ?? ""}`.toLowerCase();
  if (/haut de gamme|qualité|soign/.test(pos)) { density = "airy"; radius = Math.max(2, Math.round(radius * 0.6)); notes.push("Style plus aéré : positionnement apparent soigné (hypothèse du dossier)."); }
  else if (/économique|accessible|prix/.test(pos)) { density = "compact"; notes.push("Style compact : positionnement apparent accessible (hypothèse du dossier)."); }
  else if (/artisanal|traditionnel|chaleureux/.test(pos)) { radius = Math.min(24, radius + 4); notes.push("Arrondis plus doux : univers artisanal ou chaleureux (hypothèse du dossier)."); }

  return {
    primary, primaryInk: WHITE, primaryDark, accent, accentInk, soft, surface: WHITE, ink, muted, line,
    fontHeading: i.def.design.fontHeading, radius, density, card: i.def.design.card, heroLayout: i.def.design.heroLayout, origin, notes,
  };
}

/** Contrastes exigés (WCAG AA) sur les paires réellement utilisées par le CSS généré. */
export function themeContrastReport(t: Theme): { pair: string; ratio: number; min: number; ok: boolean }[] {
  const pairs: [string, string, string, number][] = [
    ["texte sur fond blanc", t.ink, t.surface, 7], ["texte discret sur fond clair", t.muted, t.soft, 4.5], ["texte discret sur blanc", t.muted, t.surface, 4.5],
    ["bouton principal", t.primaryInk, t.primary, 4.5], ["bouton secondaire", t.accentInk, t.accent, 4.5], ["lien sur fond blanc", t.primary, t.surface, 4.5],
    ["survol du bouton", t.primaryInk, t.primaryDark, 4.5],
  ];
  return pairs.map(([pair, fg, bg, min]) => { const ratio = Math.round(contrast(fg, bg) * 100) / 100; return { pair, ratio, min, ok: ratio >= min }; });
}
