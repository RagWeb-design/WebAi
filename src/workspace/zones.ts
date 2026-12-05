/**
 * Zones géographiques de prospection et canal de contact associé. Fonctions pures.
 *
 * RÈGLE : la zone d'une entreprise se déduit de son CODE PAYS enregistré (`businesses.country_code`), jamais de sa langue,
 * de son nom ou de son numéro de téléphone. Un pays inconnu ou absent de cette table donne la zone « unknown » : l'entreprise
 * est à qualifier par un humain, aucun canal n'est supposé.
 *
 * Canal :  Afrique → WhatsApp MANUEL (l'utilisateur envoie lui-même chaque message)  ·  autres zones → e-mail.
 */

export const ZONE_IDS = ["africa", "europe", "north_america", "south_america", "asia", "oceania"] as const;
export type ZoneId = (typeof ZONE_IDS)[number];
export type ZoneSelection = ZoneId | "all";
export type ContactChannel = "whatsapp_manual" | "email";

export const ZONE_LABEL: Record<ZoneSelection, string> = {
  africa: "Afrique", europe: "Europe", north_america: "Amérique du Nord", south_america: "Amérique du Sud", asia: "Asie", oceania: "Océanie", all: "Toutes les zones",
};
export const ZONE_NOTE: Partial<Record<ZoneId, string>> = {
  north_america: "Amérique du Nord, centrale et Caraïbes", europe: "dont la Russie ; la Turquie est classée en Asie",
};

export const CHANNEL_LABEL: Record<ContactChannel, string> = { whatsapp_manual: "WhatsApp manuel", email: "E-mail" };

/** [code ISO 3166-1 alpha-2, nom français] par zone. */
const COUNTRIES: Record<ZoneId, [string, string][]> = {
  africa: [
    ["DZ", "Algérie"], ["AO", "Angola"], ["BJ", "Bénin"], ["BW", "Botswana"], ["BF", "Burkina Faso"], ["BI", "Burundi"], ["CV", "Cap-Vert"], ["CM", "Cameroun"],
    ["CF", "République centrafricaine"], ["TD", "Tchad"], ["KM", "Comores"], ["CG", "Congo"], ["CD", "RD Congo"], ["CI", "Côte d'Ivoire"], ["DJ", "Djibouti"],
    ["EG", "Égypte"], ["GQ", "Guinée équatoriale"], ["ER", "Érythrée"], ["SZ", "Eswatini"], ["ET", "Éthiopie"], ["GA", "Gabon"], ["GM", "Gambie"], ["GH", "Ghana"],
    ["GN", "Guinée"], ["GW", "Guinée-Bissau"], ["KE", "Kenya"], ["LS", "Lesotho"], ["LR", "Libéria"], ["LY", "Libye"], ["MG", "Madagascar"], ["MW", "Malawi"],
    ["ML", "Mali"], ["MR", "Mauritanie"], ["MU", "Maurice"], ["MA", "Maroc"], ["MZ", "Mozambique"], ["NA", "Namibie"], ["NE", "Niger"], ["NG", "Nigéria"],
    ["RW", "Rwanda"], ["ST", "Sao Tomé-et-Principe"], ["SN", "Sénégal"], ["SC", "Seychelles"], ["SL", "Sierra Leone"], ["SO", "Somalie"], ["ZA", "Afrique du Sud"],
    ["SS", "Soudan du Sud"], ["SD", "Soudan"], ["TZ", "Tanzanie"], ["TG", "Togo"], ["TN", "Tunisie"], ["UG", "Ouganda"], ["ZM", "Zambie"], ["ZW", "Zimbabwe"],
  ],
  europe: [
    ["AL", "Albanie"], ["AD", "Andorre"], ["AT", "Autriche"], ["BY", "Biélorussie"], ["BE", "Belgique"], ["BA", "Bosnie-Herzégovine"], ["BG", "Bulgarie"], ["HR", "Croatie"],
    ["CY", "Chypre"], ["CZ", "Tchéquie"], ["DK", "Danemark"], ["EE", "Estonie"], ["FI", "Finlande"], ["FR", "France"], ["DE", "Allemagne"], ["GR", "Grèce"], ["HU", "Hongrie"],
    ["IS", "Islande"], ["IE", "Irlande"], ["IT", "Italie"], ["XK", "Kosovo"], ["LV", "Lettonie"], ["LI", "Liechtenstein"], ["LT", "Lituanie"], ["LU", "Luxembourg"],
    ["MT", "Malte"], ["MD", "Moldavie"], ["MC", "Monaco"], ["ME", "Monténégro"], ["NL", "Pays-Bas"], ["MK", "Macédoine du Nord"], ["NO", "Norvège"], ["PL", "Pologne"],
    ["PT", "Portugal"], ["RO", "Roumanie"], ["RU", "Russie"], ["SM", "Saint-Marin"], ["RS", "Serbie"], ["SK", "Slovaquie"], ["SI", "Slovénie"], ["ES", "Espagne"],
    ["SE", "Suède"], ["CH", "Suisse"], ["UA", "Ukraine"], ["GB", "Royaume-Uni"], ["VA", "Vatican"],
  ],
  north_america: [
    ["US", "États-Unis"], ["CA", "Canada"], ["MX", "Mexique"], ["BZ", "Belize"], ["CR", "Costa Rica"], ["SV", "Salvador"], ["GT", "Guatemala"], ["HN", "Honduras"],
    ["NI", "Nicaragua"], ["PA", "Panama"], ["CU", "Cuba"], ["DO", "République dominicaine"], ["HT", "Haïti"], ["JM", "Jamaïque"], ["TT", "Trinité-et-Tobago"],
    ["BS", "Bahamas"], ["BB", "Barbade"], ["AG", "Antigua-et-Barbuda"], ["DM", "Dominique"], ["GD", "Grenade"], ["KN", "Saint-Christophe-et-Niévès"], ["LC", "Sainte-Lucie"],
    ["VC", "Saint-Vincent-et-les-Grenadines"],
  ],
  south_america: [
    ["AR", "Argentine"], ["BO", "Bolivie"], ["BR", "Brésil"], ["CL", "Chili"], ["CO", "Colombie"], ["EC", "Équateur"], ["GY", "Guyana"], ["PY", "Paraguay"],
    ["PE", "Pérou"], ["SR", "Suriname"], ["UY", "Uruguay"], ["VE", "Venezuela"],
  ],
  asia: [
    ["AF", "Afghanistan"], ["AM", "Arménie"], ["AZ", "Azerbaïdjan"], ["BH", "Bahreïn"], ["BD", "Bangladesh"], ["BT", "Bhoutan"], ["BN", "Brunei"], ["KH", "Cambodge"],
    ["CN", "Chine"], ["GE", "Géorgie"], ["IN", "Inde"], ["ID", "Indonésie"], ["IR", "Iran"], ["IQ", "Irak"], ["IL", "Israël"], ["JP", "Japon"], ["JO", "Jordanie"],
    ["KZ", "Kazakhstan"], ["KW", "Koweït"], ["KG", "Kirghizistan"], ["LA", "Laos"], ["LB", "Liban"], ["MY", "Malaisie"], ["MV", "Maldives"], ["MN", "Mongolie"],
    ["MM", "Myanmar"], ["NP", "Népal"], ["KP", "Corée du Nord"], ["OM", "Oman"], ["PK", "Pakistan"], ["PS", "Palestine"], ["PH", "Philippines"], ["QA", "Qatar"],
    ["SA", "Arabie saoudite"], ["SG", "Singapour"], ["KR", "Corée du Sud"], ["LK", "Sri Lanka"], ["SY", "Syrie"], ["TW", "Taïwan"], ["TJ", "Tadjikistan"], ["TH", "Thaïlande"],
    ["TL", "Timor oriental"], ["TR", "Turquie"], ["TM", "Turkménistan"], ["AE", "Émirats arabes unis"], ["UZ", "Ouzbékistan"], ["VN", "Vietnam"], ["YE", "Yémen"],
    ["HK", "Hong Kong"], ["MO", "Macao"],
  ],
  oceania: [
    ["AU", "Australie"], ["FJ", "Fidji"], ["KI", "Kiribati"], ["MH", "Îles Marshall"], ["FM", "Micronésie"], ["NR", "Nauru"], ["NZ", "Nouvelle-Zélande"], ["PW", "Palaos"],
    ["PG", "Papouasie-Nouvelle-Guinée"], ["WS", "Samoa"], ["SB", "Îles Salomon"], ["TO", "Tonga"], ["TV", "Tuvalu"], ["VU", "Vanuatu"],
  ],
};

const ZONE_BY_CODE = new Map<string, ZoneId>(ZONE_IDS.flatMap((z) => COUNTRIES[z].map(([code]) => [code, z] as const)));
const NAME_BY_CODE = new Map<string, string>(ZONE_IDS.flatMap((z) => COUNTRIES[z]));

export const countriesOf = (zone: ZoneId): { code: string; name: string }[] => COUNTRIES[zone].map(([code, name]) => ({ code, name }));
export const countryName = (code: string): string | null => NAME_BY_CODE.get(code.toUpperCase()) ?? null;

/** Zone d'un code pays ; `null` si le code est absent ou inconnu (l'entreprise est alors « à qualifier »). */
export function zoneOfCountry(code: string | null | undefined): ZoneId | null {
  if (!code) return null;
  return ZONE_BY_CODE.get(code.trim().toUpperCase()) ?? null;
}

/** Canal de la zone : Afrique → WhatsApp manuel ; toute autre zone → e-mail. */
export const channelOfZone = (zone: ZoneId): ContactChannel => (zone === "africa" ? "whatsapp_manual" : "email");

export type ChannelDecision = { kind: "channel"; zone: ZoneId; channel: ContactChannel } | { kind: "unqualified"; reason: string };

/** Canal d'une entreprise d'après son pays. Sans pays reconnu : aucune hypothèse, « à qualifier ». */
export function channelForCountry(code: string | null | undefined): ChannelDecision {
  const zone = zoneOfCountry(code);
  if (!zone) return { kind: "unqualified", reason: code ? `Pays « ${code} » non reconnu : zone à qualifier.` : "Pays non renseigné : zone à qualifier." };
  return { kind: "channel", zone, channel: channelOfZone(zone) };
}

/** Sépare des entreprises selon leur zone : chacune reçoit le canal de SA zone (une campagne multi-zones est scindée). */
export function splitByChannel<T extends { countryCode: string | null | undefined }>(items: readonly T[]): { whatsapp_manual: T[]; email: T[]; unqualified: T[] } {
  const out: { whatsapp_manual: T[]; email: T[]; unqualified: T[] } = { whatsapp_manual: [], email: [], unqualified: [] };
  for (const it of items) {
    const d = channelForCountry(it.countryCode);
    if (d.kind === "unqualified") out.unqualified.push(it);
    else out[d.channel].push(it);
  }
  return out;
}

/** La zone sélectionnée couvre-t-elle ce pays ? (« toutes les zones » couvre tout pays reconnu.) */
export const selectionCovers = (sel: ZoneSelection, code: string | null | undefined): boolean => {
  const z = zoneOfCountry(code);
  return z !== null && (sel === "all" || sel === z);
};

/** Mode annoncé pour une sélection : une zone précise a un canal unique ; « toutes les zones » en a deux, séparés par entreprise. */
export function modeOfSelection(sel: ZoneSelection): { channels: ContactChannel[]; label: string; description: string } {
  if (sel === "all") return { channels: ["whatsapp_manual", "email"], label: "Deux modes", description: "Chaque entreprise reçoit le canal de sa zone : WhatsApp manuel en Afrique, e-mail ailleurs." };
  const ch = channelOfZone(sel);
  return ch === "whatsapp_manual"
    ? { channels: [ch], label: "Mode Afrique", description: "Vous envoyez vous-même chaque message sur WhatsApp. WebAI prépare le message et ouvre la conversation ; il n'envoie rien." }
    : { channels: [ch], label: "Mode e-mail", description: "Les e-mails sont préparés puis organisés en campagne. Chaque campagne doit être activée explicitement avant tout envoi." };
}

/** Pays dont le nom (français) apparaît dans un texte ; comparaison sans accents ni casse. Sert à l'interprétation des demandes. */
const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[’']/g, "'");
export function findCountryInText(text: string): { code: string; name: string } | null {
  const t = ` ${fold(text)} `;
  let best: { code: string; name: string } | null = null;
  for (const z of ZONE_IDS) for (const [code, name] of COUNTRIES[z]) {
    const n = fold(name);
    if (new RegExp(`[^a-z]${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^a-z]`).test(t) && (!best || n.length > fold(best.name).length)) best = { code, name };
  }
  return best;
}
export function findZoneInText(text: string): ZoneSelection | null {
  const t = fold(text);
  if (/toutes? les zones|monde entier|partout/.test(t)) return "all";
  if (/amerique du nord|amerique centrale|caraibes/.test(t)) return "north_america";
  if (/amerique du sud|amerique latine/.test(t)) return "south_america";
  if (/\bafrique\b|\bafricain/.test(t)) return "africa";
  if (/\beurope\b|\beuropeen/.test(t)) return "europe";
  if (/\basie\b|\basiatique/.test(t)) return "asia";
  if (/oceanie/.test(t)) return "oceania";
  return null;
}
