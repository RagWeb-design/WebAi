/** Normalisation des données d'entreprise : noms, téléphones, sites web. Fonctions pures. */

const LEGAL_WORDS = new Set([
  "sarl", "sa", "sas", "sasu", "eurl", "ets", "etablissement", "etablissements", "ste", "societe", "groupe", "gie", "ong",
]);

/** Minuscules, sans accents ni ponctuation, sans formes juridiques : sert au rapprochement, jamais à l'affichage. */
export function normalizeName(name: string): string {
  const tokens = name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t.length > 0 && !LEGAL_WORDS.has(t));
  return tokens.join(" ");
}

export function nameTokens(normalized: string): Set<string> {
  return new Set(normalized.split(" ").filter((t) => t.length > 1));
}

/** Similarité de Jaccard entre deux noms normalisés (0 à 1). */
export function nameSimilarity(a: string, b: string): number {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

/**
 * Numéro au format E.164. Règles pour la Guinée (+224, numéros de 9 chiffres) ; un numéro déjà
 * international est conservé s'il est plausible. Renvoie null si le numéro est inexploitable :
 * on préfère aucune donnée à une donnée fausse.
 */
export function normalizePhone(raw: string | undefined, defaultCountry = "224"): string | null {
  if (!raw) return null;
  let s = raw.replace(/[\s.\-()]/g, "");
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  if (s.startsWith("+")) {
    return /^\+[1-9][0-9]{6,14}$/.test(s) ? s : null;
  }
  if (!/^[0-9]+$/.test(s)) return null;
  if (s.startsWith(defaultCountry) && s.length === defaultCountry.length + 9) return `+${s}`;
  if (s.length === 9 && defaultCountry === "224") return `+224${s}`;
  return null;
}

const SOCIAL_HOSTS = [
  "facebook.com", "fb.com", "fb.me", "instagram.com", "tiktok.com", "twitter.com", "x.com", "linkedin.com",
  "youtube.com", "wa.me", "whatsapp.com", "linktr.ee", "business.site", "google.com", "goo.gl",
];

export interface WebPresence {
  websiteUrl: string | null;
  websiteDomain: string | null;
  facebookUrl: string | null;
  /** Vrai si le site est servi en clair (http) : signal d'obsolescence pour l'auditeur. */
  insecure: boolean;
}

function hostOf(url: URL): string {
  return url.hostname.toLowerCase().replace(/^www\./, "");
}

/**
 * Distingue un vrai site web d'une simple page de réseau social : une entreprise qui n'a qu'une page
 * Facebook est un prospect « sans site », pas un prospect « avec site ».
 */
export function classifyWebPresence(raw: string | undefined): WebPresence {
  const none: WebPresence = { websiteUrl: null, websiteDomain: null, facebookUrl: null, insecure: false };
  if (!raw) return none;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return none;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return none;
  const host = hostOf(url);
  if (!host.includes(".")) return none;
  const social = SOCIAL_HOSTS.find((h) => host === h || host.endsWith(`.${h}`));
  if (social) {
    const isFacebook = social === "facebook.com" || social === "fb.com" || social === "fb.me";
    return { ...none, facebookUrl: isFacebook ? url.toString() : null };
  }
  return { websiteUrl: url.toString(), websiteDomain: host, facebookUrl: null, insecure: url.protocol === "http:" };
}

/** Distance en mètres entre deux points (formule de haversine). */
export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
