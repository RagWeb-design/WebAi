/**
 * Échappement et fabrication d'URL. TOUT texte venant d'un dossier passe par `esc` ; aucune URL n'est jamais prise telle quelle :
 * elle est reconstruite à partir d'une cible validée (numéro, adresse e-mail, page) ou refusée.
 */
const MAP: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" };
export const esc = (s: string): string => s.replace(/[&<>"'`]/g, (c) => MAP[c]!);
/** Caractères de contrôle et séparateurs Unicode dangereux retirés avant tout affichage. */
// eslint-disable-next-line no-control-regex
export const clean = (s: string): string => s.replace(new RegExp("[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]", "g"), "");

export function telHref(target: string): string | null {
  return /^\+\d{8,15}$/.test(target) ? `tel:${target}` : null;
}
export function waHref(target: string): string | null {
  return /^\+\d{8,15}$/.test(target) ? `https://wa.me/${target.slice(1)}` : null;
}
export function mailHref(target: string): string | null {
  return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(target) && target.length <= 120 ? `mailto:${target}` : null;
}
export function httpsHref(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}
