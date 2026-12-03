/**
 * Montants : entiers en UNITÉS MINEURES de la devise (GNF : 0 décimale ; USD, EUR : 2). Aucun taux de change n'existe : on ne convertit jamais.
 */
import type { Currency } from "./types";

export class MoneyError extends Error {}

export const FALLBACK_CURRENCIES: Currency[] = [
  { code: "GNF", name: "Franc guinéen", symbol: "GNF", minorUnits: 0, active: true },
  { code: "USD", name: "Dollar américain", symbol: "$", minorUnits: 2, active: true },
  { code: "EUR", name: "Euro", symbol: "€", minorUnits: 2, active: true },
];

export function assertSafeAmount(n: number, what = "montant"): number {
  if (!Number.isSafeInteger(n)) throw new MoneyError(`${what} invalide : un entier en unités mineures est attendu.`);
  return n;
}

/** Pourcentage en points de base (1 % = 100) appliqué à un montant, arrondi à l'unité la plus proche (moitié vers le haut, comme SQL round() sur un positif). */
export function applyBps(amount: number, bps: number): number {
  assertSafeAmount(amount);
  const p = amount * bps;
  if (!Number.isSafeInteger(p)) throw new MoneyError("Dépassement de capacité.");
  return Math.floor((p + 5000) / 10000);
}

/** Acompte requis = plafond de (total × ratio) : jamais moins que le seuil. Miroir de agency.sales_deposit_required. */
export function depositRequired(total: number, bps: number): number {
  assertSafeAmount(total);
  if (total <= 0) throw new MoneyError("Le total doit être strictement positif.");
  if (!Number.isInteger(bps) || bps < 5000 || bps > 10000) throw new MoneyError("L'acompte est d'au moins 50 % (5000 pb) et d'au plus 100 %.");
  const p = total * bps;
  if (!Number.isSafeInteger(p)) throw new MoneyError("Dépassement de capacité.");
  return Math.ceil(p / 10000);
}

const group = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/** Affichage français déterministe : « 1 234 567 GNF », « 1 234,50 $ » (espace fine insécable). */
export function formatMoney(minor: number, cur: Pick<Currency, "code" | "symbol" | "minorUnits"> | undefined, code?: string): string {
  const c = cur ?? { code: code ?? "?", symbol: code ?? "?", minorUnits: 0 };
  const neg = minor < 0;
  const abs = Math.abs(minor);
  const div = 10 ** c.minorUnits;
  const whole = Math.floor(abs / div);
  const frac = abs % div;
  const body = c.minorUnits > 0 ? `${group(String(whole))},${String(frac).padStart(c.minorUnits, "0")}` : group(String(whole));
  const unit = ` ${c.symbol}`;
  return `${neg ? "−" : ""}${body}${unit}`;
}

/** Saisie décimale (« 1500 », « 1 500,50 ») → unités mineures. Refuse toute ambiguïté (plus de décimales que la devise, caractères inattendus). */
export function parseMoneyInput(input: string, cur: Pick<Currency, "minorUnits">): number {
  const s = input.replace(/[\s  ]/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s)) throw new MoneyError("Montant invalide : chiffres uniquement (séparateur décimal « , » ou « . »).");
  const [w, f = ""] = s.split(".");
  if (f.length > cur.minorUnits) throw new MoneyError(`Cette devise n'admet que ${cur.minorUnits} décimale(s).`);
  const n = Number(w) * 10 ** cur.minorUnits + Number(f.padEnd(cur.minorUnits, "0") || "0");
  return assertSafeAmount(n);
}

export function percent(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.floor((part * 10000) / whole) / 100;
}
